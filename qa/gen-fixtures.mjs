// Writes the PDF fixtures the browser suites upload. Built from the repo's own generator, so unit and browser tests share them.
import { writeFileSync } from "node:fs";
import { textPdf, blankPdf, scannedPdf, malformedPdf, encryptedPdf, notAPdf } from "../tests/pdf-fixtures.ts";
const out = (n, b) => writeFileSync(new URL(`./fixtures/${n}`, import.meta.url), b);
out("sleep.pdf", textPdf([
  ["Sleep consolidates memory in healthy adults.", "Participants who slept recalled 20% more words than controls."],
  ["Methods: the sample comprised 120 undergraduate students.", "Each completed two sessions one week apart."],
  ["Results: the effect held for both groups (p < .05).", "Discussion follows in the next section."],
]));
out("hits.pdf", textPdf([
  ["The memory trace is stable.", "A second memory test followed the first.", "Café notes appear here."],
  ["Nothing relevant on this page, only filler words."],
  ["Final memory check and the last memory summary.", "Resume of the cafe results."],
]));
out("common.pdf", textPdf([1, 2, 3].map((p) => Array.from({ length: 12 }, (_, i) => `Transformer model line ${p}.${i + 1} of the architecture.`))));
out("other.pdf", textPdf([["A different paper about attention.", "Attention is all you need, the authors argue."]]));
out("blank.pdf", blankPdf(2));
out("scanned.pdf", scannedPdf(2));
out("malformed.pdf", malformedPdf());
out("encrypted.pdf", encryptedPdf([["secret text"]]));
out("notes.txt", notAPdf());
out("fake.pdf", notAPdf());
out("empty.pdf", new Uint8Array(0));
console.log("fixtures written");
