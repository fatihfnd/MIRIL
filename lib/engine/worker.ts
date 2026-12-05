// Analizi arayüzü dondurmadan arka planda çalıştırır
import { analyze } from './index';

self.onmessage = (e: MessageEvent) => {
  const { samples, sampleRate, opts } = e.data as {
    samples: Float32Array;
    sampleRate: number;
    opts: { metronomeBpm?: number; metronomeDownbeat?: number };
  };
  try {
    const a = analyze(samples, sampleRate, opts);
    (self as unknown as Worker).postMessage({ ok: true, analysis: a });
  } catch (err) {
    (self as unknown as Worker).postMessage({ ok: false, error: String(err) });
  }
};
