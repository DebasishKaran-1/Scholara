import { normalizeText } from "./normalise";

/**
 * Change-detection fingerprints (M4-C, plan 6.3). cyrb53: a small synchronous 53-bit NON-cryptographic hash. Its only job is
 * to notice an ACCIDENTAL edit of a passage (the chance that an accidental edit leaves it unchanged is about 2^-53). It is not
 * a security measure and offers no protection against a deliberately crafted collision; none is claimed.
 * Computed in the browser at send time; never sent to the server.
 */
export function cyrb53(str: string, seed = 0): number {
  let h1 = 0xdeadbeef ^ seed;
  let h2 = 0x41c6ce57 ^ seed;
  for (let i = 0; i < str.length; i++) {
    const ch = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return 4294967296 * (2097151 & h2) + (h1 >>> 0);
}

/** Fingerprint of the NORMALISED text (whitespace, ligatures, quote and dash styles do not change it). Lower-case hex. */
export const fingerprint = (text: string): string => cyrb53(normalizeText(text)).toString(16);
