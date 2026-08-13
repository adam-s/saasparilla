// scripts/lib/usl.mjs fits Gunther's Universal Scalability Law to a concurrency
// sweep, which is how a calibration run predicts throughput at concurrency
// levels nobody ran. It has no test home of its own, so it lives here beside
// obs-lib.test.ts — the same arrangement, for the same reason.
//
// The load-bearing test is the round trip: synthesise points from KNOWN α and
// β, and the fit must recover them. A curve-fitter that cannot invert its own
// model will still return plausible-looking coefficients on real data, and
// nothing downstream would notice.
import { describe, expect, it } from "vitest";
// @ts-expect-error — plain ESM verifier lib, no type declarations by design
import { fitUsl, uslPeak, uslThroughput } from "../../../scripts/lib/usl.mjs";

interface Fit {
  gamma: number;
  alpha: number;
  beta: number;
}

const LEVELS = [1, 2, 4, 8, 12, 16, 24, 32];

/** Exact points off the model — no noise, so the fit must be exact too. */
const synthesise = (fit: Fit, levels: number[] = LEVELS) =>
  levels.map((concurrency) => ({
    concurrency,
    throughputPerSec: uslThroughput(fit, concurrency),
  }));

describe("fitUsl", () => {
  it("recovers the coefficients it was generated from", () => {
    const truth: Fit = { gamma: 100, alpha: 0.05, beta: 0.005 };
    const fit = fitUsl(synthesise(truth));

    expect(fit.gamma).toBeCloseTo(truth.gamma, 6);
    expect(fit.alpha).toBeCloseTo(truth.alpha, 6);
    expect(fit.beta).toBeCloseTo(truth.beta, 6);
    expect(fit.rSquared).toBeCloseTo(1, 6);
  });

  it("puts the peak at sqrt((1-alpha)/beta), and throughput really falls past it", () => {
    const truth: Fit = { gamma: 100, alpha: 0.05, beta: 0.005 };
    const fit = fitUsl(synthesise(truth));

    expect(fit.nMax).toBeCloseTo(Math.sqrt((1 - 0.05) / 0.005), 4);

    // The whole reason for using USL over a linear model: past the peak,
    // adding concurrency makes it worse.
    const atPeak = uslThroughput(fit, fit.nMax);
    expect(uslThroughput(fit, fit.nMax * 2)).toBeLessThan(atPeak);
    expect(uslThroughput(fit, fit.nMax / 2)).toBeLessThan(atPeak);
  });

  it("reports no peak when there is no coherency penalty (Amdahl, not USL)", () => {
    // beta = 0 means throughput asymptotes to gamma/alpha and never turns over.
    const truth: Fit = { gamma: 100, alpha: 0.1, beta: 0 };
    const fit = fitUsl(synthesise(truth));

    expect(fit.beta).toBeCloseTo(0, 6);
    expect(fit.nMax).toBe(Infinity);

    // Amdahl approaches γ/α from BELOW and never reaches it, so assert the
    // approach rather than the value — at N=1e6 this is still 999.991/1000.
    const asymptote = truth.gamma / truth.alpha;
    const far = uslThroughput(fit, 1e6);
    expect(far).toBeLessThan(asymptote);
    expect(far).toBeGreaterThan(asymptote * 0.9999);
  });

  it("recognises perfectly linear scaling", () => {
    const fit = fitUsl(synthesise({ gamma: 50, alpha: 0, beta: 0 }));
    expect(fit.alpha).toBeCloseTo(0, 6);
    expect(fit.beta).toBeCloseTo(0, 6);
    expect(fit.nMax).toBe(Infinity);
    expect(uslThroughput(fit, 10)).toBeCloseTo(500, 6);
  });

  it("separates a measured turnover from a merely predicted one", () => {
    const truth: Fit = { gamma: 100, alpha: 0.05, beta: 0.005 }; // peak ~13.8
    // Swept well past the peak: the last point is below the best point.
    const past = fitUsl(synthesise(truth, [1, 2, 4, 8, 16, 24, 32, 48]));
    expect(past.peakWithinSweep).toBe(true);
    expect(past.retrogradeMeasured).toBe(true);

    // Stopped short of it: the model still predicts a peak, but we did not see
    // throughput fall, and the report must not claim we did.
    const short = fitUsl(synthesise(truth, [1, 2, 3, 4, 5, 6]));
    expect(short.peakWithinSweep).toBe(false);
    expect(short.retrogradeMeasured).toBe(false);
  });

  it("flags a thin sweep rather than silently fitting it", () => {
    expect(fitUsl(synthesise({ gamma: 100, alpha: 0.05, beta: 0.005 }, [1, 2, 4, 8])).thin).toBe(
      true
    );
    expect(fitUsl(synthesise({ gamma: 100, alpha: 0.05, beta: 0.005 })).thin).toBe(false);
  });

  it("clamps unphysical negative coefficients and names what it clamped", () => {
    // Superlinear measurements — warmup or cache effects produce these, and an
    // unclamped fit would report a system that beats linear scaling forever.
    const fit = fitUsl([
      { concurrency: 1, throughputPerSec: 100 },
      { concurrency: 2, throughputPerSec: 210 },
      { concurrency: 4, throughputPerSec: 430 },
      { concurrency: 8, throughputPerSec: 880 },
    ]);
    expect(fit.clamped).toContain("alpha");
    expect(fit.alpha).toBeGreaterThanOrEqual(0);
    expect(fit.beta).toBeGreaterThanOrEqual(0);
  });

  it("refuses a sweep it cannot normalise or cannot fit", () => {
    const noUnit = [
      { concurrency: 2, throughputPerSec: 180 },
      { concurrency: 4, throughputPerSec: 340 },
      { concurrency: 8, throughputPerSec: 600 },
    ];
    expect(() => fitUsl(noUnit)).toThrow(/concurrency-1/);
    // ...unless gamma is supplied directly.
    expect(() => fitUsl(noUnit, { gamma: 100 })).not.toThrow();

    expect(() =>
      fitUsl([
        { concurrency: 1, throughputPerSec: 100 },
        { concurrency: 2, throughputPerSec: 180 },
      ])
    ).toThrow(/at least 3 points/);
  });

  it("ignores dead levels instead of dividing by them", () => {
    // A level the API refused entirely (throughput 0) would put an Infinity
    // through the transform and poison every coefficient.
    const fit = fitUsl([
      { concurrency: 1, throughputPerSec: 100 },
      { concurrency: 2, throughputPerSec: 189 },
      { concurrency: 4, throughputPerSec: 340 },
      { concurrency: 8, throughputPerSec: 541 },
      { concurrency: 16, throughputPerSec: 0 },
    ]);
    expect(Number.isFinite(fit.alpha)).toBe(true);
    expect(Number.isFinite(fit.beta)).toBe(true);
    expect(fit.points).toHaveLength(4);
  });
});

describe("uslPeak", () => {
  it("has no peak without coherency cost", () => {
    expect(uslPeak({ alpha: 0.2, beta: 0 })).toBe(Infinity);
  });

  it("moves the peak in as coherency cost rises", () => {
    const loose = uslPeak({ alpha: 0.05, beta: 0.0001 });
    const tight = uslPeak({ alpha: 0.05, beta: 0.01 });
    expect(tight).toBeLessThan(loose);
  });
});
