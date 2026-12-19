// Reproduces every synthetic-scenario number in the paper (design storm, sensitivity sweeps, priority and corridor sweeps).
// Uses the SAME risk code as the live server. No network needed.   Run:  node scripts/design-storm.js
process.env.REGION = 'india';                       // all 67 sites and 19 corridors
const { evaluate, levelOf, LEVEL_MIN } = await import('../server/services/risk.js');
const { Model } = await import('../server/services/model.js');
const { SITES, ROADS, GEOLOGY } = await import('../server/data/sites.js');
const { haversineKm, pointPolylineKm } = await import('../server/services/geo.js');
const model = new Model();
const geo = GEOLOGY.sandstone_shale;

// ---------- design storm: 14 days, hourly ----------
const N = 336, BASE = 0.15, PEAK = 6, SIGMA = 12, CENTRE = 200;          // mm/h, mm/h, h, hour of the pulse centre
const BUCKET = { theta0: 0.24, gain: 0.0005, thetaB: 0.21, recess: 0.015 }; // gain = theta rise per mm; recess = fraction/h toward thetaB
const rainAt = (h, scale = 1) => scale * (BASE + PEAK * Math.exp(-0.5 * ((h - CENTRE) / SIGMA) ** 2));
function storm(scale = 1) {
  const rain = Array.from({ length: N }, (_, h) => rainAt(h, scale));
  const theta = []; let x = BUCKET.theta0;
  for (let h = 0; h < N; h++) { x = x + BUCKET.gain * rain[h] - BUCKET.recess * (x - BUCKET.thetaB); x = Math.min(geo.thetaSat, Math.max(0.05, x)); theta.push(x); }
  return { rain, theta };
}
function run({ slope = 36, scale = 1, thetaR = 0.12, g = geo } = {}) {
  const { rain, theta } = storm(scale); const out = [];
  for (let h = 0; h < N; h += 3) out.push({ h, ...evaluate({ geology: g, slopeDeg: slope, past: rain.slice(0, h + 1), theta: theta[h], model, thetaR }) });
  return out;
}
const peak = (o) => Math.max(...o.map((e) => e.lhi));
const first = (o, t) => { const e = o.find((p) => p.lhi >= t); return e ? e.h : null; };
const sum = (a) => a.reduce((x, y) => x + y, 0);
const base = run();
console.log('== Design storm (36 deg, sandstone-shale) ==');
console.log('pulse total mm', (SIGMA * PEAK * Math.sqrt(2 * Math.PI)).toFixed(1), '| baseline mm', (BASE * N).toFixed(1), '| 14-day total mm', sum(Array.from({ length: N }, (_, h) => rainAt(h))).toFixed(1));
console.log('peak LHI', peak(base), '| Warning hour', first(base, 40), '| Danger hour', first(base, 60), '| Critical hour', first(base, 80));
console.log('peak by slope', Object.fromEntries([20, 25, 30, 35, 36].map((s) => [s, peak(run({ slope: s }))])));
console.log('peak by rain scale', Object.fromEntries([0.3, 0.4, 0.5, 0.6, 0.7, 1, 1.5].map((s) => [s, peak(run({ scale: s }))])));
console.log('== thetaR sensitivity (peak LHI) ==');
const tr = [0.08, 0.12, 0.16].map((t) => ({ t, p: peak(run({ thetaR: t })) }));
console.log(tr.map((x) => `thetaR=${x.t}: ${x.p}`).join(' | '), '| max change vs 0.12:', Math.max(...tr.map((x) => Math.abs(x.p - peak(base)))).toFixed(1));

// ---------- soil classes under identical weather (Fig. lhi b): 60 mm in 24 h, theta 0.28, 35 deg, light antecedent rain ----------
console.log('== Soil classes (60 mm/24 h, theta 0.28, 35 deg, antecedent 0.15 mm/h) ==');
for (const [k, g] of Object.entries(GEOLOGY)) {
  const e = evaluate({ geology: g, slopeDeg: 35, past: Array(168).fill(0.15).concat(Array(24).fill(60 / 24)), theta: 0.28, model });
  console.log(k.padEnd(16), 'LHI', e.lhi, 'FS', e.fs);
}

// ---------- priority and corridor sweeps on a synthetic regional storm ----------
// Every one of the 67 sites gets its own geology, a synthetic slope (uniform 15-40 deg, fixed seed) and the design storm at its peak hour.
// 20 synthetic citizen reports (fixed seed) are placed within 2 km of random sites; 30 % are verified. This stresses the priority constants; it is NOT live data.
function rng(seed) { return () => { seed |= 0; seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; };
const R = rng(2027);
const PEAK_H = base.reduce((a, b) => (b.lhi > a.lhi ? b : a)).h;
const { rain, theta } = storm(1);
const sites = SITES.map((s) => {
  const slope = 15 + 25 * R();
  const e = evaluate({ geology: GEOLOGY[s.geology], slopeDeg: slope, past: rain.slice(0, PEAK_H + 1), theta: theta[PEAK_H], model });
  return { ...s, slope, lhi: e.lhi };
});
const reports = Array.from({ length: 20 }, () => { const s = SITES[Math.floor(R() * SITES.length)]; const d = 2 * R() / 111; return { lat: s.lat + d, lng: s.lng, verified: R() < 0.3 }; });
const nearRoad = new Set(ROADS.flatMap((r) => sites.filter((s) => pointPolylineKm(s, r.pts) <= 30).map((s) => s.id)));
function priorities(P) {
  return sites.map((s) => {
    const E = Math.min(1, Math.log10(Math.max(s.pop, 10)) / 6);
    let v = 0, u = 0; for (const r of reports) if (haversineKm(s, r) <= 3) r.verified ? v++ : u++;
    return Math.min(100, s.lhi * (P.a + P.b * E) + P.v * v + P.u * Math.min(u, P.cap) + (nearRoad.has(s.id) ? P.corr : 0));
  });
}
const rank = (a) => { const idx = a.map((v, i) => [v, i]).sort((x, y) => x[0] - y[0]); const r = Array(a.length); for (let i = 0; i < idx.length;) { let j = i; while (j + 1 < idx.length && idx[j + 1][0] === idx[i][0]) j++; for (let k = i; k <= j; k++) r[idx[k][1]] = (i + j) / 2; i = j + 1; } return r; };
const spearman = (a, b) => { const x = rank(a), y = rank(b), n = x.length, mx = sum(x) / n, my = sum(y) / n; let c = 0, vx = 0, vy = 0; for (let i = 0; i < n; i++) { c += (x[i] - mx) * (y[i] - my); vx += (x[i] - mx) ** 2; vy += (y[i] - my) ** 2; } return c / Math.sqrt(vx * vy); };
const top = (a, k = 10) => new Set(a.map((v, i) => [v, i]).sort((x, y) => y[0] - x[0]).slice(0, k).map((p) => p[1]));
const P0 = { a: 0.55, b: 0.45, v: 6, u: 2, cap: 3, corr: 5 };
const p0 = priorities(P0), t0 = top(p0);
console.log('== Priority sweep (synthetic regional storm, peak hour', PEAK_H, ') ==');
console.log('sites with reports within 3 km:', sites.filter((s) => reports.some((r) => haversineKm(s, r) <= 3)).length, '| verified reports:', reports.filter((r) => r.verified).length);
let minRho = 1, minOv = 10;
for (const [name, vals] of Object.entries({ a: [0.275, 0.825], b: [0.225, 0.675], v: [3, 9], u: [1, 3], cap: [2, 4], corr: [2.5, 7.5] })) {
  for (const val of vals) {
    const p = priorities({ ...P0, [name]: val }), rho = spearman(p0, p), ov = [...top(p)].filter((i) => t0.has(i)).length;
    minRho = Math.min(minRho, rho); minOv = Math.min(minOv, ov);
    console.log(`${name}=${val}`.padEnd(10), 'Spearman', rho.toFixed(3), '| top-10 overlap', ov);
  }
}
console.log('WORST CASE: Spearman', minRho.toFixed(3), '| top-10 overlap', minOv);
const statusOf = (lhi, d) => (lhi >= 80 + d ? 3 : lhi >= 60 + d ? 2 : lhi >= 40 + d ? 1 : 0);
const roadStatus = (d) => ROADS.map((r) => { const near = sites.filter((s) => pointPolylineKm(s, r.pts) <= 30); return statusOf(near.length ? Math.max(...near.map((s) => s.lhi)) : 0, d); });
const r0 = roadStatus(0);
console.log('== Corridor thresholds ==  base statuses (0 open,1 caution,2 risk,3 blocked):', r0.join(''));
for (const d of [-5, 5]) { const r = roadStatus(d); console.log(`shift ${d > 0 ? '+' : ''}${d}: corridors changed`, r.filter((x, i) => x !== r0[i]).length, 'of', r0.length); }
