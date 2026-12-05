import { analyze, type Analysis } from './engine';

type Opts = { metronomeBpm?: number; metronomeDownbeat?: number };

/** Web Worker'da analiz; desteklenmezse ana iş parçacığında. */
export function analyzeAsync(samples: Float32Array, sampleRate: number, opts: Opts): Promise<Analysis> {
  return new Promise((resolve, reject) => {
    let worker: Worker | null = null;
    try {
      worker = new Worker(new URL('./engine/worker.ts', import.meta.url));
    } catch {
      worker = null;
    }
    const inline = () => {
      setTimeout(() => {
        try {
          resolve(analyze(samples, sampleRate, opts));
        } catch (e) {
          reject(e);
        }
      }, 30);
    };
    if (!worker) return inline();
    worker.onmessage = (e) => {
      worker?.terminate();
      if (e.data?.ok) resolve(e.data.analysis as Analysis);
      else inline();
    };
    worker.onerror = () => {
      worker?.terminate();
      inline();
    };
    // Kopya gönder (orijinal kayıt dinleme/indirme için arayüzde kalıyor)
    worker.postMessage({ samples: samples.slice(), sampleRate, opts });
  });
}
