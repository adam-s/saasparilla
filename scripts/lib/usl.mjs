// usl — Gunther's Universal Scalability Law, fitted from a concurrency sweep.
//
//   X(N) = γN / (1 + α(N−1) + βN(N−1))
//
// γ is single-unit throughput, α is CONTENTION (the serial fraction — a lock, a
// single writer, the pg connection pool) and β is COHERENCY (cross-talk —
// replica sync, consumer-group rebalance, cache invalidation).
//
// Why fit this rather than assume N replicas give N× throughput: a non-zero β
// predicts RETROGRADE scaling, where throughput FALLS as load rises. No linear
// model can express that, and real systems do it. α alone is Amdahl's law
// (throughput asymptotes to γ/α); β is what puts a peak in the curve.
//
// THE FIT. Gunther's linearising transform, with relative capacity C(N)=X(N)/γ:
//
//   C(N)             = N / (1 + α(N−1) + βN(N−1))
//   N/C(N)           = 1 + α(N−1) + βN(N−1)
//   N/C(N) − 1       = (N−1)(α + βN)
//   [N/C(N)−1]/(N−1) = α + βN                      ← a straight line in N
//
// so ordinary least squares on (N, y) reads α off the intercept and β off the
// slope. One pass, O(n) in the number of measurement points.
//
// LIMITATIONS, both real and both Gunther's own caveats. The transform weights
// points unequally next to nonlinear least squares on the original form, and it
// divides through by γ, so noise in the single-connection measurement
// propagates into every point. `rSquared` — computed against the ORIGINAL
// throughputs, not the linearised ones — is how you find out it went wrong.

/** Throughput predicted at concurrency `n`. */
export function uslThroughput({ gamma, alpha, beta }, n) {
  return (gamma * n) / (1 + alpha * (n - 1) + beta * n * (n - 1));
}

/**
 * Concurrency at peak throughput: N_max = √((1−α)/β).
 * β = 0 means no coherency penalty and therefore no peak — Amdahl, not USL.
 */
export function uslPeak({ alpha, beta }) {
  if (beta <= 0) return Infinity;
  return Math.sqrt((1 - alpha) / beta);
}

/**
 * Fit α and β from measured points.
 *
 * @param points [{ concurrency, throughputPerSec }] — needs concurrency 1
 *   present, or an explicit `gamma`. Gunther asks for at least six points; we
 *   refuse below three usable ones and flag anything under six.
 * @returns { gamma, alpha, beta, nMax, rSquared, retrograde, clamped, thin }
 */
export function fitUsl(points, { gamma: gammaOverride } = {}) {
  const clean = points
    .filter((p) => Number.isFinite(p.concurrency) && Number.isFinite(p.throughputPerSec))
    .filter((p) => p.concurrency >= 1 && p.throughputPerSec > 0)
    .sort((a, b) => a.concurrency - b.concurrency);

  const unit = clean.find((p) => p.concurrency === 1);
  const gamma = gammaOverride ?? unit?.throughputPerSec;
  if (!Number.isFinite(gamma) || gamma <= 0) {
    throw new Error(
      "usl: need a concurrency-1 measurement (or an explicit gamma) to normalise by"
    );
  }

  // N=1 carries no information for the regression — its transform divides by
  // (N−1). It is the normaliser, not a data point.
  const regress = clean.filter((p) => p.concurrency > 1);
  if (regress.length < 3) {
    throw new Error(
      `usl: need at least 3 points above concurrency 1 to fit two coefficients, got ${regress.length}`
    );
  }

  // y = [N/C(N) − 1]/(N−1), which the algebra above says equals α + βN.
  const xs = regress.map((p) => p.concurrency);
  const ys = regress.map((p) => {
    const relative = p.throughputPerSec / gamma;
    return (p.concurrency / relative - 1) / (p.concurrency - 1);
  });

  const n = xs.length;
  const meanX = xs.reduce((a, b) => a + b, 0) / n;
  const meanY = ys.reduce((a, b) => a + b, 0) / n;
  let covariance = 0;
  let variance = 0;
  for (let i = 0; i < n; i += 1) {
    covariance += (xs[i] - meanX) * (ys[i] - meanY);
    variance += (xs[i] - meanX) ** 2;
  }
  if (variance === 0) throw new Error("usl: every point is at the same concurrency");

  let beta = covariance / variance;
  let alpha = meanY - beta * meanX;

  // Negative coefficients are unphysical — they would claim the system gets
  // MORE than linearly faster. Measurement noise produces them near zero, so
  // clamp and say so rather than reporting a nonsense model.
  const clamped = [];
  if (alpha < 0) {
    clamped.push("alpha");
    alpha = 0;
  }
  if (beta < 0) {
    clamped.push("beta");
    beta = 0;
  }

  const fit = { gamma, alpha, beta };

  // R² against the ORIGINAL throughputs. The linearised R² flatters the fit,
  // because the transform compresses exactly where the model struggles.
  const observed = clean.map((p) => p.throughputPerSec);
  const meanObserved = observed.reduce((a, b) => a + b, 0) / observed.length;
  let residual = 0;
  let total = 0;
  for (const p of clean) {
    residual += (p.throughputPerSec - uslThroughput(fit, p.concurrency)) ** 2;
    total += (p.throughputPerSec - meanObserved) ** 2;
  }
  const rSquared = total === 0 ? 1 : 1 - residual / total;

  const nMax = uslPeak(fit);

  // Did the MEASUREMENT turn over, or is the peak only a prediction? A fitted
  // N_max inside the swept range is the model's claim; the last point falling
  // below the best point is evidence we actually drove past it. Report both,
  // because a post that says "it goes retrograde" should mean the second.
  const bestMeasured = Math.max(...observed);
  const lastMeasured = clean[clean.length - 1].throughputPerSec;
  const highestSwept = clean[clean.length - 1].concurrency;

  return {
    ...fit,
    nMax,
    rSquared,
    retrogradeMeasured: lastMeasured < bestMeasured * 0.98,
    peakWithinSweep: Number.isFinite(nMax) && nMax <= highestSwept,
    clamped,
    thin: clean.length < 6,
    points: clean,
  };
}
