// Ses eğrisinden nota bölütleme
import type { PitchTrack } from './pitch';

export interface RawNote {
  /** saniye */
  start: number;
  end: number;
  /** Ölçülen ondalıklı perde (akort düzeltmesi öncesi) */
  pitch: number;
  /** 0..1 */
  velocity: number;
}

const MIN_NOTE_S = 0.1;

function median(a: number[]): number {
  if (!a.length) return NaN;
  const s = [...a].sort((x, y) => x - y);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

interface Seg {
  a: number; // ilk kare (dahil)
  b: number; // son kare (dahil)
  splitBefore: 'gap' | 'pitch' | 'energy';
}

export function segmentNotes(track: PitchTrack): RawNote[] {
  const { midi, rmsDb, hopSeconds: hop } = track;
  const n = midi.length;
  const p = Float32Array.from(midi);

  // 1) Kısa sessiz boşlukları köprüle (<= 40 ms, iki yanda benzer perde)
  for (let i = 1; i < n; i++) {
    if (!Number.isNaN(p[i]) || Number.isNaN(p[i - 1])) continue;
    let j = i;
    while (j < n && Number.isNaN(p[j])) j++;
    if (j < n && j - i <= 4 && Math.abs(p[j] - p[i - 1]) < 1.5 && Math.min(rmsDb[i], rmsDb[j - 1]) > -35) {
      for (let k = i; k < j; k++) p[k] = p[i - 1] + ((p[j] - p[i - 1]) * (k - i + 1)) / (j - i + 1);
    }
    i = j;
  }

  // 2) Sesli koşular + 5 karelik medyan süzgeç
  const runs: [number, number][] = [];
  for (let i = 0; i < n; ) {
    if (Number.isNaN(p[i])) { i++; continue; }
    let j = i;
    while (j + 1 < n && !Number.isNaN(p[j + 1])) j++;
    runs.push([i, j]);
    i = j + 1;
  }
  const sm = new Float32Array(n).fill(NaN);
  for (const [a, b] of runs) {
    for (let i = a; i <= b; i++) {
      const w: number[] = [];
      for (let k = Math.max(a, i - 2); k <= Math.min(b, i + 2); k++) w.push(p[k]);
      sm[i] = median(w);
    }
  }
  // Enerji eğrisi (3 kare düzleştirilmiş)
  const en = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    let s = 0, c = 0;
    for (let k = Math.max(0, i - 1); k <= Math.min(n - 1, i + 1); k++) { s += rmsDb[k]; c++; }
    en[i] = s / c;
  }

  // 3) Perde değişimiyle bölme
  const DEV = 0.6; // yarım ses
  const PERSIST = 5; // kare (50 ms)
  const segs: Seg[] = [];
  for (const [a, b] of runs) {
    let segStart = a;
    let reason: Seg['splitBefore'] = 'gap';
    let devStart = -1;
    for (let i = a; i <= b; i++) {
      const hist: number[] = [];
      const from = Math.max(segStart, (devStart >= 0 ? devStart : i) - 15);
      const to = devStart >= 0 ? devStart - 1 : i - 1;
      for (let k = from; k <= to; k++) hist.push(sm[k]);
      if (hist.length < 3) continue;
      const ref = median(hist);
      if (Math.abs(sm[i] - ref) > DEV) {
        if (devStart < 0) devStart = i;
        // Sapan kareler kendi aralarında tutarlı mı? (kayma sürüyorsa da bölünür; sonra birleşir)
        if (i - devStart + 1 >= PERSIST) {
          segs.push({ a: segStart, b: devStart - 1, splitBefore: reason });
          segStart = devStart;
          reason = 'pitch';
          devStart = -1;
        }
      } else {
        devStart = -1;
      }
    }
    segs.push({ a: segStart, b, splitBefore: reason });
  }

  // 4) Enerji çukuruyla bölme (aynı perdede tekrarlanan notalar: "dım dım")
  const segs2: Seg[] = [];
  const WIN = 20; // 200 ms
  const DEPTH = 6; // dB
  const MIN_GAP = 8; // 80 ms
  for (const s of segs) {
    let cur = s.a;
    let reason = s.splitBefore;
    let lastSplit = s.a;
    for (let i = s.a + MIN_GAP; i <= s.b - MIN_GAP; i++) {
      if (!(en[i] <= en[i - 1] && en[i] < en[i + 1])) continue;
      let lmax = -Infinity, rmax = -Infinity;
      for (let k = Math.max(s.a, i - WIN); k < i; k++) lmax = Math.max(lmax, en[k]);
      for (let k = i + 1; k <= Math.min(s.b, i + WIN); k++) rmax = Math.max(rmax, en[k]);
      if (lmax - en[i] >= DEPTH && rmax - en[i] >= DEPTH && i - lastSplit >= MIN_GAP) {
        segs2.push({ a: cur, b: i - 1, splitBefore: reason });
        cur = i;
        reason = 'energy';
        lastSplit = i;
      }
    }
    segs2.push({ a: cur, b: s.b, splitBefore: reason });
  }

  // 5) Notaya çevir
  const pitchOf = (a: number, b: number) => {
    const len = b - a + 1;
    const trim = len >= 6 ? Math.floor(len * 0.2) : 0;
    const w: number[] = [];
    for (let k = a + trim; k <= b - trim; k++) w.push(sm[k]);
    return median(w);
  };
  let notes = segs2.map((s) => ({
    a: s.a,
    b: s.b,
    reason: s.splitBefore,
    pitch: pitchOf(s.a, s.b),
  }));

  const rangeOf = (a: number, b: number) => {
    let lo = Infinity, hi = -Infinity;
    for (let k = a; k <= b; k++) { lo = Math.min(lo, sm[k]); hi = Math.max(hi, sm[k]); }
    return hi - lo;
  };
  // 6) Kısa parçaları (kayma/glide) komşuya kat; aynı perdede bölünenleri birleştir
  const dur = (x: { a: number; b: number }) => (x.b - x.a + 1) * hop;
  let changed = true;
  while (changed) {
    changed = false;
    for (let i = 0; i < notes.length; i++) {
      const x = notes[i];
      // Kısa ve perdesi oturmamış parça = kayarak geçiş / kaşıklama → nota değil
      const glide = dur(x) < 0.2 && rangeOf(x.a, x.b) > 0.9;
      if (dur(x) >= MIN_NOTE_S && !glide) continue;
      const prev = i > 0 && notes[i - 1].b === x.a - 1 ? notes[i - 1] : null;
      const next = i + 1 < notes.length && notes[i + 1].a === x.b + 1 ? notes[i + 1] : null;
      let target: typeof x | null = null;
      if (prev && next) {
        target = Math.abs(prev.pitch - x.pitch) <= Math.abs(next.pitch - x.pitch) ? prev : next;
        // Glide ise genelde hedef notaya aittir
        if (Math.abs(next.pitch - x.pitch) < 1.5 || glide) target = next;
      } else target = glide ? next : prev ?? next;
      if (target) {
        const keepReason = target === next ? x.reason : target.reason;
        target.a = Math.min(target.a, x.a);
        target.b = Math.max(target.b, x.b);
        if (target === next) target.reason = keepReason;
        target.pitch = pitchOf(target.a, target.b);
      }
      notes.splice(i, 1);
      changed = true;
      break;
    }
  }
  // Perde nedeniyle bölünmüş ama aslında aynı nota olan komşuları birleştir
  const merged: typeof notes = [];
  for (const x of notes) {
    const last = merged[merged.length - 1];
    if (last && x.reason === 'pitch' && x.a === last.b + 1 && Math.abs(x.pitch - last.pitch) < 0.45) {
      last.b = x.b;
      last.pitch = pitchOf(last.a, last.b);
    } else merged.push({ ...x });
  }
  notes = merged;

  // Başlangıç inceltme: ses takibi sesliliği geç yakalar.
  //  - sessizlikten sonra: enerjinin yükselmeye başladığı kareye geri git
  //  - perde değişiminde: ham perdenin iki nota arasındaki orta noktayı geçtiği kare
  for (let i = 0; i < notes.length; i++) {
    const x = notes[i];
    const prev = i > 0 ? notes[i - 1] : null;
    if (prev && prev.b === x.a - 1 && x.reason === 'pitch') {
      const mid = (prev.pitch + x.pitch) / 2;
      const up = x.pitch > prev.pitch;
      let k = x.a;
      while (k - 1 > prev.a + 2 && !Number.isNaN(midi[k - 1]) && (up ? midi[k - 1] > mid : midi[k - 1] < mid)) k--;
      // Geçişin başladığı yer: orta noktadan geriye, perdenin önceki notadan ayrıldığı kare
      let g = k;
      while (g - 1 > prev.a + 2 && !Number.isNaN(midi[g - 1]) && Math.abs(midi[g - 1] - prev.pitch) > 0.25 && x.a - g < 8) g--;
      const onset = Math.round((k + g) / 2);
      if (onset < x.a) {
        prev.b = onset - 1;
        x.a = onset;
      }
    } else if (!prev || prev.b < x.a - 1) {
      let peak = -Infinity;
      for (let k = x.a; k <= Math.min(x.b, x.a + 15); k++) peak = Math.max(peak, rmsDb[k]);
      let k = x.a;
      const floor = prev ? prev.b + 1 : 0;
      while (k - 1 >= floor && x.a - k < 12 && rmsDb[k - 1] >= peak - 12 && rmsDb[k - 1] < rmsDb[k] + 1) k--;
      x.a = k;
    }
  }

  // Hız (velocity): nota içi ortalama enerji
  const lin = (db: number) => Math.pow(10, db / 20);
  const energies = notes.map((x) => {
    let s = 0;
    for (let k = x.a; k <= x.b; k++) s += lin(rmsDb[k]);
    return s / (x.b - x.a + 1);
  });
  const maxE = Math.max(1e-9, ...energies);

  return notes
    .filter((x) => dur(x) >= MIN_NOTE_S && !Number.isNaN(x.pitch))
    .map((x, i) => ({
      start: x.a * hop,
      end: (x.b + 1) * hop,
      pitch: x.pitch,
      velocity: 0.45 + 0.55 * Math.sqrt(energies[notes.indexOf(x)] / maxE),
    }));
}
