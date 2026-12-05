// Akort sapması, gam (tonalite) tahmini ve gama oturtma
import type { RawNote } from './segment';

export const ROOTS = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];
export const ROOTS_TR: Record<string, string> = {
  C: 'Do', 'C#': 'Do#', D: 'Re', Eb: 'Mi♭', E: 'Mi', F: 'Fa', 'F#': 'Fa#',
  G: 'Sol', Ab: 'La♭', A: 'La', Bb: 'Si♭', B: 'Si',
};
export type Mode = 'major' | 'minor' | 'harmonic minor';
export const MODE_TR: Record<Mode, string> = {
  major: 'majör',
  minor: 'minör',
  'harmonic minor': 'armonik minör',
};
const MODE_STEPS: Record<Mode, number[]> = {
  major: [0, 2, 4, 5, 7, 9, 11],
  minor: [0, 2, 3, 5, 7, 8, 10],
  'harmonic minor': [0, 2, 3, 5, 7, 8, 11],
};

export interface Key {
  root: number; // 0..11 (C=0)
  mode: Mode;
}

export const keyName = (k: Key) => `${ROOTS[k.root]} ${k.mode}`;
export const keyLabel = (k: Key) => `${ROOTS_TR[ROOTS[k.root]]} ${MODE_TR[k.mode]}`;
export const keyChromas = (k: Key) => new Set(MODE_STEPS[k.mode].map((s) => (k.root + s) % 12));

export function parseKey(name: string): Key {
  const [r, ...m] = name.split(' ');
  const root = Math.max(0, ROOTS.indexOf(r));
  const mode = (m.join(' ') || 'major') as Mode;
  return { root, mode: MODE_STEPS[mode] ? mode : 'major' };
}

const wrap = (f: number) => f - Math.round(f); // [-0.5, 0.5]

/**
 * Akort sapması (yarım ses cinsinden). Notaların küsurat kısımlarının
 * dairesel ortalaması — kişi 440 Hz'e göre kaymış söylese de doğru yarım sese oturur.
 * mode='local': her nota için komşu notalardan (kayan akort) hesaplanır.
 */
export function tuningOffsets(notes: RawNote[], mode: 'local' | 'global' | 'none'): number[] {
  if (mode === 'none' || !notes.length) return notes.map(() => 0);
  const circ = (idx: number[], weightFn: (i: number) => number) => {
    let s = 0, c = 0;
    for (const i of idx) {
      const w = weightFn(i) * (notes[i].end - notes[i].start);
      const ang = 2 * Math.PI * wrap(notes[i].pitch);
      s += w * Math.sin(ang);
      c += w * Math.cos(ang);
    }
    return Math.atan2(s, c) / (2 * Math.PI);
  };
  const all = notes.map((_, i) => i);
  const global = circ(all, () => 1);
  if (mode === 'global') return notes.map(() => global);
  // Yerel (kayan akort): küsuratları sürekli bir diziye "aç" (unwrap) —
  // sapma ±50 cent sınırını geçse bile ardışık aralıklar korunur.
  const durs = notes.map((n) => Math.max(0.05, n.end - n.start));
  const u: number[] = [];
  let ref = global;
  for (let i = 0; i < notes.length; i++) {
    const f = wrap(notes[i].pitch);
    const k = Math.round(ref - f);
    u.push(f + k);
    // Referans: son notaların süre ağırlıklı ortalaması
    let s = 0, w = 0;
    for (let j = Math.max(0, u.length - 5); j < u.length; j++) { s += u[j] * durs[j]; w += durs[j]; }
    ref = s / w;
  }
  // Açılmış dizi bütünüyle tam sayı kadar kaymış olabilir (dalgalı sesle birikir): küresele geri getir
  {
    let s = 0, w = 0;
    for (let i = 0; i < u.length; i++) { s += u[i] * durs[i]; w += durs[i]; }
    const k = Math.round(s / w - global);
    if (k) for (let i = 0; i < u.length; i++) u[i] -= k;
  }
  return notes.map((_, i) => {
    let s = 0, w = 0;
    for (let k = Math.max(0, i - 6); k <= Math.min(notes.length - 1, i + 6); k++) {
      const wk = Math.exp(-((k - i) ** 2) / (2 * 9)) * durs[k];
      s += u[k] * wk;
      w += wk;
    }
    // Kayma küresel tahminden en fazla ~60 cent uzaklaşabilir
    return s / w;
  });
}

// Krumhansl–Kessler tonalite profilleri
const KK_MAJOR = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
const KK_MINOR = [6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];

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

export interface KeyMatch {
  key: Key;
  name: string;
  score: number;
  /** 0..100, kullanıcıya gösterilen uyum */
  confidence: number;
}

/** midis: akort düzeltilmiş tam sayı perdeler */
export function detectKeys(midis: number[], durations: number[]): KeyMatch[] {
  const hist = new Array(12).fill(0);
  midis.forEach((m, i) => (hist[((m % 12) + 12) % 12] += Math.sqrt(Math.max(0.05, durations[i]))));
  const pc = (m: number) => ((m % 12) + 12) % 12;
  const last = midis.length ? pc(midis[midis.length - 1]) : -1;
  const first = midis.length ? pc(midis[0]) : -1;
  const total = hist.reduce((s, v) => s + v, 0) || 1;
  const out: KeyMatch[] = [];
  for (let r = 0; r < 12; r++) {
    for (const mode of ['major', 'minor'] as Mode[]) {
      const prof = mode === 'major' ? KK_MAJOR : KK_MINOR;
      const rot = prof.map((_, i) => prof[(i - r + 12) % 12]);
      const key: Key = { root: r, mode };
      const inScale = keyChromas(key);
      const fit = hist.reduce((s, v, i) => s + (inScale.has(i) ? v : 0), 0) / total;
      // Profil benzerliği + gama uyan nota oranı + durak (son/ilk nota) ipucu
      let score = 0.5 * pearson(hist, rot) + 1.5 * fit;
      if (last === r) score += 0.15; // melodiler çoğunlukla durakta biter
      if (first === r) score += 0.05;
      if (last === (r + 7) % 12) score += 0.03;
      out.push({ key, name: keyName(key), score, confidence: Math.round(fit * 100) });
    }
  }
  return out.sort((a, b) => b.score - a.score);
}

export type SnapMode = 'off' | 'smart' | 'full';

/**
 * pitch: akort düzeltilmiş ondalıklı perde.
 * smart: yalnızca belirsiz (gamdaki komşu notaya ~70 cent'ten yakın) notaları oturtur;
 * net söylenmiş gam dışı (kromatik) notalara dokunmaz.
 */
export function snapPitch(pitch: number, key: Key, mode: SnapMode): number {
  const rounded = Math.round(pitch);
  if (mode === 'off') return rounded;
  const chromas = keyChromas(key);
  if (chromas.has(((rounded % 12) + 12) % 12)) return rounded;
  let best = rounded, bestD = Infinity;
  for (let m = rounded - 2; m <= rounded + 2; m++) {
    if (!chromas.has(((m % 12) + 12) % 12)) continue;
    const dd = Math.abs(pitch - m);
    if (dd < bestD) { bestD = dd; best = m; }
  }
  if (mode === 'full') return best;
  return bestD < 0.7 ? best : rounded;
}
