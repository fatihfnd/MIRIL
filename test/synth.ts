// Mırıldanma benzeri sentetik kayıt üretici (test için).
// Gerçekçi kusurlar: akort sapması + kayma, vibrato, kayarak geçiş (glide),
// ses başı "kaşıklama", zamanlama sapması, tekrarlanan notada enerji çukuru, gürültü.

export interface TruthNote {
  midi: number;
  start: number;
  end: number;
}

export interface SynthCase {
  name: string;
  sr: number;
  samples: Float32Array;
  truth: TruthNote[];
  keyRoot: number;
  keyMode: 'major' | 'minor';
  bpm: number;
  detuneCents: number;
}

export function rng(seed: number) {
  // mulberry32
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const MAJOR = [0, 2, 4, 5, 7, 9, 11];
const MINOR = [0, 2, 3, 5, 7, 8, 10];

export function makeCase(seed: number, opts: { sr?: number; hard?: boolean } = {}): SynthCase {
  const r = rng(seed);
  const gauss = () => {
    const u = Math.max(1e-9, r()), v = r();
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
  };
  const sr = opts.sr ?? 22050;
  const hard = opts.hard ?? false;
  const keyRoot = Math.floor(r() * 12);
  const keyMode = r() < 0.55 ? 'major' : 'minor';
  const steps = keyMode === 'major' ? MAJOR : MINOR;
  const bpm = Math.round(70 + r() * 70);
  const beat = 60 / bpm;
  const male = r() < 0.5;
  const tonic = (male ? 48 : 60) + keyRoot - (keyRoot > 6 ? 12 : 0);

  // Melodi: ölçek dereceleri üzerinde rastgele yürüyüş, durakta başla/bit
  const nBars = 4 + Math.floor(r() * 3);
  const durChoices = [0.5, 0.5, 1, 1, 1, 1, 1.5, 2];
  const notes: { deg: number; chrom: number; beats: number; startBeat: number }[] = [];
  let beatPos = 0;
  let deg = 0;
  while (beatPos < nBars * 4 - 0.01) {
    let d = durChoices[Math.floor(r() * durChoices.length)];
    if (beatPos + d > nBars * 4) d = nBars * 4 - beatPos;
    const step = [-2, -1, -1, 0, 1, 1, 2, 3, -3][Math.floor(r() * 9)];
    if (notes.length) deg = Math.max(-3, Math.min(9, deg + step));
    const chrom = r() < 0.05 ? 1 : 0;
    notes.push({ deg, chrom, beats: d, startBeat: beatPos });
    beatPos += d;
  }
  notes[notes.length - 1].deg = 0;
  notes[notes.length - 1].chrom = 0;
  const degToMidi = (dg: number) => {
    const oct = Math.floor(dg / 7);
    const idx = ((dg % 7) + 7) % 7;
    return tonic + 12 * oct + steps[idx];
  };

  const detune = (r() * 2 - 1) * (hard ? 45 : 35); // cent
  const driftTotal = (r() * 2 - 1) * (hard ? 35 : 20);
  const vibDepth = r() * (hard ? 40 : 25);
  const vibRate = 4.8 + r() * 1.5;
  const lead = 0.4 + r() * 0.3;

  const truth: TruthNote[] = [];
  const total = lead + nBars * 4 * beat + 0.6;
  const N = Math.ceil(total * sr);
  const f0 = new Float64Array(N); // cent cinsinden hedef perde*100
  const amp = new Float64Array(N);

  let prevMidi = -1;
  let prevEnd = -1;
  for (let i = 0; i < notes.length; i++) {
    const n = notes[i];
    const midi = degToMidi(n.deg) + n.chrom;
    const jitter = gauss() * (hard ? 0.03 : 0.02);
    const start = Math.max(0, lead + n.startBeat * beat + jitter);
    const nominalEnd = lead + (n.startBeat + n.beats) * beat;
    const legato = r() < 0.55;
    const end = legato && i < notes.length - 1 ? nominalEnd + gauss() * 0.01 : nominalEnd - (0.05 + r() * 0.12) * Math.min(1, n.beats * beat * 2);
    const sameAsPrev = midi === prevMidi && Math.abs(start - prevEnd) < 0.03;
    truth.push({ midi, start, end });
    const a = Math.floor(start * sr), b = Math.min(N, Math.floor(end * sr));
    const attack = 0.025 + r() * 0.02;
    const glideFrom = prevMidi > 0 && start - prevEnd < 0.03 ? prevMidi : midi - 0.4; // kaşıklama
    const glideTau = 0.02 + r() * 0.02;
    for (let k = a; k < b; k++) {
      const t = (k - a) / sr;
      const rem = (b - k) / sr;
      const g = Math.exp(-t / glideTau);
      let cents = 100 * (midi + (glideFrom - midi) * g);
      const vibOn = Math.min(1, Math.max(0, (t - 0.18) / 0.2));
      cents += vibDepth * vibOn * Math.sin(2 * Math.PI * vibRate * t);
      f0[k] = cents;
      let env = Math.min(1, t / attack) * Math.min(1, rem / 0.04) * (1 - 0.15 * Math.min(1, t / 1.5));
      if (sameAsPrev && t < 0.06) env *= 0.25 + 0.75 * (t / 0.06); // yeniden atak
      amp[k] = env * (0.6 + 0.4 * r() * 0 + 0.4);
    }
    prevMidi = midi;
    prevEnd = end;
  }
  // Ayrık notalar arası (legato olmayan) aynı perde tekrarında enerji çukuru zaten var

  const harm = [1, 0.35, 0.22, 0.12, 0.07, 0.05, 0.03];
  // Zor kayıtlarda gerçek telefon kusurları: zayıf temel frekans (mikrofon alçak kesimi)
  // ve çift periyot (pürüzlü/fry ses) — oktav hatalarını tetikler.
  const weakFund = hard && r() < 0.5;
  if (weakFund) { harm[0] = 0.2; harm[1] = 0.6; }
  const subAmp = hard && r() < 0.4 ? 0.12 + r() * 0.1 : 0;
  const tilt = 0.7 + r() * 0.6;
  const out = new Float32Array(N);
  let phase = 0;
  let jitterWalk = 0;
  const level = 0.3 + r() * 0.4;
  let lastF0 = 0;
  for (let k = 0; k < N; k++) {
    const tt = k / N;
    let cents = f0[k];
    if (amp[k] > 0) {
      jitterWalk = 0.995 * jitterWalk + gauss() * 0.6;
      cents += detune + driftTotal * tt + jitterWalk;
      const hz = 440 * Math.pow(2, (cents / 100 - 69) / 12);
      lastF0 = hz;
      phase += (2 * Math.PI * hz) / sr;
      let s = 0;
      for (let h = 0; h < harm.length; h++) {
        if (hz * (h + 1) > sr / 2 - 500) break;
        s += Math.pow(harm[h], tilt) * Math.sin((h + 1) * phase);
      }
      if (subAmp) s += subAmp * Math.sin(0.5 * phase + 0.3);
      out[k] = level * amp[k] * s;
    } else if (lastF0) {
      phase += (2 * Math.PI * lastF0) / sr;
    }
  }
  // Gürültü: beyaz + uğultu (50 Hz)
  const snrDb = hard ? 22 : 30;
  const nAmp = level * Math.pow(10, -snrDb / 20);
  for (let k = 0; k < N; k++) {
    out[k] += nAmp * (gauss() * 0.7 + 0.3 * Math.sin((2 * Math.PI * 50 * k) / sr));
  }
  return {
    name: `seed${seed}${hard ? '-zor' : ''}`,
    sr,
    samples: out,
    truth,
    keyRoot,
    keyMode,
    bpm,
    detuneCents: Math.round(detune),
  };
}
