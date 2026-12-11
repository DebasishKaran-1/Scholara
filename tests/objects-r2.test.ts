import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createR2ObjectStore, R2Error } from "../lib/server/objects/r2";
import { startFakeS3, type FakeS3 } from "./helpers/fake-s3";

const CREDS = { accessKeyId: "AKIATESTONLY", secretAccessKey: "test-secret-never-real", region: "auto", service: "s3" };
const U = "u/11111111-1111-4111-8111-111111111111";
let s3: FakeS3;
const mk = (over: Partial<Parameters<typeof createR2ObjectStore>[0]> = {}) => createR2ObjectStore({ accountId: "a", bucket: "b", accessKeyId: CREDS.accessKeyId, secretAccessKey: CREDS.secretAccessKey, endpoint: s3.url, ...over });

describe("R2 object store", () => {
  beforeAll(async () => { s3 = await startFakeS3(CREDS, "b"); });
  afterAll(async () => { await s3.close(); });

  it("puts, gets, lists across pages and deletes, with every request signed", async () => {
    const st = mk();
    for (const n of ["a", "b", "c", "d", "e"]) await st.put(`${U}/pdf/${n}`, new TextEncoder().encode(`%PDF ${n}`));
    expect(new TextDecoder().decode((await st.get(`${U}/pdf/c`))!)).toBe("%PDF c");
    expect(await st.get(`${U}/pdf/missing`)).toBeNull();
    const listed = await st.list(`${U}/`);
    expect(listed.map((o) => o.key)).toEqual(["a", "b", "c", "d", "e"].map((n) => `${U}/pdf/${n}`)); // five keys over three pages
    expect(listed[0].size).toBe(6);
    expect(listed[0].modifiedAt).toBeGreaterThan(0);
    await st.delete(`${U}/pdf/a`);
    await st.delete(`${U}/pdf/a`); // deleting twice is fine
    expect((await st.list(`${U}/`)).length).toBe(4);
  });
  it("keys with unusual characters round-trip", async () => {
    const st = mk();
    const key = `${U}/pdf/a%3Ab (1)&c'd`;
    await st.put(key, new Uint8Array([1, 2, 3]));
    expect([...(await st.get(key))!]).toEqual([1, 2, 3]);
    expect((await st.list(`${U}/pdf/a`)).map((o) => o.key)).toContain(key);
  });
  it("deletePrefix removes one user's objects and refuses anything wider", async () => {
    const st = mk();
    await st.put("u/22222222-2222-4222-8222-222222222222/pdf/keep", new Uint8Array([1]));
    await st.deletePrefix(`${U}/`);
    expect((await st.list(`${U}/`)).length).toBe(0);
    expect((await st.list("u/22222222-2222-4222-8222-222222222222/")).length).toBe(1);
    await expect(st.deletePrefix("u/")).rejects.toThrow(/refusing/);
    await expect(st.deletePrefix("")).rejects.toThrow(/refusing/);
  });
  it("wrong credentials fail with a status and never echo the secret", async () => {
    const bad = mk({ secretAccessKey: "wrong-secret-value" });
    const err = await bad.put(`${U}/pdf/x`, new Uint8Array([1])).catch((e) => e);
    expect(err).toBeInstanceOf(R2Error);
    expect(err.status).toBe(403);
    expect(String(err.message)).not.toContain("wrong-secret-value");
    expect(String(err.message)).not.toContain(CREDS.accessKeyId);
  });
  it("presigned URLs are for one key and one method and carry no secret", () => {
    const st = mk({ now: () => new Date("2026-01-01T00:00:00Z") });
    const g = st.presign!({ method: "GET", key: `${U}/pdf/x`, ttlSeconds: 120 });
    expect(g.url).toContain("X-Amz-Expires=120");
    expect(g.url).not.toContain(CREDS.secretAccessKey);
    expect(g.expiresAt).toBe(Date.parse("2026-01-01T00:02:00Z"));
    const p = st.presign!({ method: "PUT", key: `${U}/pdf/x`, ttlSeconds: 300, headers: { "content-type": "application/pdf" } });
    expect(p.url).toContain("X-Amz-SignedHeaders=content-type%3Bhost");
    expect(p.url).not.toBe(g.url);
  });
});
