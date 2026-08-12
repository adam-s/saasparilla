// Complexity: encode/decode O(n) in payload bytes (hand-written UTF-8 and
// base64url — core has zero deps and no DOM/Node globals in its lib).
// Tampering must throw CursorError, which the API maps to 400 INVALID_CURSOR.
import { describe, expect, it } from "vitest";
import { CursorError, decodeCursor, encodeCursor } from "../alg/cursor.ts";

describe("cursor codec", () => {
  it("round-trips string sort keys", () => {
    const p = { sortKey: "2026-08-12T17:00:00Z", id: "abc-123" };
    expect(decodeCursor(encodeCursor(p))).toEqual(p);
  });

  it("round-trips numeric sort keys", () => {
    const p = { sortKey: 1234567.89, id: "s1" };
    expect(decodeCursor(encodeCursor(p))).toEqual(p);
  });

  it("round-trips unicode sort keys (astral plane included)", () => {
    const p = { sortKey: "sessão-💡-日本語", id: "ü" };
    expect(decodeCursor(encodeCursor(p))).toEqual(p);
  });

  it("output is base64url: no +, /, or =", () => {
    const cursor = encodeCursor({ sortKey: "a?b>c", id: "x".repeat(50) });
    expect(cursor).toMatch(/^[A-Za-z0-9_-]+$/);
  });

  it("rejects non-base64url input", () => {
    expect(() => decodeCursor("not!valid@base64")).toThrow(CursorError);
  });

  it("rejects valid base64 of non-JSON", () => {
    expect(() => decodeCursor("aGVsbG8")).toThrow(CursorError); // "hello"
  });

  it("rejects missing fields", () => {
    const noId = encodeCursor({ sortKey: 1, id: "x" }).slice(0); // control
    expect(decodeCursor(noId)).toBeTruthy();
    // hand-build a cursor missing `id`
    const bytes = [...JSON.stringify({ sortKey: 1 })].map((c) => c.charCodeAt(0));
    const b64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    let out = "";
    for (let i = 0; i < bytes.length; i += 3) {
      const [b0, b1, b2] = [bytes[i]!, bytes[i + 1], bytes[i + 2]];
      out += b64[b0 >> 2]! + b64[((b0 & 3) << 4) | ((b1 ?? 0) >> 4)]!;
      if (b1 !== undefined) out += b64[((b1 & 15) << 2) | ((b2 ?? 0) >> 6)]!;
      if (b2 !== undefined) out += b64[b2 & 63]!;
    }
    expect(() => decodeCursor(out)).toThrow(CursorError);
  });

  it("rejects extra fields (tampering)", () => {
    const bytes = [...JSON.stringify({ sortKey: 1, id: "x", admin: true })].map((c) =>
      c.charCodeAt(0),
    );
    const b64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    let out = "";
    for (let i = 0; i < bytes.length; i += 3) {
      const [b0, b1, b2] = [bytes[i]!, bytes[i + 1], bytes[i + 2]];
      out += b64[b0 >> 2]! + b64[((b0 & 3) << 4) | ((b1 ?? 0) >> 4)]!;
      if (b1 !== undefined) out += b64[((b1 & 15) << 2) | ((b2 ?? 0) >> 6)]!;
      if (b2 !== undefined) out += b64[b2 & 63]!;
    }
    expect(() => decodeCursor(out)).toThrow(CursorError);
  });

  it("rejects wrong field types", () => {
    expect(() => decodeCursor(encodeCursor({ sortKey: true as never, id: "x" }))).toThrow(
      CursorError,
    );
  });
});
