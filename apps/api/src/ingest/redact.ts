// Secret redaction — the second half of the privacy boundary (hook-reduce.ts
// is the first). Reduction drops bodies; redaction assumes the fields we DO
// keep can still carry a secret: a branch name, a session title, a cwd.
//
// The patterns are copied verbatim from detect-secrets 1.5.0's regex plugins
// (the Python scrubber runs the real library; scrubber/tests assert these
// strings still equal the upstream ones, so a library bump cannot drift the
// two apart silently). Entropy-based plugins are deliberately not mirrored:
// they are context-scored, and two implementations could not be held to the
// same answer.
//
// Complexity: O(total string length × pattern count) — one linear scan per
// pattern over each kept string.

/** Our slug vocabulary. It appears in stored values (`[REDACTED:aws-key]`)
 * and in `scrubber_redactions_total{secret_type}`, so TS and Python must
 * agree on the exact spelling, not merely on "something was redacted". */
export type SecretType =
  | "aws-key"
  | "github-token"
  | "slack-token"
  | "stripe-key"
  | "private-key"
  | "basic-auth";

interface Pattern {
  type: SecretType;
  regex: RegExp;
  /** Replace this capture group instead of the whole match: the secret in a
   * `user:pass@host` URL is the password, and blanking the whole match would
   * destroy the host the operator needs to read. */
  group?: number;
}

// `d` (hasIndices) everywhere: a group-scoped pattern needs the group's exact
// span. Searching the match for the captured TEXT instead would redact the
// wrong half of `://pass:pass@host`.
//
// EXPORTED because `scripts/privacy-grep.mjs` imports it. The redactor scrubs
// secrets at ingest; the tripwire refuses to let one be COMMITTED. Those are
// the same question asked at two boundaries, and answering it from two copied
// lists is how they drift — so there is one list, and this is it.
export const SECRET_PATTERNS: Pattern[] = [
  { type: "aws-key", regex: /(?:A3T[A-Z0-9]|ABIA|ACCA|AKIA|ASIA)[0-9A-Z]{16}/gd },
  {
    type: "aws-key",
    regex: /aws.{0,20}?(?:key|pwd|pw|password|pass|token).{0,20}?['"]([0-9a-zA-Z/+]{40})['"]/gid,
    group: 1,
  },
  // Whole match, not group 1: the group is the `ghp` prefix, and redacting
  // only the prefix would leave 36 characters of live token in the row.
  { type: "github-token", regex: /(ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9_]{36}/gd },
  { type: "slack-token", regex: /xox(?:a|b|p|o|s|r)-(?:\d+-)+[a-z0-9]+/gid },
  {
    type: "slack-token",
    regex: /https:\/\/hooks\.slack\.com\/services\/T[a-zA-Z0-9_]+\/B[a-zA-Z0-9_]+\/[a-zA-Z0-9_]+/gid,
  },
  { type: "stripe-key", regex: /(?:r|s)k_live_[0-9a-zA-Z]{24}/gd },
  {
    type: "private-key",
    regex:
      /BEGIN DSA PRIVATE KEY|BEGIN EC PRIVATE KEY|BEGIN OPENSSH PRIVATE KEY|BEGIN PGP PRIVATE KEY BLOCK|BEGIN PRIVATE KEY|BEGIN RSA PRIVATE KEY|BEGIN SSH2 ENCRYPTED PRIVATE KEY|PuTTY-User-Key-File-2/gd,
  },
  {
    type: "basic-auth",
    regex: /:\/\/[^:/?#[\]@!$&'()*+,;=\s]+:([^:/?#[\]@!$&'()*+,;=\s]+)@/gd,
    group: 1,
  },
];

export const placeholder = (type: SecretType): string => `[REDACTED:${type}]`;

export interface RedactionResult<T> {
  value: T;
  /** Per-type counts, for `scrubber_redactions_total{secret_type}`. */
  counts: Record<string, number>;
  /** Total replacements — the `events.redactions` column. */
  redactions: number;
}

/**
 * Redacts one string, applying the patterns in their fixed order. Each pass
 * scans the output of the previous one; a placeholder contains no secret, so
 * passes cannot interfere.
 */
export function redactString(input: string): { value: string; counts: Record<string, number> } {
  const counts: Record<string, number> = {};
  let value = input;
  for (const pattern of SECRET_PATTERNS) {
    pattern.regex.lastIndex = 0;
    let out = "";
    let cursor = 0;
    for (const match of value.matchAll(pattern.regex)) {
      const span =
        pattern.group === undefined
          ? ([match.index, match.index + match[0].length] as [number, number])
          : match.indices?.[pattern.group];
      if (span === undefined) continue; // optional group did not participate
      out += value.slice(cursor, span[0]) + placeholder(pattern.type);
      cursor = span[1];
      counts[pattern.type] = (counts[pattern.type] ?? 0) + 1;
    }
    value = out + value.slice(cursor);
  }
  return { value, counts };
}

/** Walks a JSON value, redacting every string it contains. Object KEYS are
 * structural and left alone — a key carrying a secret would be a schema bug,
 * and rewriting keys would change the shape the consumer reads. */
export function redactJson(input: unknown): RedactionResult<unknown> {
  const counts: Record<string, number> = {};
  let redactions = 0;
  const walk = (value: unknown): unknown => {
    if (typeof value === "string") {
      const result = redactString(value);
      for (const [type, n] of Object.entries(result.counts)) {
        counts[type] = (counts[type] ?? 0) + n;
        redactions += n;
      }
      return result.value;
    }
    if (Array.isArray(value)) return value.map(walk);
    if (typeof value === "object" && value !== null)
      return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, walk(v)]));
    return value;
  };
  return { value: walk(input), counts, redactions };
}

/** The event-payload entry point used by TRANSPORT=direct. */
export function redactEvent(payload: Record<string, unknown>): {
  payload: Record<string, unknown>;
  counts: Record<string, number>;
  redactions: number;
} {
  const result = redactJson(payload);
  return {
    payload: result.value as Record<string, unknown>,
    counts: result.counts,
    redactions: result.redactions,
  };
}
