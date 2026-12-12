import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildGoogleAuthUrl, exchangeGoogleCode, googleConfigured } from "../lib/server/auth/google-oauth";

const ORIGINAL_ENV = { ...process.env };

describe("googleConfigured", () => {
  afterEach(() => {
    process.env = { ...ORIGINAL_ENV };
  });

  it("is true only when both the client id and secret are set", () => {
    delete process.env.GOOGLE_CLIENT_ID;
    delete process.env.GOOGLE_CLIENT_SECRET;
    expect(googleConfigured()).toBe(false);
    process.env.GOOGLE_CLIENT_ID = "id";
    expect(googleConfigured()).toBe(false);
    process.env.GOOGLE_CLIENT_SECRET = "secret";
    expect(googleConfigured()).toBe(true);
  });
});

describe("buildGoogleAuthUrl", () => {
  it("carries the client id, redirect uri and state, and asks only for email, profile and openid", () => {
    process.env.GOOGLE_CLIENT_ID = "my-client-id";
    const url = new URL(buildGoogleAuthUrl("the-state", "https://app.example.com/api/auth/google/callback"));
    expect(url.origin + url.pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth");
    expect(url.searchParams.get("client_id")).toBe("my-client-id");
    expect(url.searchParams.get("redirect_uri")).toBe("https://app.example.com/api/auth/google/callback");
    expect(url.searchParams.get("state")).toBe("the-state");
    expect(url.searchParams.get("response_type")).toBe("code");
    expect(url.searchParams.get("scope")).toBe("openid email profile");
  });
});

describe("exchangeGoogleCode", () => {
  beforeEach(() => {
    process.env.GOOGLE_CLIENT_ID = "id";
    process.env.GOOGLE_CLIENT_SECRET = "secret";
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    process.env = { ...ORIGINAL_ENV };
  });

  const fakeFetch = (tokenOk: boolean, userinfo: unknown, userinfoOk = true) =>
    vi.fn(async (url: string | URL) => {
      const u = String(url);
      if (u.includes("oauth2.googleapis.com/token")) {
        return tokenOk
          ? new Response(JSON.stringify({ access_token: "the-access-token" }), { status: 200 })
          : new Response("nope", { status: 400 });
      }
      if (u.includes("userinfo")) {
        return userinfoOk ? new Response(JSON.stringify(userinfo), { status: 200 }) : new Response("nope", { status: 401 });
      }
      throw new Error(`unexpected fetch: ${u}`);
    });

  it("returns the profile for a verified email", async () => {
    vi.stubGlobal("fetch", fakeFetch(true, { sub: "123", email: "a@example.com", email_verified: true, name: "Ada" }));
    const r = await exchangeGoogleCode("the-code", "https://app.example.com/cb");
    expect(r).toEqual({ ok: true, profile: { sub: "123", email: "a@example.com", name: "Ada" } });
  });

  it("accepts Google's string 'true' form of email_verified, seen from some clients", async () => {
    vi.stubGlobal("fetch", fakeFetch(true, { sub: "123", email: "a@example.com", email_verified: "true", name: "" }));
    const r = await exchangeGoogleCode("the-code", "https://app.example.com/cb");
    expect(r.ok).toBe(true);
  });

  it("rejects an unverified email instead of signing them in", async () => {
    vi.stubGlobal("fetch", fakeFetch(true, { sub: "123", email: "a@example.com", email_verified: false, name: "Ada" }));
    const r = await exchangeGoogleCode("the-code", "https://app.example.com/cb");
    expect(r).toEqual({ ok: false, error: "email_not_verified" });
  });

  it("reports exchange_failed when the token endpoint rejects the code", async () => {
    vi.stubGlobal("fetch", fakeFetch(false, {}));
    const r = await exchangeGoogleCode("bad-code", "https://app.example.com/cb");
    expect(r).toEqual({ ok: false, error: "exchange_failed" });
  });

  it("reports userinfo_failed when the token works but the profile request fails", async () => {
    vi.stubGlobal("fetch", fakeFetch(true, {}, false));
    const r = await exchangeGoogleCode("the-code", "https://app.example.com/cb");
    expect(r).toEqual({ ok: false, error: "userinfo_failed" });
  });

  it("reports userinfo_failed on a malformed profile (missing sub or email)", async () => {
    vi.stubGlobal("fetch", fakeFetch(true, { email_verified: true, name: "Ada" }));
    const r = await exchangeGoogleCode("the-code", "https://app.example.com/cb");
    expect(r).toEqual({ ok: false, error: "userinfo_failed" });
  });

  it("reports exchange_failed on a network error, without throwing", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("network down"); }));
    const r = await exchangeGoogleCode("the-code", "https://app.example.com/cb");
    expect(r).toEqual({ ok: false, error: "exchange_failed" });
  });

  it("never sends the client secret anywhere but the token endpoint", async () => {
    const fetchSpy = fakeFetch(true, { sub: "123", email: "a@example.com", email_verified: true, name: "Ada" });
    vi.stubGlobal("fetch", fetchSpy);
    await exchangeGoogleCode("the-code", "https://app.example.com/cb");
    const userinfoCall = fetchSpy.mock.calls.find(([url]) => String(url).includes("userinfo"));
    expect(JSON.stringify(userinfoCall)).not.toContain("secret");
  });
});
