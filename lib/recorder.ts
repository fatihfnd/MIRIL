// Mikrofon kaydı: ham PCM (AudioWorklet; yoksa ScriptProcessor) + isteğe bağlı metronom.
// MediaRecorder/webm kullanılmaz: sıkıştırma yok, iOS uyumlu, metronomla örnek hassasiyetinde hizalı.

export interface Recording {
  samples: Float32Array;
  sampleRate: number;
  /** Metronom kullanıldıysa: 1. ölçü başının kayıttaki zamanı (sn) */
  downbeat?: number;
  bpm?: number;
}

const WORKLET_SRC = `
class MirilCapture extends AudioWorkletProcessor {
  constructor() { super(); this.buf = new Float32Array(2048); this.n = 0; this.sent = false; }
  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (ch) {
      if (!this.sent) { this.port.postMessage({ start: currentTime }); this.sent = true; }
      for (let i = 0; i < ch.length; i++) {
        this.buf[this.n++] = ch[i];
        if (this.n === this.buf.length) { this.port.postMessage(this.buf.slice(0)); this.n = 0; }
      }
    }
    return true;
  }
}
registerProcessor('miril-capture', MirilCapture);
`;

export interface RecorderCallbacks {
  /** 0..1 anlık seviye */
  onLevel?: (level: number) => void;
  /** Geri sayım: 4,3,2,1 sonra 0 (kayıt başladı) */
  onCountIn?: (beatsLeft: number) => void;
}

export class Recorder {
  private ctx: AudioContext | null = null;
  private stream: MediaStream | null = null;
  private chunks: Float32Array[] = [];
  private captureStart = 0;
  private nodes: AudioNode[] = [];
  private clickTimer: ReturnType<typeof setInterval> | null = null;
  private countTimer: ReturnType<typeof setTimeout>[] = [];
  private downbeatCtx: number | undefined;
  private bpm: number | undefined;
  private cb: RecorderCallbacks = {};

  async start(opts: { metronomeBpm?: number; countInBeats?: number } & RecorderCallbacks = {}) {
    this.cb = opts;
    this.chunks = [];
    const AC: typeof AudioContext =
      window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    this.ctx = new AC({ latencyHint: 'interactive' });
    await this.ctx.resume();
    this.stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
        channelCount: 1,
      },
    });
    const ctx = this.ctx;
    const src = ctx.createMediaStreamSource(this.stream);
    const sink = ctx.createGain();
    sink.gain.value = 0;
    sink.connect(ctx.destination);

    const handle = (data: Float32Array) => {
      this.chunks.push(data);
      if (this.cb.onLevel) {
        let s = 0;
        for (let i = 0; i < data.length; i += 4) s += data[i] * data[i];
        this.cb.onLevel(Math.min(1, Math.sqrt(s / (data.length / 4)) * 4));
      }
    };

    if (ctx.audioWorklet) {
      const url = URL.createObjectURL(new Blob([WORKLET_SRC], { type: 'application/javascript' }));
      await ctx.audioWorklet.addModule(url);
      URL.revokeObjectURL(url);
      const node = new AudioWorkletNode(ctx, 'miril-capture', { numberOfInputs: 1, numberOfOutputs: 1 });
      node.port.onmessage = (e) => {
        if (e.data && typeof e.data === 'object' && 'start' in e.data) this.captureStart = e.data.start;
        else handle(e.data as Float32Array);
      };
      src.connect(node).connect(sink);
      this.nodes = [src, node, sink];
    } else {
      const sp = ctx.createScriptProcessor(4096, 1, 1);
      let first = true;
      sp.onaudioprocess = (e) => {
        if (first) {
          this.captureStart = e.playbackTime - e.inputBuffer.duration;
          first = false;
        }
        handle(new Float32Array(e.inputBuffer.getChannelData(0)));
      };
      src.connect(sp).connect(sink);
      this.nodes = [src, sp, sink];
    }

    this.downbeatCtx = undefined;
    this.bpm = opts.metronomeBpm;
    if (opts.metronomeBpm) {
      const beat = 60 / opts.metronomeBpm;
      const countIn = opts.countInBeats ?? 4;
      const t0 = ctx.currentTime + 0.25;
      this.downbeatCtx = t0 + countIn * beat;
      let next = 0;
      const schedule = () => {
        while (t0 + next * beat < ctx.currentTime + 0.3) {
          this.click(t0 + next * beat, next % 4 === 0);
          next++;
        }
      };
      schedule();
      this.clickTimer = setInterval(schedule, 100);
      for (let i = 0; i <= countIn; i++) {
        const delay = (t0 + i * beat - ctx.currentTime) * 1000;
        this.countTimer.push(setTimeout(() => this.cb.onCountIn?.(countIn - i), Math.max(0, delay)));
      }
    } else {
      this.cb.onCountIn?.(0);
    }
  }

  /** Perdesi olmayan kısa tık (süzülmüş gürültü) — ses takibini yanıltmaz */
  private click(time: number, accent: boolean) {
    const ctx = this.ctx!;
    const len = Math.floor(ctx.sampleRate * 0.015);
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 3);
    const s = ctx.createBufferSource();
    s.buffer = buf;
    const hp = ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.value = accent ? 3000 : 2200;
    const g = ctx.createGain();
    g.gain.value = accent ? 0.9 : 0.5;
    s.connect(hp).connect(g).connect(ctx.destination);
    s.start(time);
  }

  private teardown() {
    if (this.clickTimer) clearInterval(this.clickTimer);
    this.countTimer.forEach(clearTimeout);
    this.countTimer = [];
    this.clickTimer = null;
    this.nodes.forEach((n) => n.disconnect());
    this.stream?.getTracks().forEach((t) => t.stop());
    const ctx = this.ctx;
    this.ctx = null;
    ctx?.close().catch(() => {});
  }

  async stop(): Promise<Recording> {
    const ctx = this.ctx!;
    const sampleRate = ctx.sampleRate;
    // Giriş/çıkış gecikmesi tahmini (analizde ±80 ms içinde ayrıca ince ayarlanır)
    const outLat = (ctx as AudioContext & { outputLatency?: number }).outputLatency || ctx.baseLatency || 0;
    const settings = this.stream?.getAudioTracks()[0]?.getSettings() as MediaTrackSettings & { latency?: number };
    const inLat = settings?.latency || 0.01;
    await new Promise((r) => setTimeout(r, 120)); // son blokları topla
    this.teardown();
    const total = this.chunks.reduce((s, c) => s + c.length, 0);
    const samples = new Float32Array(total);
    let o = 0;
    for (const c of this.chunks) {
      samples.set(c, o);
      o += c.length;
    }
    this.chunks = [];
    const downbeat =
      this.downbeatCtx !== undefined ? this.downbeatCtx - this.captureStart + outLat + inLat : undefined;
    return { samples, sampleRate, downbeat, bpm: this.bpm };
  }

  cancel() {
    this.teardown();
    this.chunks = [];
  }
}

/** Ses dosyasını çöz ve mono'ya indir */
export async function decodeFile(file: File): Promise<Recording> {
  const AC: typeof AudioContext =
    window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  const ctx = new AC();
  const buf = await ctx.decodeAudioData(await file.arrayBuffer());
  ctx.close().catch(() => {});
  const n = buf.length;
  const out = new Float32Array(n);
  for (let ch = 0; ch < buf.numberOfChannels; ch++) {
    const d = buf.getChannelData(ch);
    for (let i = 0; i < n; i++) out[i] += d[i] / buf.numberOfChannels;
  }
  return { samples: out, sampleRate: buf.sampleRate };
}
