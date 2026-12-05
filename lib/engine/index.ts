// MIRIL nota motoru: analiz (bir kez, ağır) + render (ayar değiştikçe, anında)
import { resampleTo16k, trackPitch, type PitchTrack } from './pitch';
import { segmentNotes, type RawNote } from './segment';
import {
  detectKeys, keyName, parseKey, snapPitch, tuningOffsets,
  type KeyMatch, type SnapMode,
} from './theory';
import { estimateTempo, gridOrigin, type Onset } from './tempo';
import { fitKeys, correctedPitches } from './keyfit';

export type { RawNote, KeyMatch, SnapMode, PitchTrack };
export { keyLabel, parseKey, keyName, keyChromas, ROOTS, ROOTS_TR, MODE_TR } from './theory';
export type { Mode } from './theory';

export interface CleanNote {
  midi: number;
  /** saniye, 1. ölçü başından */
  time: number;
  duration: number;
  velocity: number;
}

export interface Analysis {
  track: PitchTrack;
  rawNotes: RawNote[];
  keys: KeyMatch[];
  tempo: { bpm: number; confidence: number };
  /** Metronomla kaydedildiyse 1. ölçü başının kayıttaki zamanı */
  metronomeDownbeat?: number;
  durationSeconds: number;
}

export interface RenderSettings {
  key: string; // ör. "A minor"
  snap: SnapMode;
  bpm: number;
  /** Izgara: 4 = dörtlük, 8 = sekizlik, 16 = onaltılık */
  grid: 4 | 8 | 16;
  /** 0 = doğal zamanlama, 1 = tam ızgaraya */
  quantize: number;
  tuning: 'local' | 'global' | 'none';
  /** Oktav kaydırma (-2..2) */
  octave: number;
  /** Ölçüdeki vuruş sayısı: 4 = 4/4, 3 = 3/4 */
  meter: 3 | 4;
}

export interface RenderResult {
  notes: CleanNote[];
  /** Kayıt zamanından MIDI zamanına geçiş: midiTime = recTime - origin */
  origin: number;
  /** Akort düzeltmesi sonrası ondalıklı perdeler (piyano rulosunda eğri için) */
  tuningCents: number;
}

export function analyze(
  channel: Float32Array,
  sampleRate: number,
  opts: { metronomeBpm?: number; metronomeDownbeat?: number } = {}
): Analysis {
  const x = resampleTo16k(channel, sampleRate);
  const track = trackPitch(x);
  const rawNotes = segmentNotes(track);

  // Gam ve akort birlikte bulunur (amatör seste kayık aralıklara dayanıklı)
  const keys = fitKeys(rawNotes);

  const onsets: Onset[] = rawNotes.map((n) => ({ t: n.start, w: n.velocity }));
  const tempo = opts.metronomeBpm
    ? { bpm: opts.metronomeBpm, confidence: 100 }
    : estimateTempo(onsets);

  return {
    track,
    rawNotes,
    keys,
    tempo,
    metronomeDownbeat: opts.metronomeDownbeat,
    durationSeconds: x.length / 16000,
  };
}

export function defaultSettings(a: Analysis): RenderSettings {
  return {
    key: a.keys[0]?.name ?? 'C major',
    snap: 'full',
    bpm: a.tempo.bpm,
    grid: 16,
    quantize: 1,
    tuning: 'local',
    octave: 0,
    meter: 4,
  };
}

export function render(a: Analysis, s: RenderSettings): RenderResult {
  const raw = a.rawNotes;
  if (!raw.length) return { notes: [], origin: 0, tuningCents: 0 };
  const key = parseKey(s.key);
  const corr = correctedPitches(raw, key, s.tuning);
  const onsets: Onset[] = raw.map((n) => ({ t: n.start, w: n.velocity }));
  const origin = gridOrigin(onsets, s.bpm, a.metronomeDownbeat);
  const g = (60 / s.bpm) * (4 / s.grid);
  const q = Math.max(0, Math.min(1, s.quantize));

  let notes: CleanNote[] = raw.map((n, i) => {
    const t0 = n.start - origin;
    const t1 = n.end - origin;
    const qs = Math.round(t0 / g) * g;
    let qe = Math.round(t1 / g) * g;
    if (qe <= qs) qe = qs + g;
    const start = t0 + (qs - t0) * q;
    const end = t1 + (qe - t1) * q;
    return {
      midi: snapPitch(corr[i], key, s.snap) + 12 * s.octave,
      time: start,
      duration: Math.max(0.05, end - start),
      velocity: n.velocity,
    };
  });

  // Aynı ızgara noktasına düşen notalardan kısa olanı at; çakışmaları kes (tek ses)
  notes.sort((x, y) => x.time - y.time);
  const out: CleanNote[] = [];
  for (const n of notes) {
    const last = out[out.length - 1];
    if (last && Math.abs(n.time - last.time) < g * 0.5 * q + 0.02) {
      if (n.duration > last.duration) out[out.length - 1] = n;
      continue;
    }
    if (last && last.time + last.duration > n.time) last.duration = Math.max(0.05, n.time - last.time);
    out.push(n);
  }
  // Ölçü başından önceye taşan zamanları sıfırla
  for (const n of out) {
    if (n.time < 0) {
      n.duration = Math.max(0.05, n.duration + n.time);
      n.time = 0;
    }
    n.time = Math.round(n.time * 1000) / 1000;
    n.duration = Math.round(n.duration * 1000) / 1000;
  }
  const meanOff = raw.reduce((acc, n, i) => acc + (n.pitch - corr[i]), 0) / raw.length;
  return { notes: out, origin, tuningCents: Math.round(meanOff * 100) };
}

export { keyName as formatKey };
export function keyFromName(name: string) {
  return parseKey(name);
}
export const _internal = { snapPitch, tuningOffsets, detectKeys, estimateTempo, gridOrigin };
