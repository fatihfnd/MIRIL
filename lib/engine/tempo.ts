// Tempo ve vuruş fazı tahmini (nota başlangıçlarından)

export interface Onset {
  t: number;
  w: number;
}

const SUBDIV = 2; // sekizlik ızgara üzerinde uyum ölç

/** Belirli bir BPM için ızgaraya dairesel uyum (0..1) ve en iyi faz (saniye, ızgara adımı içinde). */
export function gridFit(onsets: Onset[], bpm: number, subdiv = SUBDIV) {
  const g = 60 / bpm / subdiv;
  let s = 0, c = 0, W = 0;
  for (const o of onsets) {
    const ang = (2 * Math.PI * o.t) / g;
    s += o.w * Math.sin(ang);
    c += o.w * Math.cos(ang);
    W += o.w;
  }
  const R = W ? Math.hypot(s, c) / W : 0;
  let phase = (Math.atan2(s, c) / (2 * Math.PI)) * g;
  if (phase < 0) phase += g;
  return { R, phase, grid: g };
}

/** Tempo tahmini: 60–180 BPM taranır; insan tempo önseli (~105 BPM) ile ağırlıklandırılır. */
export function estimateTempo(onsets: Onset[]): { bpm: number; confidence: number } {
  if (onsets.length < 4) return { bpm: 100, confidence: 0 };
  let best = { bpm: 100, score: -Infinity, R: 0 };
  for (let bpm = 60; bpm <= 180; bpm += 0.5) {
    const { R } = gridFit(onsets, bpm);
    const prior = Math.exp(-0.5 * (Math.log2(bpm / 105) / 0.45) ** 2);
    const score = Math.pow(R, 6) * prior;
    if (score > best.score) best = { bpm, score, R };
  }
  // İnce ayar (0.1 BPM)
  let fine = best;
  for (let bpm = best.bpm - 0.5; bpm <= best.bpm + 0.5; bpm += 0.1) {
    const { R } = gridFit(onsets, bpm);
    const prior = Math.exp(-0.5 * (Math.log2(bpm / 105) / 0.45) ** 2);
    const score = Math.pow(R, 6) * prior;
    if (score > fine.score) fine = { bpm, score, R };
  }
  return { bpm: Math.round(fine.bpm * 10) / 10, confidence: Math.round(fine.R * 100) };
}

/**
 * Izgara başlangıcı (1. ölçünün 1. vuruşu, saniye).
 * knownBeat verilirse (metronom), faz ±80 ms içinde başlangıçlara göre ince ayarlanır.
 */
export function gridOrigin(onsets: Onset[], bpm: number, knownBeat?: number): number {
  const beat = 60 / bpm;
  if (!onsets.length) return knownBeat ?? 0;
  const first = Math.min(...onsets.map((o) => o.t));
  if (knownBeat !== undefined) {
    // Metronom vuruşlarına en yakın faz; gecikmeyi düzelt
    let bestShift = 0, bestR = -1;
    for (let sh = -0.08; sh <= 0.08; sh += 0.005) {
      let s = 0, c = 0, W = 0;
      const g = beat / SUBDIV;
      for (const o of onsets) {
        const ang = (2 * Math.PI * (o.t - knownBeat - sh)) / g;
        s += o.w * Math.sin(ang);
        c += o.w * Math.cos(ang);
        W += o.w;
      }
      const R = W ? c / W : 0; // fazın 0'da olmasını iste
      if (R > bestR) { bestR = R; bestShift = sh; }
    }
    const origin = knownBeat + bestShift;
    // Kullanıcı geri sayımdan önce başladıysa bir ölçü geri al
    return first < origin - beat / 4 ? origin - 4 * beat * Math.ceil((origin - first) / (4 * beat)) : origin;
  }
  const { phase, grid } = gridFit(onsets, bpm);
  // İlk notaya en yakın ızgara noktası = 1. ölçü başı (ilk nota vuruş 1'e gelir)
  const k = Math.round((first - phase) / grid);
  return phase + k * grid;
}
