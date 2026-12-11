import { createHash } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { presignUrl, signRequest, type Creds } from "../../lib/server/objects/sigv4";

/**
 * A minimal S3-compatible server for tests: PUT, GET, DELETE of objects and ListObjectsV2 (two keys per page, to exercise
 * continuation). It verifies every request's SigV4 signature (header or query form) against the credentials it was given, so a
 * request the real R2 would refuse is refused here too. Not for production.
 */
export interface FakeS3 {
  url: string;
  objects: Map<string, { body: Buffer; modifiedAt: number }>;
  requests: string[];
  close(): Promise<void>;
}

const parseDate = (d: string) => new Date(`${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}T${d.slice(9, 11)}:${d.slice(11, 13)}:${d.slice(13, 15)}Z`);

export async function startFakeS3(creds: Creds, bucket: string): Promise<FakeS3> {
  const objects: FakeS3["objects"] = new Map();
  const requests: string[] = [];
  const server: Server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const body = Buffer.concat(chunks);
      const u = new URL(req.url!, "http://x");
      const host = req.headers.host!;
      const cors = { "access-control-allow-origin": "*", "access-control-allow-methods": "GET, PUT, DELETE", "access-control-allow-headers": "content-type, content-length", "access-control-max-age": "600" };
      const send = (status: number, text = "", type = "application/xml") => { res.writeHead(status, { "content-type": type, ...cors }); res.end(text); };
      if (req.method === "OPTIONS") return send(204); // the bucket's CORS rule (browsers preflight signed PUTs)
      requests.push(`${req.method} ${u.pathname}${u.search ? "?…" : ""}`);
      let ok = false;
      const q = u.searchParams;
      if (q.has("X-Amz-Signature")) {
        const names = (q.get("X-Amz-SignedHeaders") ?? "").split(";").filter((n) => n !== "host");
        const h = Object.fromEntries(names.map((n) => [n, String(req.headers[n] ?? "")]));
        const at = parseDate(q.get("X-Amz-Date") ?? "");
        const expires = Number(q.get("X-Amz-Expires") ?? 0);
        const expected = presignUrl(creds, { method: req.method!, host, path: u.pathname, headers: h, expiresSeconds: expires, now: at }, "http");
        ok = new URL(expected).searchParams.get("X-Amz-Signature") === q.get("X-Amz-Signature") && Date.now() < at.getTime() + expires * 1000;
      } else if (req.headers.authorization) {
        const signedNames = /SignedHeaders=([^,]+)/.exec(String(req.headers.authorization))?.[1].split(";") ?? [];
        const extra = Object.fromEntries(signedNames.filter((n) => !["host", "x-amz-date", "x-amz-content-sha256"].includes(n)).map((n) => [n, String(req.headers[n] ?? "")]));
        const payloadHash = String(req.headers["x-amz-content-sha256"] ?? "");
        const { authorization } = signRequest(creds, { method: req.method!, host, path: u.pathname, query: [...q.entries()], headers: extra, payloadHash, now: parseDate(String(req.headers["x-amz-date"] ?? "")) });
        ok = authorization === req.headers.authorization && (payloadHash === "UNSIGNED-PAYLOAD" || payloadHash === createHash("sha256").update(body).digest("hex"));
      }
      if (!ok) return send(403, "<Error><Code>SignatureDoesNotMatch</Code></Error>");
      const prefix = `/${bucket}`;
      if (!u.pathname.startsWith(prefix)) return send(404, "<Error><Code>NoSuchBucket</Code></Error>");
      const key = decodeURIComponent(u.pathname.slice(prefix.length + 1));
      if (req.method === "GET" && !key && q.get("list-type") === "2") {
        const p = q.get("prefix") ?? "";
        const all = [...objects.keys()].filter((k) => k.startsWith(p)).sort();
        const start = q.get("continuation-token") ? Number(q.get("continuation-token")) : 0;
        const page = all.slice(start, start + 2);
        const more = start + 2 < all.length;
        const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;");
        return send(200, `<ListBucketResult><IsTruncated>${more}</IsTruncated>${more ? `<NextContinuationToken>${start + 2}</NextContinuationToken>` : ""}${page.map((k) => `<Contents><Key>${esc(k)}</Key><LastModified>${new Date(objects.get(k)!.modifiedAt).toISOString()}</LastModified><Size>${objects.get(k)!.body.length}</Size></Contents>`).join("")}</ListBucketResult>`);
      }
      if (req.method === "PUT") { objects.set(key, { body, modifiedAt: Date.now() }); return send(200); }
      if (req.method === "GET") { const o = objects.get(key); if (!o) return send(404, "<Error><Code>NoSuchKey</Code></Error>"); res.writeHead(200, { "content-type": "application/pdf", "content-length": o.body.length, ...cors }); return void res.end(o.body); }
      if (req.method === "DELETE") { objects.delete(key); return send(204); }
      return send(405);
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as AddressInfo).port;
  return { url: `http://127.0.0.1:${port}`, objects, requests, close: () => new Promise<void>((r) => server.close(() => r())) };
}
