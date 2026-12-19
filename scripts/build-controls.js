// Matched quiet-period controls for the replay in the paper. For every event in server/services/backtest.js the SAME site is replayed over
// the same calendar window one and two years earlier (same season). Check in a landslide catalogue that no landslide was recorded at the site in
// those windows before you call them "quiet", and edit OFFSETS_DAYS if you want other years.   Run:  node scripts/build-controls.js
// Needs internet (Open-Meteo archive, same as build-backtest). Writes server/seed/controls.json. Resumable; if you hit HTTP 429 wait and run again.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SITES } from '../server/data/sites.js';
import { loadModel } from '../server/services/model.js';
import { EVENTS, fetchArchive, replayEvent } from '../server/services/backtest.js';

const OFFSETS_DAYS = [365, 730];
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'server');
const out = path.join(root, 'seed', 'controls.json');
fs.mkdirSync(path.dirname(out), { recursive: true });
const readJson = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } };
const terrain = { ...readJson(path.join(root, 'data', 'terrain.json'), {}), ...readJson(path.join(root, 'seed', 'terrain.json'), {}) };
const model = loadModel();
const done = new Map(readJson(out, { controls: [] }).controls.map((c) => [c.id, c]));
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
const save = () => fs.writeFileSync(out, JSON.stringify({ generatedAt: Date.now(), model: model.source, controls: [...done.values()] }));

outer: for (const ev of EVENTS) {
  const site = SITES.find((s) => s.id === ev.siteId);
  if (!site) { console.log('skip ', ev.id, '- site not in the current region (set REGION=india?)'); continue; }
  for (const days of OFFSETS_DAYS) {
    const at = new Date(Date.parse(ev.at) - days * 864e5).toISOString();
    const id = `${ev.id}-minus${days}d`;
    if (done.has(id)) { console.log('have ', id); continue; }
    try {
      const weather = await fetchArchive(site, Date.parse(at));
      const tr = terrain[site.id] || { slope: 25, estimated: true };
      const r = replayEvent({ event: { ...ev, id, at }, site, terrain: tr, weather, model });
      if (!r.series.length) throw new Error('archive returned no data for this window');
      const peak = Math.max(...r.series.map((p) => p.lhi));      // peak over the same 5-day window as the real event
      done.set(id, { id, siteId: site.id, at, peakLhi: peak, crossedWarning: peak >= 40, crossedDanger: peak >= 60, terrainEstimated: !!tr.estimated });
      console.log(`ok   ${id}: peak LHI ${peak}${peak >= 40 ? ' (crossed Warning)' : ''}${peak >= 60 ? ' (crossed Danger)' : ''}`);
    } catch (e) { console.log(`stop ${id}: ${e.message}. Progress saved - run again later.`); break outer; }
    save(); await pause(4000);
  }
}
save();
const all = [...done.values()];
console.log(`${all.length} control window(s): ${all.filter((c) => c.crossedWarning).length} crossed Warning, ${all.filter((c) => c.crossedDanger).length} crossed Danger.`);
