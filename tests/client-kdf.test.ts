import { describe, expect, it } from "vitest";
import { deriveClientKey } from "../lib/store/client-kdf";
import { isClientKey } from "../lib/server/auth/password";

describe("browser-side password stretch", () => {
  it("is deterministic, 256-bit base64url, and accepted by the server's format check", async () => {
    const a = await deriveClientKey("A@Example.com", "a long enough password", 1000);
    expect(a).toBe(await deriveClientKey(" a@example.com ", "a long enough password", 1000)); // address case and spaces do not matter
    expect(isClientKey(a)).toBe(true);
    expect(a).toHaveLength(43);
  });
  it("changes with the password, the address and the iteration count", async () => {
    const base = await deriveClientKey("a@example.com", "a long enough password", 1000);
    expect(await deriveClientKey("a@example.com", "a long enough passworD", 1000)).not.toBe(base);
    expect(await deriveClientKey("b@example.com", "a long enough password", 1000)).not.toBe(base);
    expect(await deriveClientKey("a@example.com", "a long enough password", 1001)).not.toBe(base);
  });
  it("never contains the password", async () => {
    expect(await deriveClientKey("a@example.com", "correct horse battery", 1000)).not.toContain("correct");
  });
  it("the shipped cost is 1,000,000 iterations (the server pins the same label)", async () => {
    const { CLIENT_KDF } = await import("../lib/store/client-kdf");
    const { CLIENT_KDF: server } = await import("../lib/server/auth/password");
    expect(CLIENT_KDF).toBe(server);
    expect(CLIENT_KDF).toBe("pbkdf2-sha256:1000000");
  });
});
