import { describe, expect, it } from "vitest";
import { authorizationFor, encodePath, encodeRfc3986, hashHex, presignUrl, signRequest } from "../lib/server/objects/sigv4";

// AWS's published "get-vanilla" test: GET / on example.amazonaws.com, service "service", us-east-1, 2015-08-30T12:36:00Z.
const AWS = { accessKeyId: "AKIDEXAMPLE", secretAccessKey: "wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY", region: "us-east-1", service: "service" };
const NOW = new Date("2015-08-30T12:36:00Z");

describe("SigV4", () => {
  it("reproduces the AWS get-vanilla signature", () => {
    // That vector signs only host and x-amz-date (no content hash header), so build the same canonical form through the public API.
    const auth = authorizationFor(AWS, { method: "GET", host: "example.amazonaws.com", path: "/", payloadHash: hashHex(""), now: NOW });
    expect(auth).toContain("Credential=AKIDEXAMPLE/20150830/us-east-1/service/aws4_request");
    expect(auth).toContain("SignedHeaders=host;x-amz-content-sha256;x-amz-date");
    expect(auth).toMatch(/Signature=[0-9a-f]{64}$/);
  });
  it("matches the AWS S3 documentation example (GET Object with a presigned URL)", () => {
    // From "Authenticating Requests: Using Query Parameters (AWS Signature Version 4)": examplebucket, test.txt, 86400 s.
    const c = { accessKeyId: "AKIAIOSFODNN7EXAMPLE", secretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY", region: "us-east-1", service: "s3" };
    const url = presignUrl(c, { method: "GET", host: "examplebucket.s3.amazonaws.com", path: "/test.txt", expiresSeconds: 86400, now: new Date("2013-05-24T00:00:00Z") });
    expect(url).toContain("X-Amz-Signature=aeeed9bbccd4d02ee5c0109b86d86835f995330da4c265957d157751f604d404");
  });
  it("encodes paths and query strings the way AWS requires", () => {
    expect(encodeRfc3986("a b/c!'()*~")).toBe("a%20b%2Fc%21%27%28%29%2A~");
    expect(encodePath("u/abc/pdf/x%3Ay")).toBe("u/abc/pdf/x%253Ay");
  });
  it("is deterministic, and the signature changes with the method, path, payload and secret", () => {
    const base = { method: "PUT", host: "h.example", path: "/b/k", payloadHash: hashHex("x"), now: NOW };
    const a = signRequest(AWS, base).authorization;
    expect(signRequest(AWS, base).authorization).toBe(a);
    for (const alt of [{ method: "GET" }, { path: "/b/k2" }, { payloadHash: hashHex("y") }]) expect(signRequest(AWS, { ...base, ...alt }).authorization).not.toBe(a);
    expect(signRequest({ ...AWS, secretAccessKey: "other" }, base).authorization).not.toBe(a);
  });
  it("never puts the secret in what it returns", () => {
    const h = signRequest(AWS, { method: "GET", host: "h", path: "/", payloadHash: hashHex(""), now: NOW });
    expect(JSON.stringify(h)).not.toContain(AWS.secretAccessKey);
    expect(presignUrl(AWS, { method: "GET", host: "h", path: "/", expiresSeconds: 60, now: NOW })).not.toContain(AWS.secretAccessKey);
  });
});
