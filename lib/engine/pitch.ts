// Tek sesli (monofonik) ses takibi: pYIN yaklaşımı
// (Mauch & Dixon 2014): her karede YIN olasılıklı aday perdeleri +
// Viterbi (HMM) ile en olası ses eğrisi. Model dosyası gerektirmez.
import { FFT } from './fft';

export const ANALYSIS_SR = 16000;
export const HOP = 160; // 10 ms
const FRAME = 1024; // 64 ms
const WIN = FRAME / 2; // YIN integral penceresi
const FMIN = 60;
const FMAX = 1000;

// HMM perde ızgarası: MIDI 34 (~58 Hz) – 85 (~1109 Hz), 20 cent adım
const MIDI_LO = 34;
const MIDI_HI = 85;
const BIN_RES = 0.2;
const N_BINS = Math.round((MIDI_HI - MIDI_LO) / BIN_RES) + 1;
const MAX_JUMP_BINS = 15; // kare başına en fazla 3 yarım ses
const P_SWITCH = 0.01; // sesli <-> sessiz geçiş olasılığı

export interface PitchTrack {
  hopSeconds: number;
  /** Kare başına MIDI (ondalıklı); sessiz kare = NaN */
  midi: Float32Array;
  /** Kare başına sesli olma olasılığı */
  voicedProb: Float32Array;
  /** Kare başına RMS (dB, en yükseğe göre, <= 0) */
  rmsDb: Float32Array;
}

export const hzToMidi = (hz: number) => 69 + 12 * Math.log2(hz / 440);

/** Mono'ya indir + 16 kHz'e yeniden örnekle (alçak geçiren FIR + doğrusal enterpolasyon). */
export function resampleTo16k(input: Float32Array, sr: number): Float32Array {
  if (sr === ANALYSIS_SR) return Float32Array.from(input);
  const ratio = sr / ANALYSIS_SR;
  let src = input;
  if (ratio > 1) {
    // Kesim ~7 kHz, 63 tap Hann pencereli sinc
    const taps = 63;
    const fc = 7000 / sr;
    const h = new Float32Array(taps);
    let sum = 0;
    for (let i = 0; i < taps; i++) {
      const m = i - (taps - 1) / 2;
      const sinc = m === 0 ? 2 * fc : Math.sin(2 * Math.PI * fc * m) / (Math.PI * m);
      const w = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (taps - 1));
      h[i] = sinc * w;
      sum += h[i];
    }
    for (let i = 0; i < taps; i++) h[i] /= sum;
    // Yalnızca ihtiyaç duyulan örnekler için filtre uygula
    const outLen = Math.floor(input.length / ratio);
    const out = new Float32Array(outLen);
    const half = (taps - 1) / 2;
    const filtAt = (idx: number) => {
      let acc = 0;
      for (let k = 0; k < taps; k++) {
        const j = idx + k - half;
        if (j >= 0 && j < input.length) acc += input[j] * h[k];
      }
      return acc;
    };
    for (let i = 0; i < outLen; i++) {
      const pos = i * ratio;
      const i0 = Math.floor(pos);
      const frac = pos - i0;
      out[i] = filtAt(i0) * (1 - frac) + filtAt(i0 + 1) * frac;
    }
    return out;
  }
  // Yukarı örnekleme (nadiren): doğrusal
  const outLen = Math.floor(src.length / ratio);
  const out = new Float32Array(outLen);
  for (let i = 0; i < outLen; i++) {
    const pos = i * ratio;
    const i0 = Math.floor(pos);
    const frac = pos - i0;
    out[i] = src[i0] * (1 - frac) + (src[Math.min(i0 + 1, src.length - 1)] ?? 0) * frac;
  }
  return out;
}

// Beta eşik dağılımı — pYIN'deki önsel
const THRESHOLDS = 100;
const betaCdf: Float64Array = (() => {
  const a = 2, b = 11.33; // ortalama 0.15 — nefesli/telefon mikrofonlu kayıtlara daha toleranslı
  const pdf = new Float64Array(THRESHOLDS);
  let s = 0;
  for (let i = 0; i < THRESHOLDS; i++) {
    const x = (i + 0.5) / THRESHOLDS;
    pdf[i] = Math.pow(x, a - 1) * Math.pow(1 - x, b - 1);
    s += pdf[i];
  }
  const cdf = new Float64Array(THRESHOLDS + 1);
  for (let i = 0; i < THRESHOLDS; i++) cdf[i + 1] = cdf[i] + pdf[i] / s;
  return cdf;
})();
/** P(eşik <= v) */
const thrCdf = (v: number) => {
  const x = Math.max(0, Math.min(1, v)) * THRESHOLDS;
  const i = Math.floor(x);
  if (i >= THRESHOLDS) return 1;
  return betaCdf[i] + (betaCdf[i + 1] - betaCdf[i]) * (x - i);
};

interface Candidate {
  midi: number;
  prob: number;
  /** Çukur derinliği ağırlığı (eşiğin bu çukurun üstünde olma olasılığı) */
  depth: number;
}

export function trackPitch(samples16k: Float32Array): PitchTrack {
  // Kare merkezleri hop*i olsun diye başa/sona FRAME/2 sıfır ekle
  const pad = FRAME / 2;
  const x = new Float64Array(samples16k.length + 2 * pad);
  // DC kaldır
  let mean = 0;
  for (let i = 0; i < samples16k.length; i++) mean += samples16k[i];
  mean /= Math.max(1, samples16k.length);
  for (let i = 0; i < samples16k.length; i++) x[i + pad] = samples16k[i] - mean;

  const nFrames = Math.max(0, Math.floor((samples16k.length) / HOP) + 1);
  const tauMin = Math.floor(ANALYSIS_SR / FMAX);
  const tauMax = Math.min(WIN, Math.ceil(ANALYSIS_SR / FMIN));

  const N = 2048;
  const fft = new FFT(N);
  const aRe = new Float64Array(N), aIm = new Float64Array(N);
  const bRe = new Float64Array(N), bIm = new Float64Array(N);
  const d = new Float64Array(tauMax + 2);
  const cm = new Float64Array(tauMax + 2);
  const sq = new Float64Array(FRAME + 1);

  const candidates: Candidate[][] = new Array(nFrames);
  const voicedProb = new Float32Array(nFrames);
  const rms = new Float64Array(nFrames);

  for (let f = 0; f < nFrames; f++) {
    const off = f * HOP;
    // Enerji kümülatif toplamı
    sq[0] = 0;
    let e = 0;
    for (let j = 0; j < FRAME; j++) {
      const v = x[off + j] ?? 0;
      sq[j + 1] = sq[j] + v * v;
    }
    // RMS: kare merkezindeki 25 ms
    for (let j = pad - 200; j < pad + 200; j++) {
      const v = x[off + j] ?? 0;
      e += v * v;
    }
    rms[f] = Math.sqrt(e / 400);

    if (sq[FRAME] < 1e-10) {
      candidates[f] = [];
      continue;
    }

    // Çapraz ilinti c(tau) = sum_{j<WIN} x[j] x[j+tau] — FFT ile
    aRe.fill(0); aIm.fill(0); bRe.fill(0); bIm.fill(0);
    for (let j = 0; j < WIN; j++) aRe[j] = x[off + j] ?? 0;
    for (let j = 0; j < FRAME; j++) bRe[j] = x[off + j] ?? 0;
    fft.transform(aRe, aIm);
    fft.transform(bRe, bIm);
    for (let k = 0; k < N; k++) {
      // conj(A) * B
      const r = aRe[k] * bRe[k] + aIm[k] * bIm[k];
      const i = aRe[k] * bIm[k] - aIm[k] * bRe[k];
      aRe[k] = r;
      aIm[k] = i;
    }
    fft.transform(aRe, aIm, true);

    const e0 = sq[WIN];
    d[0] = 0;
    for (let tau = 1; tau <= tauMax; tau++) {
      const etau = sq[tau + WIN] - sq[tau];
      d[tau] = Math.max(0, e0 + etau - 2 * aRe[tau]);
    }
    // Kümülatif ortalama normalize fark (CMNDF)
    cm[0] = 1;
    let run = 0;
    for (let tau = 1; tau <= tauMax; tau++) {
      run += d[tau];
      cm[tau] = run > 0 ? (d[tau] * tau) / run : 1;
    }

    // Çukurlar (yerel minimumlar)
    const troughs: number[] = [];
    for (let tau = tauMin; tau < tauMax; tau++) {
      if (cm[tau] < cm[tau - 1] && cm[tau] <= cm[tau + 1]) troughs.push(tau);
    }
    const cands: Candidate[] = [];
    if (troughs.length) {
      // Her eşik için "eşiğin altındaki ilk çukur" seçilir.
      // Çukur k'nın alacağı olasılık = P(val_k < eşik <= önceki çukurların min'i)
      let prevMin = Infinity;
      let globalIdx = 0;
      for (let k = 0; k < troughs.length; k++) {
        if (cm[troughs[k]] < cm[troughs[globalIdx]]) globalIdx = k;
      }
      const probs = new Array<number>(troughs.length).fill(0);
      for (let k = 0; k < troughs.length; k++) {
        const v = cm[troughs[k]];
        const upper = Math.min(prevMin, 1);
        if (v < upper) probs[k] += thrCdf(upper) - thrCdf(v);
        prevMin = Math.min(prevMin, v);
      }
      // Hiçbir çukurun eşiği geçmediği kütle -> global min, düşük ağırlıkla
      probs[globalIdx] += 0.01 * thrCdf(cm[troughs[globalIdx]]);

      for (let k = 0; k < troughs.length; k++) {
        const depth = 1 - thrCdf(cm[troughs[k]]);
        if (probs[k] < 1e-4 && depth < 0.05) continue;
        const tau = troughs[k];
        // Parabolik enterpolasyon
        const y0 = cm[tau - 1], y1 = cm[tau], y2 = cm[tau + 1];
        const den = y0 - 2 * y1 + y2;
        const shift = den !== 0 ? (0.5 * (y0 - y2)) / den : 0;
        const period = tau + Math.max(-0.5, Math.min(0.5, shift));
        const midi = hzToMidi(ANALYSIS_SR / period);
        if (midi < MIDI_LO || midi > MIDI_HI) continue;
        cands.push({ midi, prob: probs[k], depth });
      }
    }
    candidates[f] = cands;
    voicedProb[f] = cands.reduce((s, c) => s + c.prob, 0);
  }

  // RMS -> dB (en yükseğe göre); çok sessiz karelerde sesli olasılığını bastır
  let maxRms = 1e-9;
  for (let f = 0; f < nFrames; f++) maxRms = Math.max(maxRms, rms[f]);
  const rmsDb = new Float32Array(nFrames);
  for (let f = 0; f < nFrames; f++) {
    rmsDb[f] = 20 * Math.log10(Math.max(rms[f], 1e-9) / maxRms);
    if (rmsDb[f] < -40) {
      const k = rmsDb[f] < -50 ? 0 : (rmsDb[f] + 50) / 10;
      for (const c of candidates[f]) c.prob *= k;
      voicedProb[f] *= k;
    }
  }

  reweightByRegister(candidates, rmsDb, voicedProb);

  const midi = viterbi(candidates, nFrames);
  // Hata ayıklama/çizim için (test betikleri okur)
  (globalThis as unknown as { __mirilCands?: Candidate[][] }).__mirilCands = candidates;
  return { hopSeconds: HOP / ANALYSIS_SR, midi, voicedProb, rmsDb };
}

/**
 * Oktav hatalarına karşı: YIN "ilk çukur" kuralı, temel frekansı zayıf (telefon mikrofonu)
 * seslerde bir oktav yukarıyı, çift periyotlu (pürüzlü) seslerde bir oktav aşağıyı seçebiliyor.
 * 1) Kaydın ses bölgesini (register) güçlü adaylardan bul,
 * 2) her karede kütleyi "ilk çukur" + "çukur derinliği" karışımıyla yeniden dağıt ve
 *    bölgeden uzak adayları cezalandır, 3) yüksek enerjili karelerde sesliliği destekle.
 */
function reweightByRegister(candidates: Candidate[][], rmsDb: Float32Array, voicedProb: Float32Array) {
  const best: number[] = [];
  for (let f = 0; f < candidates.length; f++) {
    if (voicedProb[f] < 0.5 || rmsDb[f] < -30) continue;
    let b: Candidate | null = null;
    for (const c of candidates[f]) if (!b || c.prob > b.prob) b = c;
    if (b) best.push(b.midi);
  }
  if (best.length < 10) return;
  best.sort((x, y) => x - y);
  const center = best[best.length >> 1];
  const SIGMA = 7;
  for (let f = 0; f < candidates.length; f++) {
    const cs = candidates[f];
    if (!cs.length) continue;
    let mass = voicedProb[f];
    // Enerjisi yüksek karede (mırıldanma uygulamasında) ses neredeyse kesin sesli
    if (rmsDb[f] > -25) mass = Math.max(mass, Math.min(0.85, 0.5 + cs.reduce((m, c) => Math.max(m, c.depth), 0) * 0.5));
    const dsum = cs.reduce((s, c) => s + c.depth, 0) || 1;
    const psum = cs.reduce((s, c) => s + c.prob, 0) || 1;
    let tot = 0;
    for (const c of cs) {
      const mix = 0.5 * (c.prob / psum) + 0.5 * (c.depth / dsum);
      const prior = Math.exp(-0.5 * ((c.midi - center) / SIGMA) ** 2);
      c.prob = mix * prior;
      tot += c.prob;
    }
    for (const c of cs) c.prob = tot > 0 ? (c.prob / tot) * mass : 0;
    voicedProb[f] = tot > 0 ? mass : 0;
  }
}

function viterbi(candidates: Candidate[][], nFrames: number): Float32Array {
  const S = N_BINS + 1; // son durum = sessiz
  const UNV = N_BINS;
  const LOG_FLOOR = Math.log(1e-7);

  // Geçiş ağırlıkları (üçgen), normalize
  const tw: number[] = [];
  let tws = 0;
  for (let dlt = -MAX_JUMP_BINS; dlt <= MAX_JUMP_BINS; dlt++) {
    const w = MAX_JUMP_BINS + 1 - Math.abs(dlt);
    tw.push(w);
    tws += w;
  }
  const logTw = tw.map((w) => Math.log((w / tws) * (1 - P_SWITCH)));
  // Tek "sessiz" durum, sesli bir kutuda sabit kalmakla aynı geçiş maliyetini öder;
  // aksi halde yol sessize kayar (gerçek kayıtta sesli olasılık ~0.5–0.9 iken notalar kayboluyordu).
  const center = MAX_JUMP_BINS + 1;
  const logStayU = Math.log((center / tws) * (1 - P_SWITCH));
  const logSwitchToV = Math.log((center / tws) * P_SWITCH);
  const logSwitchToU = Math.log((center / tws) * P_SWITCH);

  let prev = new Float64Array(S);
  let cur = new Float64Array(S);
  const back = new Int16Array(nFrames * S);
  const obs = new Float64Array(S);

  const fillObs = (f: number) => {
    obs.fill(0);
    let sum = 0;
    for (const c of candidates[f] ?? []) {
      const b = Math.round((c.midi - MIDI_LO) / BIN_RES);
      if (b >= 0 && b < N_BINS) {
        obs[b] += c.prob;
        sum += c.prob;
      }
    }
    sum = Math.min(1, sum);
    for (let b = 0; b < N_BINS; b++) obs[b] = obs[b] > 0 ? Math.log(obs[b]) : LOG_FLOOR;
    obs[UNV] = Math.log(Math.max(1 - sum, 1e-4));
  };

  if (nFrames === 0) return new Float32Array(0);
  fillObs(0);
  for (let s = 0; s < S; s++) prev[s] = obs[s] + (s === UNV ? Math.log(0.5) : Math.log(0.5 / N_BINS));

  for (let f = 1; f < nFrames; f++) {
    fillObs(f);
    // En iyi sesli önceki durum (sessiz->sesli geçişi için gerekmez; sessiz tek)
    for (let s = 0; s < N_BINS; s++) {
      let best = prev[UNV] + logSwitchToV;
      let arg = UNV;
      const lo = Math.max(0, s - MAX_JUMP_BINS);
      const hi = Math.min(N_BINS - 1, s + MAX_JUMP_BINS);
      for (let p = lo; p <= hi; p++) {
        const v = prev[p] + logTw[p - s + MAX_JUMP_BINS];
        if (v > best) {
          best = v;
          arg = p;
        }
      }
      cur[s] = best + obs[s];
      back[f * S + s] = arg;
    }
    {
      let best = prev[UNV] + logStayU;
      let arg = UNV;
      for (let p = 0; p < N_BINS; p++) {
        const v = prev[p] + logSwitchToU;
        if (v > best) {
          best = v;
          arg = p;
        }
      }
      cur[UNV] = best + obs[UNV];
      back[f * S + UNV] = arg;
    }
    const t = prev;
    prev = cur;
    cur = t;
  }

  let state = 0;
  for (let s = 1; s < S; s++) if (prev[s] > prev[state]) state = s;
  const path = new Int16Array(nFrames);
  for (let f = nFrames - 1; f >= 0; f--) {
    path[f] = state;
    if (f > 0) state = back[f * S + state];
  }

  // Seçilen kutuya en yakın adayın tam perdesini kullan (20 cent'ten ince çözünürlük)
  const out = new Float32Array(nFrames);
  for (let f = 0; f < nFrames; f++) {
    const s = path[f];
    if (s === UNV) {
      out[f] = NaN;
      continue;
    }
    const center = MIDI_LO + s * BIN_RES;
    let bestC: Candidate | null = null;
    for (const c of candidates[f] ?? []) {
      if (Math.abs(c.midi - center) <= BIN_RES && (!bestC || c.prob > bestC.prob)) bestC = c;
    }
    out[f] = bestC ? bestC.midi : center;
  }
  return out;
}
