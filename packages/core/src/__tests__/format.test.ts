// The display-format table in 01-domain.md, asserted case by case. These are
// the rules a dashboard silently breaks (0 where a dash belongs, "1.0M").
import { describe, expect, it } from "vitest";
import {
  EMPTY,
  formatByUnit,
  formatCompact,
  formatDelta,
  formatDuration,
  formatRatio,
  formatRelative,
  formatTimestamp,
  formatUsd,
} from "../format.ts";

describe("formatCompact", () => {
  it("matches the documented ladder", () => {
    expect(formatCompact(843)).toBe("843");
    expect(formatCompact(12_400)).toBe("12.4K");
    expect(formatCompact(1_200_000)).toBe("1.2M");
    expect(formatCompact(3_400_000_000)).toBe("3.4B");
  });

  it("drops a trailing .0 and keeps three digits clean", () => {
    expect(formatCompact(1_000_000)).toBe("1M");
    expect(formatCompact(324_000_000)).toBe("324M");
  });

  it("renders a true zero as 0 but null as the en dash", () => {
    expect(formatCompact(0)).toBe("0");
    expect(formatCompact(null)).toBe(EMPTY);
    expect(formatCompact(undefined)).toBe(EMPTY);
  });
});

describe("formatUsd", () => {
  it("marks estimates with a tilde and two decimals", () => {
    expect(formatUsd(4.829)).toBe("~$4.83");
    expect(formatUsd(0)).toBe("~$0.00");
  });

  it("renders an unknown-model cost as a dash, never $0", () => {
    expect(formatUsd(null)).toBe(EMPTY);
  });
});

describe("formatDuration", () => {
  it("drops seconds once minutes appear", () => {
    expect(formatDuration(42)).toBe("42s");
    expect(formatDuration(12 * 60 + 30)).toBe("12m");
    expect(formatDuration(84 * 60)).toBe("1h 24m");
    expect(formatDuration(51 * 3600)).toBe("2d 3h");
  });

  it("returns a dash for null", () => {
    expect(formatDuration(null)).toBe(EMPTY);
  });
});

describe("formatRatio", () => {
  it("is a one-decimal percentage", () => {
    expect(formatRatio(0.0312)).toBe("3.1%");
    expect(formatRatio(0)).toBe("0.0%");
    expect(formatRatio(null)).toBe(EMPTY);
  });
});

describe("formatDelta", () => {
  it("arrows the direction of change", () => {
    expect(formatDelta(112.4, 100)).toEqual({ direction: "up", label: "▲ 12.4%" });
    expect(formatDelta(91.9, 100)).toEqual({ direction: "down", label: "▼ 8.1%" });
  });

  it("has no delta when the previous period is empty or zero", () => {
    expect(formatDelta(5, null).label).toBe(EMPTY);
    expect(formatDelta(5, 0).direction).toBe("none");
    expect(formatDelta(null, 5).direction).toBe("none");
  });

  it("calls an unchanged value flat rather than ▲ 0.0%", () => {
    expect(formatDelta(100, 100)).toEqual({ direction: "flat", label: "0.0%" });
  });
});

describe("timestamps", () => {
  it("formats an instant without a year and in 24h time", () => {
    // Built from local parts so the assertion holds in any zone.
    const iso = new Date(2026, 7, 12, 14, 32).toISOString();
    expect(formatTimestamp(iso)).toMatch(/Aug 12, 14:32/);
  });

  it("counts relative time up to a week, then shows the date", () => {
    const now = new Date(2026, 7, 12, 12, 0);
    const ago = (ms: number) => new Date(now.getTime() - ms).toISOString();
    expect(formatRelative(ago(30_000), now)).toBe("30s ago");
    expect(formatRelative(ago(5 * 60_000), now)).toBe("5m ago");
    expect(formatRelative(ago(2 * 3_600_000), now)).toBe("2h ago");
    expect(formatRelative(ago(3 * 86_400_000), now)).toBe("3d ago");
    expect(formatRelative(ago(30 * 86_400_000), now)).toMatch(/Jul 13/);
  });

  it("returns a dash for missing or unparseable input", () => {
    expect(formatRelative(null, new Date())).toBe(EMPTY);
    expect(formatTimestamp("not-a-date")).toBe(EMPTY);
  });
});

describe("formatByUnit", () => {
  it("routes every catalog unit to its formatter", () => {
    expect(formatByUnit(1500, "tokens")).toBe("1.5K");
    expect(formatByUnit(3, "count")).toBe("3");
    expect(formatByUnit(4.2, "usd")).toBe("~$4.20");
    expect(formatByUnit(90, "seconds")).toBe("1m");
    expect(formatByUnit(0.25, "ratio")).toBe("25.0%");
  });
});
