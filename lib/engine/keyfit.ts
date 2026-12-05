// Gam + akort birlikte: amatör seste aralıklar kayık söylenir (ör. Do→Si yarım ses yerine
// çeyrek ses, oktav sıçraması 14 yarım ses). 12 yarım seslik ızgaraya yuvarlamak yerine
// melodiyi 7 sesli gam ızgarasına en iyi oturtan (gam, akort kayması) çiftini ararız.
import type { RawNote } from './segment';
import { keyChromas, keyName, type Key, type KeyMatch, type Mode } from './theory';

const SIGMA = 0.3; // yarım ses — gam notasına "yakın" sayılma genişliği
const KK_MAJOR = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
const KK_MINOR = [6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];

const pc = (m: number) => ((m % 12) + 12) % 12;
const weightOf = (n: RawNote) => Math.sqrt(Math.max(0.05, n.end - n.start));

/** x'e en yakın gam notası ve uzaklığı */
export function nearestInScale(x: number, chromas: Set<number>) {
  const r = Math.round(x);
  let best = r, bd = Infinity;
  for (let m = r - 2; m <= r + 2; m++) {
    if (!chromas.has(pc(m))) continue;
    const d = Math.abs(x - m);
    if (d < bd) { bd = d; best = m; }
  }
  return { target: best, d: bd };
}

/** Melodinin ortanca perdesi — gerilme (stretch) bunun etrafında uygulanır */
function centerOf(notes: RawNote[]) {
  const p = notes.map((n) => n.pitch).sort((a, b) => a - b);
  return p[p.length >> 1] ?? 60;
}

/**
 * Söylenen perdeyi gam ızgarasına taşır: kayma (offset) + aralık gerilmesi (stretch).
 * Amatörler aralıkları çoğu zaman büyütür (ör. 7 yerine 8 yarım ses, oktav yerine 14);
 * stretch < 1 bunu telafi eder.
 */
export const mapPitch = (p: number, center: number, off: number, stretch: number) =>
  center + (p - center) * stretch - off;

function fitAt(notes: RawNote[], chromas: Set<number>, off: number, stretch: number, center: number) {
  let s = 0, W = 0, near = 0;
  for (const n of notes) {
    const w = weightOf(n);
    const { d } = nearestInScale(mapPitch(n.pitch, center, off, stretch), chromas);
    s += w * Math.exp(-(d * d) / (2 * SIGMA * SIGMA));
    if (d < 0.35) near += w;
    W += w;
  }
  return { fit: W ? s / W : 0, near: W ? near / W : 0 };
}

const STRETCHES = [0.86, 0.89, 0.92, 0.95, 0.975, 1, 1.025];

/** Verilen gam için en iyi kayma + gerilme */
export function bestOffsetForKey(notes: RawNote[], key: Key) {
  const chromas = keyChromas(key);
  const center = centerOf(notes);
  let best = { offset: 0, stretch: 1, fit: -1, near: 0, center };
  for (const st of STRETCHES) {
    for (let off = -0.5; off < 0.5; off += 0.02) {
      const r = fitAt(notes, chromas, off, st, center);
      // eşitlikte 0 kaymayı ve gerilmesizliği tercih et
      const score = r.fit - 0.02 * Math.abs(off) - 0.6 * Math.abs(1 - st);
      if (score > best.fit) best = { offset: off, stretch: st, fit: score, near: r.near, center };
    }
  }
  return best;
}

function pearson(a: number[], b: number[]) {
  const n = a.length;
  const ma = a.reduce((s, v) => s + v, 0) / n;
  const mb = b.reduce((s, v) => s + v, 0) / n;
  let num = 0, da = 0, db = 0;
  for (let i = 0; i < n; i++) {
    num += (a[i] - ma) * (b[i] - mb);
    da += (a[i] - ma) ** 2;
    db += (b[i] - mb) ** 2;
  }
  return da && db ? num / Math.sqrt(da * db) : 0;
}

export interface KeyFit extends KeyMatch {
  offset: number;
  stretch: number;
}

export function fitKeys(notes: RawNote[]): KeyFit[] {
  if (!notes.length) return [];
  const out: KeyFit[] = [];
  for (let r = 0; r < 12; r++) {
    for (const mode of ['major', 'minor'] as Mode[]) {
      const key: Key = { root: r, mode };
      const chromas = keyChromas(key);
      const { offset, stretch, center, fit, near } = bestOffsetForKey(notes, key);
      // Oturtulmuş notaların perde sınıfı dağılımı → tonalite profili + durak notası
      const hist = new Array(12).fill(0);
      const snapped = notes.map((n) => nearestInScale(mapPitch(n.pitch, center, offset, stretch), chromas).target);
      snapped.forEach((m, i) => (hist[pc(m)] += weightOf(notes[i])));
      const prof = mode === 'major' ? KK_MAJOR : KK_MINOR;
      const rot = prof.map((_, i) => prof[(i - r + 12) % 12]);
      let score = fit + 0.3 * pearson(hist, rot);
      if (pc(snapped[snapped.length - 1]) === r) score += 0.08;
      if (pc(snapped[0]) === r) score += 0.02;
      if (pc(snapped[snapped.length - 1]) === (r + 7) % 12) score += 0.02;
      out.push({ key, name: keyName(key), score, confidence: Math.round(near * 100), offset, stretch });
    }
  }
  return out.sort((a, b) => b.score - a.score);
}

/**
 * Notaların gam ızgarasına taşınmış (akort + gerilme + yavaş kayma düzeltilmiş) ondalıklı perdeleri.
 * mode: local = yavaş kaymayı da izle; global = tek kayma/gerilme; none = ham perde.
 */
export function correctedPitches(notes: RawNote[], key: Key, mode: 'local' | 'global' | 'none'): number[] {
  if (mode === 'none' || !notes.length) return notes.map((n) => n.pitch);
  const chromas = keyChromas(key);
  const { offset, stretch, center } = bestOffsetForKey(notes, key);
  const x = notes.map((n) => mapPitch(n.pitch, center, offset, stretch));
  if (mode === 'global') return x;
  const res = x.map((v) => v - nearestInScale(v, chromas).target);
  const w = notes.map(weightOf);
  return x.map((v, i) => {
    let s = 0, W = 0;
    for (let k = Math.max(0, i - 6); k <= Math.min(notes.length - 1, i + 6); k++) {
      const wk = Math.exp(-((k - i) ** 2) / (2 * 9)) * w[k];
      s += res[k] * wk;
      W += wk;
    }
    return v - Math.max(-0.35, Math.min(0.35, s / W));
  });
}
