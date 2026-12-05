'use client';

import { useState, useRef, useEffect } from 'react';
import * as Tone from 'tone';
import { processHumming, CleanNote } from '@/lib/audioProcessor';
import { ScaleMatch } from '@/lib/scaleDetector';
import { exportToMidi, exportToWav } from '@/lib/exporters';
import { PIANO_BASE_URL, PIANO_URLS } from '@/lib/pianoConfig';
import { PianoRoll } from '@/components/PianoRoll';

type AppStage = 'idle' | 'recording' | 'processing' | 'ready';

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
  URL.revokeObjectURL(url);
}

export default function HumStudio() {
  const [stage, setStage] = useState<AppStage>('idle');
  const [notes, setNotes] = useState<CleanNote[]>([]);
  const [history, setHistory] = useState<CleanNote[][]>([]);

  const [scale, setScale] = useState('C major');
  const [suggestions, setSuggestions] = useState<ScaleMatch[]>([]);
  const [bpm, setBpm] = useState(120);
  const [scaleLock, setScaleLock] = useState(true);

  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [recordSeconds, setRecordSeconds] = useState(0);
  const [activeSheet, setActiveSheet] = useState<'scale' | 'bpm' | null>(null);
  const [isExportingWav, setIsExportingWav] = useState(false);

  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const isCancelledRef = useRef(false);
  const timerRef = useRef<NodeJS.Timeout | null>(null);
  const samplerRef = useRef<Tone.Sampler | null>(null);
  const rafRef = useRef<number | null>(null);

  const totalDuration = notes.reduce(
    (max, n) => Math.max(max, n.time + n.duration),
    0
  );

  useEffect(() => {
    return () => {
      stopPreview();
      samplerRef.current?.dispose();
      if (timerRef.current) clearInterval(timerRef.current);
    };
  }, []);

  const getPianoSampler = async (): Promise<Tone.Sampler> => {
    await Tone.start();
    if (!samplerRef.current) {
      const reverb = new Tone.Reverb({ decay: 1.5, wet: 0.15 }).toDestination();
      samplerRef.current = new Tone.Sampler({
        urls: PIANO_URLS,
        baseUrl: PIANO_BASE_URL,
        release: 1,
      }).connect(reverb);
      await Tone.loaded();
    }
    return samplerRef.current;
  };

  const stopPreview = () => {
    const transport = Tone.getTransport();
    transport.stop();
    transport.cancel();
    if (rafRef.current) cancelAnimationFrame(rafRef.current);
    setIsPlaying(false);
    setCurrentTime(0);
  };

  const togglePreview = async () => {
    if (isPlaying) {
      stopPreview();
      return;
    }
    if (notes.length === 0) return;

    const piano = await getPianoSampler();
    const transport = Tone.getTransport();
    transport.cancel();
    transport.seconds = 0;

    notes.forEach((n) => {
      transport.schedule((time) => {
        const freq = Tone.Frequency(n.midi, 'midi').toNote();
        piano.triggerAttackRelease(freq, n.duration, time, n.velocity);
      }, n.time);
    });

    transport.schedule(() => stopPreview(), totalDuration + 0.5);
    transport.start();
    setIsPlaying(true);

    const updatePlayhead = () => {
      setCurrentTime(transport.seconds);
      rafRef.current = requestAnimationFrame(updatePlayhead);
    };
    rafRef.current = requestAnimationFrame(updatePlayhead);
  };

  const previewSingleNote = async (midi: number) => {
    const piano = await getPianoSampler();
    const freq = Tone.Frequency(midi, 'midi').toNote();
    piano.triggerAttackRelease(freq, '8n');
  };

  const startRecording = async () => {
    stopPreview();
    isCancelledRef.current = false;

    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    const recorder = new MediaRecorder(stream);
    chunksRef.current = [];

    recorder.ondataavailable = (e) => chunksRef.current.push(e.data);
    recorder.onstop = async () => {
      if (timerRef.current) clearInterval(timerRef.current);
      stream.getTracks().forEach((t) => t.stop());

      if (isCancelledRef.current) {
        setStage(notes.length > 0 ? 'ready' : 'idle');
        return;
      }

      setStage('processing');
      const audioBlob = new Blob(chunksRef.current, { type: 'audio/webm' });
      const arrayBuffer = await audioBlob.arrayBuffer();
      const audioCtx = new AudioContext();
      const audioBuffer = await audioCtx.decodeAudioData(arrayBuffer);

      const result = await processHumming(audioBuffer, 'auto', bpm);
      setNotes(result.notes);
      setScale(result.detectedScale);
      setSuggestions(result.suggestions);
      setHistory([]);
      setStage('ready');
    };

    recorder.start();
    mediaRecorderRef.current = recorder;
    setRecordSeconds(0);
    setStage('recording');

    timerRef.current = setInterval(() => {
      setRecordSeconds((prev) => {
        if (prev >= 29) {
          recorder.stop();
          return 30;
        }
        return prev + 1;
      });
    }, 1000);
  };

  const stopRecording = () => mediaRecorderRef.current?.stop();

  const cancelRecording = () => {
    isCancelledRef.current = true;
    mediaRecorderRef.current?.stop();
  };

  const handleNotesChange = (updated: CleanNote[]) => {
    setHistory((prev) => [...prev.slice(-15), notes]);
    setNotes(updated);
  };

  const handleUndo = () => {
    if (history.length === 0) return;
    const previous = history[history.length - 1];
    setNotes(previous);
    setHistory((prev) => prev.slice(0, -1));
  };

  return (
    <div className="h-[100dvh] max-w-md mx-auto bg-slate-950 text-slate-100 flex flex-col justify-between overflow-hidden select-none">
      <header className="px-5 pt-5 pb-3 flex items-center justify-between border-b border-slate-900">
        <span className="font-bold tracking-tight text-lg">Hum2Studio</span>

        {stage === 'ready' && (
          <div className="flex items-center gap-2">
            <button
              onClick={() => setActiveSheet('scale')}
              className="px-3 py-1.5 rounded-full bg-slate-800 hover:bg-slate-700 text-xs font-medium text-sky-400 transition"
            >
              {scale}
            </button>
            <button
              onClick={() => setActiveSheet('bpm')}
              className="px-3 py-1.5 rounded-full bg-slate-800 hover:bg-slate-700 text-xs font-medium text-slate-300 transition"
            >
              {bpm} BPM
            </button>
          </div>
        )}
      </header>

      <main className="flex-1 flex flex-col justify-center px-5">
        {stage === 'idle' && (
          <div className="text-center space-y-2">
            <p className="text-xl font-semibold text-white">
              Aklındaki melodiyi mırıldan
            </p>
            <p className="text-sm text-slate-400">
              Notaları otomatik düzeltip GarageBand ve Suno için hazırlarız.
            </p>
          </div>
        )}

        {stage === 'recording' && (
          <div className="text-center space-y-6">
            <div className="flex items-center justify-center gap-1.5 h-16">
              {[...Array(7)].map((_, i) => (
                <span
                  key={i}
                  className="w-1.5 bg-rose-500 rounded-full animate-pulse"
                  style={{
                    height: `${24 + ((i * 19) % 40)}px`,
                    animationDelay: `${i * 100}ms`,
                  }}
                />
              ))}
            </div>
            <p className="font-mono text-2xl text-rose-400">
              00:{String(recordSeconds).padStart(2, '0')}
              <span className="text-slate-600 text-base"> / 00:30</span>
            </p>
          </div>
        )}

        {stage === 'processing' && (
          <div className="text-center space-y-4">
            <div className="w-10 h-10 border-4 border-sky-500 border-t-transparent rounded-full animate-spin mx-auto" />
            <p className="text-sm text-slate-300">Notalar gama ve ritme oturtuluyor...</p>
          </div>
        )}

        {stage === 'ready' && (
          <div className="space-y-3">
            <div className="flex items-center justify-between text-xs">
              <label className="flex items-center gap-2 text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={scaleLock}
                  onChange={(e) => setScaleLock(e.target.checked)}
                  className="accent-sky-500 rounded"
                />
                Gam Kilidi
              </label>

              <button
                onClick={handleUndo}
                disabled={history.length === 0}
                className="text-slate-400 hover:text-white disabled:opacity-30 font-medium"
              >
                Geri Al ({history.length})
              </button>
            </div>

            <PianoRoll
              notes={notes}
              currentTime={currentTime}
              totalDuration={totalDuration}
              scale={scale}
              scaleLock={scaleLock}
              onNotesChange={handleNotesChange}
              onPreviewNote={previewSingleNote}
            />
          </div>
        )}
      </main>

      <footer className="px-5 pb-8 pt-4 bg-slate-950 border-t border-slate-900">
        {stage === 'idle' && (
          <div className="flex justify-center">
            <button
              onClick={startRecording}
              aria-label="Kayda Başla"
              className="w-20 h-20 rounded-full bg-rose-600 hover:bg-rose-500 active:scale-95 transition flex items-center justify-center shadow-lg shadow-rose-900/40"
            >
              <span className="w-7 h-7 rounded-full bg-white" />
            </button>
          </div>
        )}

        {stage === 'recording' && (
          <div className="flex items-center justify-center gap-8">
            <button
              onClick={cancelRecording}
              className="px-4 py-2 text-sm text-slate-400 hover:text-white"
            >
              İptal
            </button>
            <button
              onClick={stopRecording}
              aria-label="Kaydı Durdur"
              className="w-20 h-20 rounded-full bg-rose-600 active:scale-95 transition flex items-center justify-center"
            >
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
                className={`flex-1 py-3.5 rounded-xl font-semibold text-sm transition ${
                  isPlaying
                    ? 'bg-rose-600 text-white'
                    : 'bg-slate-800 hover:bg-slate-700 text-white'
                }`}
              >
                {isPlaying ? 'Durdur' : 'Piyano ile Dinle'}
              </button>

              <button
                onClick={startRecording}
                title="Yeniden Kaydet"
                className="p-3.5 rounded-xl bg-slate-900 border border-slate-800 hover:bg-slate-800 text-rose-400"
              >
                <svg className="w-5 h-5" fill="currentColor" viewBox="0 0 24 24">
                  <path d="M12 14a3 3 0 003-3V5a3 3 0 10-6 0v6a3 3 0 003 3zm5-3a5 5 0 01-10 0H5a7 7 0 006 6.92V21h2v-3.08A7 7 0 0019 11h-2z" />
                </svg>
              </button>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <button
                onClick={() =>
                  shareOrDownload(
                    exportToMidi(notes, bpm),
                    'melodi-garageband.mid',
                    'GarageBand MIDI'
                  )
                }
                className="py-3.5 rounded-xl bg-sky-600 hover:bg-sky-500 text-white font-semibold text-sm transition"
              >
                GarageBand (.mid)
              </button>

              <button
                disabled={isExportingWav}
                onClick={async () => {
                  setIsExportingWav(true);
                  const wav = await exportToWav(notes);
                  await shareOrDownload(wav, 'melodi-suno.wav', 'Suno Piyano Melodisi');
                  setIsExportingWav(false);
                }}
                className="py-3.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white font-semibold text-sm transition"
              >
                {isExportingWav ? 'Hazırlanıyor...' : 'Suno (.wav)'}
              </button>
            </div>
          </div>
        )}
      </footer>

      {activeSheet && (
        <div
          onClick={() => setActiveSheet(null)}
          className="fixed inset-0 bg-black/60 flex items-end justify-center z-50"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md bg-slate-900 rounded-t-2xl p-6 space-y-4 border-t border-slate-800"
          >
            {activeSheet === 'scale' ? (
              <>
                <h2 className="font-semibold text-base">Gam Seç (Önerilenler)</h2>
                <div className="space-y-2">
                  {suggestions.map((s) => (
                    <button
                      key={s.scale}
                      onClick={() => {
                        setScale(s.scale);
                        setActiveSheet(null);
                      }}
                      className={`w-full px-4 py-3 rounded-xl flex justify-between items-center text-sm ${
                        scale === s.scale
                          ? 'bg-sky-600 text-white font-semibold'
                          : 'bg-slate-800 text-slate-200'
                      }`}
                    >
                      <span>{s.scale}</span>
                      <span className="text-xs opacity-75">%{s.confidence} uyum</span>
                    </button>
                  ))}
                </div>
              </>
            ) : (
              <>
                <h2 className="font-semibold text-base">Tempo (BPM): {bpm}</h2>
                <input
                  type="range"
                  min={60}
                  max={180}
                  value={bpm}
                  onChange={(e) => setBpm(Number(e.target.value))}
                  className="w-full accent-sky-500"
                />
                <button
                  onClick={() => setActiveSheet(null)}
                  className="w-full py-2.5 rounded-xl bg-slate-800 text-sm font-medium"
                >
                  Tamam
                </button>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
