// Keyset-pagination cursor codec: base64url(JSON of {sortKey, id}).
// Why keyset beats OFFSET: a keyset page is anchored to the last row's sort
// values, so it stays stable while rows are inserted ahead of it, and each
// page is O(page) via an index seek — OFFSET n re-scans and skips n rows
// (O(offset) per page) and shifts when inserts land before the offset.
// UTF-8 and base64url are hand-written (core has zero deps and no DOM/Node
// globals in its lib). Tampering throws CursorError → 400 INVALID_CURSOR.

export interface CursorPayload {
  sortKey: string | number;
  id: string;
}

export class CursorError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CursorError";
  }
}

const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

/** UTF-16 string → UTF-8 bytes. O(n). */
function utf8Encode(text: string): number[] {
  const bytes: number[] = [];
  for (const ch of text) {
    const cp = ch.codePointAt(0)!;
    if (cp < 0x80) bytes.push(cp);
    else if (cp < 0x800) bytes.push(0xc0 | (cp >> 6), 0x80 | (cp & 0x3f));
    else if (cp < 0x10000)
      bytes.push(0xe0 | (cp >> 12), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f));
    else
      bytes.push(
        0xf0 | (cp >> 18),
        0x80 | ((cp >> 12) & 0x3f),
        0x80 | ((cp >> 6) & 0x3f),
        0x80 | (cp & 0x3f),
      );
  }
  return bytes;
}

/** UTF-8 bytes → string; throws CursorError on invalid sequences. O(n). */
function utf8Decode(bytes: number[]): string {
  let out = "";
  for (let i = 0; i < bytes.length; ) {
    const b0 = bytes[i]!;
    let cp: number;
    let len: number;
    if (b0 < 0x80) [cp, len] = [b0, 1];
    else if ((b0 & 0xe0) === 0xc0) [cp, len] = [b0 & 0x1f, 2];
    else if ((b0 & 0xf0) === 0xe0) [cp, len] = [b0 & 0x0f, 3];
    else if ((b0 & 0xf8) === 0xf0) [cp, len] = [b0 & 0x07, 4];
    else throw new CursorError("invalid UTF-8 in cursor");
    if (i + len > bytes.length) throw new CursorError("truncated UTF-8 in cursor");
    for (let j = 1; j < len; j++) {
      const b = bytes[i + j]!;
      if ((b & 0xc0) !== 0x80) throw new CursorError("invalid UTF-8 continuation in cursor");
      cp = (cp << 6) | (b & 0x3f);
    }
    out += String.fromCodePoint(cp);
    i += len;
  }
  return out;
}

/** bytes → base64url (no padding). O(n). */
function toBase64Url(bytes: number[]): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i]!;
    const b1 = bytes[i + 1];
    const b2 = bytes[i + 2];
    out += B64[b0 >> 2]! + B64[((b0 & 3) << 4) | ((b1 ?? 0) >> 4)]!;
    if (b1 !== undefined) out += B64[((b1 & 15) << 2) | ((b2 ?? 0) >> 6)]!;
    if (b2 !== undefined) out += B64[b2 & 63]!;
  }
  return out;
}

/** base64url → bytes; throws CursorError on non-alphabet input. O(n). */
function fromBase64Url(text: string): number[] {
  if (text.length % 4 === 1) throw new CursorError("cursor has invalid base64url length");
  const bytes: number[] = [];
  let buffer = 0;
  let bits = 0;
  for (const ch of text) {
    const value = B64.indexOf(ch);
    if (value === -1) throw new CursorError("cursor contains non-base64url characters");
    buffer = (buffer << 6) | value;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      bytes.push((buffer >> bits) & 0xff);
    }
  }
  return bytes;
}

export function encodeCursor(payload: CursorPayload): string {
  return toBase64Url(utf8Encode(JSON.stringify(payload)));
}

export function decodeCursor(cursor: string): CursorPayload {
  let parsed: unknown;
  try {
    parsed = JSON.parse(utf8Decode(fromBase64Url(cursor)));
  } catch (e) {
    if (e instanceof CursorError) throw e;
    throw new CursorError("cursor is not valid base64url-encoded JSON");
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed))
    throw new CursorError("cursor is not an object");
  const record = parsed as Record<string, unknown>;
  const { sortKey, id } = record;
  if (typeof sortKey !== "string" && typeof sortKey !== "number")
    throw new CursorError("cursor.sortKey must be a string or number");
  if (typeof id !== "string") throw new CursorError("cursor.id must be a string");
  if (Object.keys(record).length !== 2) throw new CursorError("cursor has unexpected fields");
  return { sortKey, id };
}
