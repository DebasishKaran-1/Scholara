import { createHash } from "node:crypto";

/**
 * Builds small, valid PDF files byte by byte, so tests need no binary fixtures and no PDF tools.
 * Written without TypeScript-only syntax that Node cannot strip, so the browser test harness can import it too.
 */

const enc = (s: string): Uint8Array => Uint8Array.from(s, (c) => c.charCodeAt(0) & 0xff);
const concat = (parts: Uint8Array[]): Uint8Array => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
};
const escapeText = (s: string): string => s.replace(/[\\()]/g, (c) => `\\${c}`);

interface PdfObject {
  /** The dictionary or value, without "obj" wrappers. For a stream, the dictionary entries (no Length). */
  dict: string;
  /** Raw stream bytes, when the object is a stream. */
  stream?: Uint8Array;
}

/** Content stream drawing the given lines of text, top to bottom, in Helvetica. */
function textStream(lines: string[]): string {
  const body = lines.map((l, i) => `${i === 0 ? "" : "T*\n"}(${escapeText(l)}) Tj`).join("\n");
  return `BT\n/F1 14 Tf\n16 TL\n72 720 Td\n${body}\nET`;
}

/** Content stream drawing only a raster image (what a scanned page looks like: pixels, no text). */
const IMAGE_CONTENT = "q\n400 0 0 400 100 200 cm\n/Im1 Do\nQ";

function image(): PdfObject {
  const pixels = new Uint8Array(64).map((_, i) => ((i * 37) % 200) + 20);
  return { dict: "/Type /XObject /Subtype /Image /Width 8 /Height 8 /ColorSpace /DeviceGray /BitsPerComponent 8", stream: pixels };
}

export type PageSpec = { lines: string[] } | { image: true } | { blank: true };

interface Built {
  objects: PdfObject[];
}

/** Lays out catalog, page tree, font and one page (+ content, + optional image) per spec. Object numbers start at 1. */
function layout(pages: PageSpec[]): Built {
  const objects: PdfObject[] = [];
  const add = (o: PdfObject): number => objects.push(o);
  // 1 catalog, 2 pages, 3 font; pages from 4.
  add({ dict: "/Type /Catalog /Pages 2 0 R" });
  add({ dict: "" }); // filled below
  add({ dict: "/Type /Font /Subtype /Type1 /BaseFont /Helvetica" });
  const kids: number[] = [];
  for (const spec of pages) {
    const pageNo = objects.length + 1;
    const contentNo = pageNo + 1;
    const isImage = "image" in spec;
    const resources = isImage ? `/Resources << /XObject << /Im1 ${contentNo + 1} 0 R >> >>` : "/Resources << /Font << /F1 3 0 R >> >>";
    add({ dict: `/Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] ${resources} /Contents ${contentNo} 0 R` });
    const content = "lines" in spec ? textStream(spec.lines) : isImage ? IMAGE_CONTENT : "";
    add({ dict: "", stream: enc(content) });
    if (isImage) add(image());
    kids.push(pageNo);
  }
  objects[1] = { dict: `/Type /Pages /Kids [${kids.map((k) => `${k} 0 R`).join(" ")}] /Count ${kids.length}` };
  return { objects };
}

function serialise(objects: PdfObject[], trailerExtra = "", encode?: (num: number, bytes: Uint8Array) => Uint8Array, extraObjects: PdfObject[] = []): Uint8Array {
  const all = [...objects, ...extraObjects];
  const parts: Uint8Array[] = [enc("%PDF-1.4\n%\xE2\xE3\xCF\xD3\n")];
  let length = parts[0].length;
  const offsets: number[] = [];
  all.forEach((o, i) => {
    offsets.push(length);
    const num = i + 1;
    let chunk: Uint8Array;
    if (o.stream) {
      const bytes = encode ? encode(num, o.stream) : o.stream;
      chunk = concat([enc(`${num} 0 obj\n<< ${o.dict} /Length ${bytes.length} >>\nstream\n`), bytes, enc("\nendstream\nendobj\n")]);
    } else {
      chunk = enc(`${num} 0 obj\n<< ${o.dict} >>\nendobj\n`);
    }
    parts.push(chunk);
    length += chunk.length;
  });
  const xrefAt = length;
  const xref = ["xref", `0 ${all.length + 1}`, "0000000000 65535 f "];
  for (const off of offsets) xref.push(`${String(off).padStart(10, "0")} 00000 n `);
  parts.push(enc(`${xref.join("\n")}\ntrailer\n<< /Size ${all.length + 1} /Root 1 0 R ${trailerExtra} >>\nstartxref\n${xrefAt}\n%%EOF\n`));
  return concat(parts);
}

/** A text PDF: one entry of `pages` per page, each a list of lines. */
export const textPdf = (pages: string[][]): Uint8Array => serialise(layout(pages.map((lines) => ({ lines }))).objects);

/** A valid PDF whose pages have no content at all. */
export const blankPdf = (pageCount = 1): Uint8Array => serialise(layout(Array.from({ length: pageCount }, () => ({ blank: true as const }))).objects);

/** A valid PDF whose pages hold only a picture: what a scan looks like. It has nothing to extract. */
export const scannedPdf = (pageCount = 2): Uint8Array => serialise(layout(Array.from({ length: pageCount }, () => ({ image: true as const }))).objects);

/** Bytes that start like a PDF but cannot be read as one. */
export const malformedPdf = (): Uint8Array => enc("%PDF-1.4\n1 0 obj\n<< /Type /Catalog /Pages 9 0 R >>\nendobj\nthis is not a pdf file, the rest was cut off");

/** A PDF that opens only with a password (RC4 40-bit, revision 2). */
export function encryptedPdf(pages: string[][], userPassword = "secret"): Uint8Array {
  const PAD = Uint8Array.from([0x28, 0xbf, 0x4e, 0x5e, 0x4e, 0x75, 0x8a, 0x41, 0x64, 0x00, 0x4e, 0x56, 0xff, 0xfa, 0x01, 0x08, 0x2e, 0x2e, 0x00, 0xb6, 0xd0, 0x68, 0x3e, 0x80, 0x2f, 0x0c, 0xa9, 0xfe, 0x64, 0x53, 0x69, 0x7a]);
  const md5 = (b: Uint8Array): Uint8Array => new Uint8Array(createHash("md5").update(b).digest());
  const rc4 = (key: Uint8Array, data: Uint8Array): Uint8Array => {
    const s = Uint8Array.from({ length: 256 }, (_, i) => i);
    let j = 0;
    for (let i = 0; i < 256; i++) {
      j = (j + s[i] + key[i % key.length]) & 255;
      [s[i], s[j]] = [s[j], s[i]];
    }
    const out = new Uint8Array(data.length);
    let a = 0, b = 0;
    for (let n = 0; n < data.length; n++) {
      a = (a + 1) & 255;
      b = (b + s[a]) & 255;
      [s[a], s[b]] = [s[b], s[a]];
      out[n] = data[n] ^ s[(s[a] + s[b]) & 255];
    }
    return out;
  };
  const padded = (pw: string): Uint8Array => {
    const raw = enc(pw).slice(0, 32);
    return concat([raw, PAD.slice(0, 32 - raw.length)]);
  };
  const hex = (b: Uint8Array): string => [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
  const id = md5(enc("scholara-test-id"));
  const P = -4; // all permissions
  const pBytes = Uint8Array.from([P & 255, (P >> 8) & 255, (P >> 16) & 255, (P >> 24) & 255]);
  const O = rc4(md5(padded("owner-secret")).slice(0, 5), padded(userPassword));
  const key = md5(concat([padded(userPassword), O, pBytes, id])).slice(0, 5);
  const U = rc4(key, PAD);
  const objectKey = (num: number): Uint8Array => md5(concat([key, Uint8Array.from([num & 255, (num >> 8) & 255, (num >> 16) & 255, 0, 0])])).slice(0, 10);
  const { objects } = layout(pages.map((lines) => ({ lines })));
  const encryptObj: PdfObject = { dict: `/Filter /Standard /V 1 /R 2 /O <${hex(O)}> /U <${hex(U)}> /P ${P}` };
  const encryptNo = objects.length + 1;
  return serialise(objects, `/Encrypt ${encryptNo} 0 R /ID [<${hex(id)}> <${hex(id)}>]`, (num, bytes) => rc4(objectKey(num), bytes), [encryptObj]);
}

/** A file that is not a PDF at all. */
export const notAPdf = (): Uint8Array => enc("Just a plain text file, not a PDF.\n");

export const bytesToBuffer = (b: Uint8Array): Buffer => Buffer.from(b);
