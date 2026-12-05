'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import * as Tone from 'tone';
import {
  defaultSettings, render, keyLabel, parseKey, keyChromas, keyName, ROOTS, ROOTS_TR, MODE_TR,
  type Analysis, type CleanNote, type RenderSettings, type Mode, type SnapMode,
} from '@/lib/engine';
import { analyzeAsync } from '@/lib/analyzeAsync';
import { Recorder, decodeFile, type Recording } from '@/lib/recorder';
import { exportToMidi, exportToWav, rawToWav } from '@/lib/exporters';
import { PIANO_BASE_URL, PIANO_URLS } from '@/lib/pianoConfig';
import { PianoRoll } from '@/components/PianoRoll';

type Stage = 'idle' | 'recording' | 'processing' | 'ready' | 'error';
type Sheet = 'key' | 'tempo' | 'more' | null;
const MAX_SECONDS = 60;

async function shareOrDownload(blob: Blob, filename: string, title: string) {
  const file = new File([blob], filename, { type: blob.type });
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    try {
      await navigator.share({ files: [file], title });
      return;
    } catch (err) {
      if ((err as Error).name === 'AbortError') return;
    }
  }
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function Segmented<T extends string | number>({
  value, options, onChange,
}: { value: T; options: { v: T; label: string }[]; onChange: (v: T) => void }) {
  return (
    <div className="flex rounded-xl bg-slate-800 p-1 gap-1">
      {options.map((o) => (
        <button
          key={String(o.v)}
          onClick={() => onChange(o.v)}
          className={`flex-1 py-2 rounded-lg text-xs font-medium transition ${
            value === o.v ? 'bg-sky-600 text-white' : 'text-slate-300 hover:bg-slate-700'
          }`}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

export default function Miril() {
  const [stage, setStage] = useState<Stage>('idle');
  const [error, setError] = useState('');
  const [recording, setRecording] = useState<Recording | null>(null);
  const [analysis, setAnalysis] = useState<Analysis | null>(null);
  const [settings, setSettings] = useState<RenderSettings | null>(null);
  const [edited, setEdited] = useState<CleanNote[] | null>(null);
  const [history, setHistory] = useState<{ settings: RenderSettings; edited: CleanNote[] | null }[]>([]);

  const [metronome, setMetronome] = useState(false);
  const [metroBpm, setMetroBpm] = useState(100);
  const [countIn, setCountIn] = useState(0);
  const [level, setLevel] = useState(0);
  const [seconds, setSeconds] = useState(0);

  const [isPlaying, setIsPlaying] = useState(false);
  const [withOriginal, setWithOriginal] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [sheet, setSheet] = useState<Sheet>(null);
  const [isExportingWav, setIsExportingWav] = useState(false);

  const recorderRef = useRef<Recorder | null>(null);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const samplerRef = useRef<Tone.Sampler | null>(null);
  const playerRef = useRef<Tone.Player | null>(null);
  const rafRef = useRef<number | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);

  const rendered = useMemo(
    () => (analysis && settings ? render(analysis, settings) : null),
    [analysis, settings]
  );
  const notes = edited ?? rendered?.notes ?? [];
  const totalDuration = notes.reduce((m, n) => Math.max(m, n.time + n.duration), 0);
  const chromas = useMemo(() => (settings ? keyChromas(parseKey(settings.key)) : new Set<number>()), [settings]);

  const contour = useMemo(() => {
    if (!analysis || !rendered || !settings) return undefined;
    const { midi, hopSeconds } = analysis.track;
    const t = new Float32Array(midi.length);
    const p = new Float32Array(midi.length);
    const shift = -rendered.tuningCents / 100 + 12 * settings.octave;
    for (let i = 0; i < midi.length; i++) {
      t[i] = i * hopSeconds - rendered.origin;
      p[i] = midi[i] + shift;
    }
    return { t, p };
  }, [analysis, rendered, settings]);

  useEffect(
    () => () => {
      stopPreview();
      samplerRef.current?.dispose();
      playerRef.current?.dispose();
      if (timerRef.current) clearInterval(timerRef.current);
      recorderRef.current?.cancel();
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    []
  );

  // --- Ayarlar + geri alma ---
  const pushHistory = () => {
    if (settings) setHistory((h) => [...h.slice(-30), { settings, edited }]);
  };
  const update = (patch: Partial<RenderSettings>) => {
    if (!settings) return;
    pushHistory();
    setSettings({ ...settings, ...patch });
    setEdited(null);
  };
  const undo = () => {
    const last = history[history.length - 1];
    if (!last) return;
    setSettings(last.settings);
    setEdited(last.edited);
    setHistory((h) => h.slice(0, -1));
  };

  // --- Çalma ---
  const getSampler = async () => {
    await Tone.start();
    if (!samplerRef.current) {
      const reverb = new Tone.Reverb({ decay: 1.5, wet: 0.15 }).toDestination();
      samplerRef.current = new Tone.Sampler({ urls: PIANO_URLS, baseUrl: PIANO_BASE_URL, release: 1 }).connect(reverb);
      await Tone.loaded();
    }
    return samplerRef.current;
  };

  function stopPreview() {
    const tr = Tone.getTransport();
    tr.stop();
    tr.cancel();
    playerRef.current?.stop();
    if (rafRef.current) cancelAnimationFrame(rafRef.current);
    setIsPlaying(false);
    setCurrentTime(0);
  }

  const togglePreview = async () => {
    if (isPlaying) return stopPreview();
    if (!notes.length) return;
    const piano = await getSampler();
    const tr = Tone.getTransport();
    tr.cancel();
    tr.seconds = 0;
    notes.forEach((n) =>
      tr.schedule((time) => {
        piano.triggerAttackRelease(Tone.Frequency(n.midi, 'midi').toNote(), n.duration, time, n.velocity * 0.9);
      }, n.time)
    );
    if (withOriginal && recording && rendered) {
      playerRef.current?.dispose();
      const ctx = Tone.getContext();
      const buf = ctx.createBuffer(1, recording.samples.length, recording.sampleRate);
      buf.getChannelData(0).set(recording.samples);
      const player = new Tone.Player(buf).toDestination();
      player.volume.value = -4;
      playerRef.current = player;
      const origin = rendered.origin;
      tr.schedule((time) => player.start(time, Math.max(0, origin)), Math.max(0, -origin));
    }
    tr.schedule(() => stopPreview(), totalDuration + 0.6);
    tr.start();
    setIsPlaying(true);
    const tick = () => {
      setCurrentTime(tr.seconds);
      rafRef.current = requestAnimationFrame(tick);
    };
    rafRef.current = requestAnimationFrame(tick);
  };

  const previewNote = async (midi: number) => {
    const piano = await getSampler();
    piano.triggerAttackRelease(Tone.Frequency(midi, 'midi').toNote(), '8n');
  };

  // --- Kayıt ---
  const runAnalysis = async (rec: Recording) => {
    setStage('processing');
    setRecording(rec);
    try {
      const a = await analyzeAsync(rec.samples, rec.sampleRate, {
        metronomeBpm: rec.bpm,
        metronomeDownbeat: rec.downbeat,
      });
      if (!a.rawNotes.length) {
        setError('Kayıtta melodi bulunamadı. Mikrofona biraz daha yakın ve net bir "mmm" ya da "na na" ile tekrar dene.');
        setStage('error');
        return;
      }
      setAnalysis(a);
      setSettings(defaultSettings(a));
      setEdited(null);
      setHistory([]);
      setStage('ready');
    } catch (e) {
      setError('Analiz sırasında hata: ' + String(e));
      setStage('error');
    }
  };

  const startRecording = async () => {
    stopPreview();
    setError('');
    const rec = new Recorder();
    recorderRef.current = rec;
    try {
      setStage('recording');
      setSeconds(0);
      setCountIn(metronome ? 4 : 0);
      await rec.start({
        metronomeBpm: metronome ? metroBpm : undefined,
        countInBeats: 4,
        onLevel: setLevel,
        onCountIn: (n) => {
          setCountIn(n);
          if (n === 0) {
            const t0 = Date.now();
            timerRef.current = setInterval(() => {
              const s = Math.floor((Date.now() - t0) / 1000);
              setSeconds(s);
              if (s >= MAX_SECONDS) stopRecording();
            }, 250);
          }
        },
      });
    } catch (e) {
      setError('Mikrofona erişilemedi. Tarayıcı izinlerini kontrol et. (' + String(e) + ')');
      setStage('error');
    }
  };

  async function stopRecording() {
    if (timerRef.current) clearInterval(timerRef.current);
    timerRef.current = null;
    const rec = recorderRef.current;
    recorderRef.current = null;
    if (!rec) return;
    const result = await rec.stop();
    await runAnalysis(result);
  }

  const cancelRecording = () => {
    if (timerRef.current) clearInterval(timerRef.current);
    recorderRef.current?.cancel();
    recorderRef.current = null;
    setStage(analysis ? 'ready' : 'idle');
  };

  const onFile = async (f: File | undefined) => {
    if (!f) return;
    try {
      const rec = await decodeFile(f);
      await runAnalysis(rec);
    } catch (e) {
      setError('Dosya okunamadı: ' + String(e));
      setStage('error');
    }
  };

  const keyText = settings ? keyLabel(parseKey(settings.key)) : '';

  return (
    <div className="h-[100dvh] max-w-md mx-auto bg-slate-950 text-slate-100 flex flex-col overflow-hidden select-none">
      <header className="px-5 pt-5 pb-3 flex items-center justify-between border-b border-slate-900">
        <span className="font-bold tracking-tight text-lg">MIRIL</span>
        {stage === 'ready' && settings && (
          <div className="flex items-center gap-2">
            <button onClick={() => setSheet('key')} className="px-3 py-1.5 rounded-full bg-slate-800 hover:bg-slate-700 text-xs font-medium text-sky-400">
              {keyText}
            </button>
            <button onClick={() => setSheet('tempo')} className="px-3 py-1.5 rounded-full bg-slate-800 hover:bg-slate-700 text-xs font-medium text-slate-300">
              {Math.round(settings.bpm)} BPM
            </button>
            <button onClick={() => setSheet('more')} aria-label="Diğer ayarlar" className="w-8 h-8 rounded-full bg-slate-800 hover:bg-slate-700 text-slate-300 text-sm">
              ⋯
            </button>
          </div>
        )}
      </header>

      <main className="flex-1 flex flex-col justify-center px-5 min-h-0">
        {(stage === 'idle' || stage === 'error') && (
          <div className="text-center space-y-5">
            <div className="space-y-2">
              <p className="text-xl font-semibold text-white">Aklındaki melodiyi mırıldan</p>
              <p className="text-sm text-slate-400">
                Notaları çıkarıp akordunu ve ritmini düzeltiriz; GarageBand ve Suno için dosya hazırlarız.
              </p>
            </div>
            {error && <p className="text-sm text-rose-400 bg-rose-950/40 rounded-xl p-3">{error}</p>}
            <div className="bg-slate-900 rounded-2xl p-4 space-y-3 text-left">
              <label className="flex items-center justify-between text-sm">
                <span>Metronomla kaydet</span>
                <input type="checkbox" checked={metronome} onChange={(e) => setMetronome(e.target.checked)} className="accent-sky-500 w-5 h-5" />
              </label>
              {metronome && (
                <>
                  <div className="flex items-center gap-3">
                    <button onClick={() => setMetroBpm((b) => Math.max(50, b - 5))} className="w-9 h-9 rounded-lg bg-slate-800">−</button>
                    <input type="range" min={50} max={180} value={metroBpm} onChange={(e) => setMetroBpm(+e.target.value)} className="flex-1 accent-sky-500" />
                    <button onClick={() => setMetroBpm((b) => Math.min(180, b + 5))} className="w-9 h-9 rounded-lg bg-slate-800">+</button>
                    <span className="w-16 text-right font-mono text-sm">{metroBpm} BPM</span>
                  </div>
                  <p className="text-xs text-slate-500">4 vuruş geri sayımdan sonra başla. Kulaklık takarsan tık sesi kayda karışmaz.</p>
                </>
              )}
              {!metronome && <p className="text-xs text-slate-500">Metronomsuz kayıtta tempo otomatik bulunur.</p>}
            </div>
          </div>
        )}

        {stage === 'recording' && (
          <div className="text-center space-y-6">
            {countIn > 0 ? (
              <p className="text-7xl font-bold text-sky-400 tabular-nums">{countIn}</p>
            ) : (
              <>
                <div className="flex items-end justify-center gap-1.5 h-16">
                  {[...Array(9)].map((_, i) => (
                    <span
                      key={i}
                      className="w-1.5 bg-rose-500 rounded-full transition-all duration-75"
                      style={{ height: `${8 + Math.min(1, level * (0.6 + ((i * 37) % 10) / 12)) * 56}px` }}
                    />
                  ))}
                </div>
                <p className="font-mono text-2xl text-rose-400">
                  {String(Math.floor(seconds / 60)).padStart(2, '0')}:{String(seconds % 60).padStart(2, '0')}
                  <span className="text-slate-600 text-base"> / 01:00</span>
                </p>
              </>
            )}
          </div>
        )}

        {stage === 'processing' && (
          <div className="text-center space-y-4">
            <div className="w-10 h-10 border-4 border-sky-500 border-t-transparent rounded-full animate-spin mx-auto" />
            <p className="text-sm text-slate-300">Notalar çıkarılıyor, akort ve ritim düzeltiliyor…</p>
          </div>
        )}

        {stage === 'ready' && settings && rendered && (
          <div className="space-y-3">
            <div className="flex items-center justify-between text-xs">
              <span className="text-slate-400">
                {notes.length} nota · akort {rendered.tuningCents > 0 ? '+' : ''}
                {rendered.tuningCents} cent düzeltildi
              </span>
              <button onClick={undo} disabled={!history.length} className="text-slate-400 hover:text-white disabled:opacity-30 font-medium">
                Geri al ({history.length})
              </button>
            </div>
            <PianoRoll
              notes={notes}
              currentTime={currentTime}
              bpm={settings.bpm}
              meter={settings.meter}
              scaleChromas={chromas}
              scaleLock={settings.snap !== 'off'}
              contour={contour}
              onEditStart={pushHistory}
              onNotesChange={setEdited}
              onPreviewNote={previewNote}
            />
            <div className="space-y-1">
              <div className="flex justify-between text-xs text-slate-400">
                <span>Ritim düzeltme</span>
                <span>{Math.round(settings.quantize * 100)}%</span>
              </div>
              <input
                type="range" min={0} max={100} value={Math.round(settings.quantize * 100)}
                onChange={(e) => update({ quantize: +e.target.value / 100 })}
                className="w-full accent-sky-500"
              />
            </div>
            <label className="flex items-center gap-2 text-xs text-slate-400">
              <input type="checkbox" checked={withOriginal} onChange={(e) => setWithOriginal(e.target.checked)} className="accent-amber-400" />
              Dinlerken kendi kaydımı da çal (karşılaştırma)
            </label>
          </div>
        )}
      </main>

      <footer className="px-5 pb-8 pt-4 bg-slate-950 border-t border-slate-900">
        {(stage === 'idle' || stage === 'error') && (
          <div className="flex flex-col items-center gap-3">
            <button onClick={startRecording} aria-label="Kayda başla" className="w-20 h-20 rounded-full bg-rose-600 hover:bg-rose-500 active:scale-95 transition flex items-center justify-center shadow-lg shadow-rose-900/40">
              <span className="w-7 h-7 rounded-full bg-white" />
            </button>
            <button onClick={() => fileRef.current?.click()} className="text-xs text-slate-400 hover:text-white underline">
              veya ses dosyası yükle
            </button>
            <input ref={fileRef} type="file" accept="audio/*" className="hidden" onChange={(e) => onFile(e.target.files?.[0])} />
          </div>
        )}

        {stage === 'recording' && (
          <div className="flex items-center justify-center gap-8">
            <button onClick={cancelRecording} className="px-4 py-2 text-sm text-slate-400 hover:text-white">İptal</button>
            <button onClick={stopRecording} aria-label="Kaydı durdur" className="w-20 h-20 rounded-full bg-rose-600 active:scale-95 transition flex items-center justify-center">
              <span className="w-7 h-7 rounded-md bg-white" />
            </button>
            <div className="w-14" />
          </div>
        )}

        {stage === 'ready' && (
          <div className="space-y-3">
            <div className="flex items-center gap-3">
              <button
                onClick={togglePreview}
                className={`flex-1 py-3.5 rounded-xl font-semibold text-sm transition ${isPlaying ? 'bg-rose-600 text-white' : 'bg-slate-800 hover:bg-slate-700 text-white'}`}
              >
                {isPlaying ? 'Durdur' : 'Piyano ile dinle'}
              </button>
              <button onClick={startRecording} title="Yeniden kaydet" className="p-3.5 rounded-xl bg-slate-900 border border-slate-800 hover:bg-slate-800 text-rose-400">
                <svg className="w-5 h-5" fill="currentColor" viewBox="0 0 24 24">
                  <path d="M12 14a3 3 0 003-3V5a3 3 0 10-6 0v6a3 3 0 003 3zm5-3a5 5 0 01-10 0H5a7 7 0 006 6.92V21h2v-3.08A7 7 0 0019 11h-2z" />
                </svg>
              </button>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <button
                onClick={() => settings && shareOrDownload(exportToMidi(notes, settings.bpm, settings.meter), 'melodi-garageband.mid', 'GarageBand MIDI')}
                className="py-3.5 rounded-xl bg-sky-600 hover:bg-sky-500 text-white font-semibold text-sm"
              >
                GarageBand (.mid)
              </button>
              <button
                disabled={isExportingWav}
                onClick={async () => {
                  setIsExportingWav(true);
                  try {
                    await shareOrDownload(await exportToWav(notes), 'melodi-suno.wav', 'Suno piyano melodisi');
                  } finally {
                    setIsExportingWav(false);
                  }
                }}
                className="py-3.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white font-semibold text-sm"
              >
                {isExportingWav ? 'Hazırlanıyor…' : 'Suno (.wav)'}
              </button>
            </div>
          </div>
        )}
      </footer>

      {sheet && settings && analysis && (
        <div onClick={() => setSheet(null)} className="fixed inset-0 bg-black/60 flex items-end justify-center z-50">
          <div onClick={(e) => e.stopPropagation()} className="w-full max-w-md bg-slate-900 rounded-t-2xl p-6 space-y-4 border-t border-slate-800 max-h-[85dvh] overflow-y-auto">
            {sheet === 'key' && (
              <>
                <h2 className="font-semibold">Gam</h2>
                <div className="space-y-2">
                  {analysis.keys.slice(0, 4).map((k) => (
                    <button
                      key={k.name}
                      onClick={() => update({ key: k.name })}
                      className={`w-full px-4 py-3 rounded-xl flex justify-between text-sm ${settings.key === k.name ? 'bg-sky-600 text-white font-semibold' : 'bg-slate-800 text-slate-200'}`}
                    >
                      <span>{keyLabel(k.key)}</span>
                      <span className="text-xs opacity-75">notaların %{k.confidence}'i gamda</span>
                    </button>
                  ))}
                </div>
                <details className="text-sm">
                  <summary className="cursor-pointer text-slate-400">Başka gam seç</summary>
                  <div className="grid grid-cols-6 gap-1.5 mt-3">
                    {ROOTS.map((r, i) => (
                      <button
                        key={r}
                        onClick={() => update({ key: keyName({ root: i, mode: parseKey(settings.key).mode }) })}
                        className={`py-2 rounded-lg text-xs ${parseKey(settings.key).root === i ? 'bg-sky-600' : 'bg-slate-800'}`}
                      >
                        {ROOTS_TR[r]}
                      </button>
                    ))}
                  </div>
                  <div className="mt-2">
                    <Segmented<Mode>
                      value={parseKey(settings.key).mode}
                      options={(['major', 'minor', 'harmonic minor'] as Mode[]).map((m) => ({ v: m, label: MODE_TR[m] }))}
                      onChange={(m) => update({ key: keyName({ root: parseKey(settings.key).root, mode: m }) })}
                    />
                  </div>
                </details>
                <div className="space-y-2">
                  <h3 className="text-sm text-slate-300">Gama oturtma</h3>
                  <Segmented<SnapMode>
                    value={settings.snap}
                    options={[
                      { v: 'off', label: 'Kapalı' },
                      { v: 'smart', label: 'Akıllı' },
                      { v: 'full', label: 'Tam' },
                    ]}
                    onChange={(v) => update({ snap: v })}
                  />
                  <p className="text-xs text-slate-500">
                    Akıllı: yalnızca iki nota arasında kalmış belirsiz sesleri gama çeker, bilerek söylediğin gam dışı notalara dokunmaz.
                  </p>
                </div>
              </>
            )}
            {sheet === 'tempo' && (
              <>
                <h2 className="font-semibold">
                  Tempo: {Math.round(settings.bpm * 10) / 10} BPM
                  <span className="text-xs text-slate-500 font-normal">
                    {' '}(algılanan {analysis.tempo.bpm}{analysis.metronomeDownbeat !== undefined ? ', metronom' : ''})
                  </span>
                </h2>
                <input type="range" min={50} max={200} step={0.5} value={settings.bpm} onChange={(e) => update({ bpm: +e.target.value })} className="w-full accent-sky-500" />
                <div className="grid grid-cols-3 gap-2">
                  <button onClick={() => update({ bpm: settings.bpm / 2 })} className="py-2 rounded-lg bg-slate-800 text-sm">÷2 (yavaş)</button>
                  <button onClick={() => update({ bpm: analysis.tempo.bpm })} className="py-2 rounded-lg bg-slate-800 text-sm">Algılanan</button>
                  <button onClick={() => update({ bpm: settings.bpm * 2 })} className="py-2 rounded-lg bg-slate-800 text-sm">×2 (hızlı)</button>
                </div>
                <h3 className="text-sm text-slate-300">Ölçü</h3>
                <Segmented<3 | 4>
                  value={settings.meter}
                  options={[
                    { v: 4, label: '4/4 (marş, pop)' },
                    { v: 3, label: '3/4 (vals, İyi ki doğdun)' },
                  ]}
                  onChange={(v) => update({ meter: v })}
                />
                <h3 className="text-sm text-slate-300">Ritim ızgarası</h3>
                <Segmented<4 | 8 | 16>
                  value={settings.grid}
                  options={[
                    { v: 4, label: 'Dörtlük' },
                    { v: 8, label: 'Sekizlik' },
                    { v: 16, label: 'Onaltılık' },
                  ]}
                  onChange={(v) => update({ grid: v })}
                />
                <p className="text-xs text-slate-500">
                  Ölçü çizgileri GarageBand'de melodiyle hizalı olsun diye tempo kaydından bulunur. Yarı/iki katı çıktıysa ÷2 / ×2 kullan.
                </p>
              </>
            )}
            {sheet === 'more' && (
              <>
                <h2 className="font-semibold">Diğer ayarlar</h2>
                <h3 className="text-sm text-slate-300">Akort düzeltme</h3>
                <Segmented<RenderSettings['tuning']>
                  value={settings.tuning}
                  options={[
                    { v: 'local', label: 'Kayan' },
                    { v: 'global', label: 'Sabit' },
                    { v: 'none', label: 'Kapalı' },
                  ]}
                  onChange={(v) => update({ tuning: v })}
                />
                <p className="text-xs text-slate-500">Kayan: söylerken akordun yavaşça kaymasını da takip eder (önerilen).</p>
                <h3 className="text-sm text-slate-300">Oktav</h3>
                <Segmented<number>
                  value={settings.octave}
                  options={[-2, -1, 0, 1, 2].map((o) => ({ v: o, label: o > 0 ? `+${o}` : String(o) }))}
                  onChange={(v) => update({ octave: v })}
                />
                {recording && (
                  <button
                    onClick={() => shareOrDownload(rawToWav(recording.samples, recording.sampleRate), 'mirildanma.wav', 'Ham kayıt')}
                    className="w-full py-2.5 rounded-xl bg-slate-800 text-sm"
                  >
                    Ham kaydı indir (.wav)
                  </button>
                )}
              </>
            )}
            <button onClick={() => setSheet(null)} className="w-full py-2.5 rounded-xl bg-slate-800 text-sm font-medium">Tamam</button>
          </div>
        </div>
      )}
    </div>
  );
}
