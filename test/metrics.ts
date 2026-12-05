import type { TruthNote } from './synth';

export interface Est {
  midi: number;
  start: number;
  end: number;
}

/** mir_eval benzeri: başlangıç ±tol içinde ve perde eşitse eşleşme (açgözlü, bire bir). */
export function noteF(truth: TruthNote[], est: Est[], tol = 0.07, checkPitch = true) {
  const used = new Set<number>();
  let tp = 0;
  for (const t of truth) {
    let best = -1, bd = Infinity;
    est.forEach((e, i) => {
      if (used.has(i)) return;
      const d = Math.abs(e.start - t.start);
      if (d <= tol && (!checkPitch || e.midi === t.midi) && d < bd) {
        bd = d;
        best = i;
      }
    });
    if (best >= 0) {
      used.add(best);
      tp++;
    }
  }
  const p = est.length ? tp / est.length : 0;
  const r = truth.length ? tp / truth.length : 0;
  return { f: p + r ? (2 * p * r) / (p + r) : 0, p, r };
}
