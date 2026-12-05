'use client';

import { useEffect, useRef, useState } from 'react';
import type { CleanNote } from '@/lib/engine';

interface PianoRollProps {
  notes: CleanNote[];
  currentTime: number;
  bpm: number;
  meter?: number;
  /** Gamdaki perde sınıfları (0..11) — boşsa gölgelendirme yok */
  scaleChromas: Set<number>;
  scaleLock: boolean;
  /** Ham ses eğrisi: [zaman(sn, MIDI zamanında), ondalıklı perde] */
  contour?: { t: Float32Array; p: Float32Array };
  onNotesChange: (updated: CleanNote[]) => void;
  onEditStart?: () => void;
  onPreviewNote?: (midi: number) => void;
}

const PX_PER_SEC = 90;
const NAMES = ['Do', 'Do#', 'Re', 'Re#', 'Mi', 'Fa', 'Fa#', 'Sol', 'Sol#', 'La', 'La#', 'Si'];

function snapToChromas(target: number, chromas: Set<number>) {
  if (!chromas.size || chromas.has(((target % 12) + 12) % 12)) return target;
  for (let d = 1; d <= 6; d++) {
    if (chromas.has((((target + d) % 12) + 12) % 12)) return target + d;
    if (chromas.has((((target - d) % 12) + 12) % 12)) return target - d;
  }
  return target;
}

export function PianoRoll({
  notes, currentTime, bpm, meter = 4, scaleChromas, scaleLock, contour,
  onNotesChange, onEditStart, onPreviewNote,
}: PianoRollProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<{ index: number; startY: number; initialMidi: number; rowH: number; min: number; max: number } | null>(null);
  const [selected, setSelected] = useState<number | null>(null);
  const [containerW, setContainerW] = useState(360);

  const totalDuration = Math.max(
    2,
    notes.reduce((m, n) => Math.max(m, n.time + n.duration), 0) + 0.5
  );
  const width = Math.max(containerW, totalDuration * PX_PER_SEC);

  const bounds = () => {
    if (dragRef.current) return { min: dragRef.current.min, max: dragRef.current.max };
    const m = notes.map((n) => n.midi);
    return m.length ? { min: Math.min(...m) - 3, max: Math.max(...m) + 3 } : { min: 55, max: 72 };
  };

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setContainerW(el.clientWidth));
    ro.observe(el);
    setContainerW(el.clientWidth);
    return () => ro.disconnect();
  }, []);

  // Çalarken oynatma çizgisini görünür tut
  useEffect(() => {
    const el = scrollRef.current;
    if (!el || currentTime <= 0) return;
    const x = (currentTime / totalDuration) * width;
    if (x < el.scrollLeft + 40 || x > el.scrollLeft + el.clientWidth - 40) el.scrollLeft = x - el.clientWidth / 3;
  }, [currentTime, totalDuration, width]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.key === 'Delete' || e.key === 'Backspace') && selected !== null) {
        e.preventDefault();
        onEditStart?.();
        onNotesChange(notes.filter((_, i) => i !== selected));
        setSelected(null);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [selected, notes, onNotesChange, onEditStart]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const dpr = window.devicePixelRatio || 1;
    const height = canvas.clientHeight;
    canvas.width = width * dpr;
    canvas.height = height * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    ctx.fillStyle = '#0f172a';
    ctx.fillRect(0, 0, width, height);
    const { min, max } = bounds();
    const range = Math.max(12, max - min + 1);
    const rowH = height / range;
    const xOf = (t: number) => (t / totalDuration) * width;
    const yOf = (m: number) => (max - m) * rowH;

    for (let i = 0; i < range; i++) {
      const m = max - i;
      const inScale = scaleChromas.has(((m % 12) + 12) % 12);
      ctx.fillStyle = scaleLock
        ? inScale ? 'rgba(56,189,248,0.07)' : 'rgba(0,0,0,0.28)'
        : i % 2 ? 'rgba(255,255,255,0.025)' : 'transparent';
      ctx.fillRect(0, i * rowH, width, rowH);
      if (((m % 12) + 12) % 12 === 0) {
        ctx.fillStyle = 'rgba(255,255,255,0.25)';
        ctx.font = '9px sans-serif';
        ctx.fillText(`Do${Math.floor(m / 12) - 1}`, 2, i * rowH + rowH - 2);
      }
    }
    // Vuruş / ölçü çizgileri
    const beat = 60 / bpm;
    for (let b = 0, t = 0; t <= totalDuration; b++, t = b * beat) {
      const x = xOf(t);
      const bar = b % meter === 0;
      ctx.strokeStyle = bar ? 'rgba(255,255,255,0.22)' : 'rgba(255,255,255,0.07)';
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, height);
      ctx.stroke();
      if (bar) {
        ctx.fillStyle = 'rgba(255,255,255,0.35)';
        ctx.font = '9px sans-serif';
        ctx.fillText(String(b / meter + 1), x + 2, 9);
      }
    }
    notes.forEach((n, i) => {
      const x = xOf(n.time);
      const w = Math.max(5, xOf(n.duration) - 2);
      const y = yOf(n.midi);
      const active = currentTime > 0 && currentTime >= n.time && currentTime <= n.time + n.duration;
      ctx.fillStyle = i === selected ? '#facc15' : active ? '#34d399' : '#38bdf8';
      ctx.beginPath();
      ctx.roundRect(x, y + 1, w, Math.max(5, rowH - 2), 3);
      ctx.fill();
      if (rowH >= 9 && w > 20) {
        ctx.fillStyle = '#0f172a';
        ctx.font = `600 ${Math.max(8, Math.min(10, rowH - 2))}px sans-serif`;
        ctx.fillText(NAMES[((n.midi % 12) + 12) % 12], x + 3, y + rowH - 2);
      }
    });
    // Ham ses eğrisi (ne mırıldandığın)
    if (contour) {
      ctx.strokeStyle = 'rgba(251,191,36,0.8)';
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      let pen = false;
      for (let i = 0; i < contour.t.length; i++) {
        const p = contour.p[i];
        if (Number.isNaN(p) || contour.t[i] < 0) { pen = false; continue; }
        const x = xOf(contour.t[i]);
        const y = yOf(p) + rowH / 2;
        if (pen) ctx.lineTo(x, y);
        else ctx.moveTo(x, y);
        pen = true;
      }
      ctx.stroke();
    }
    if (currentTime > 0) {
      const x = xOf(currentTime);
      ctx.strokeStyle = '#f43f5e';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, height);
      ctx.stroke();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [notes, currentTime, selected, scaleChromas, scaleLock, contour, bpm, meter, width, totalDuration]);

  const hit = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const cx = e.clientX - rect.left, cy = e.clientY - rect.top;
    const { min, max } = bounds();
    const range = Math.max(12, max - min + 1);
    const rowH = rect.height / range;
    for (let i = notes.length - 1; i >= 0; i--) {
      const n = notes[i];
      const x = (n.time / totalDuration) * rect.width;
      const w = Math.max(5, (n.duration / totalDuration) * rect.width);
      const y = (max - n.midi) * rowH;
      if (cx >= x - 3 && cx <= x + w + 3 && cy >= y - 3 && cy <= y + rowH + 3) return { i, cy, rowH, min, max };
    }
    return { i: null as number | null, cy, rowH, min, max };
  };

  const onDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const h = hit(e);
    setSelected(h.i);
    if (h.i === null) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    onPreviewNote?.(notes[h.i].midi);
    dragRef.current = { index: h.i, startY: h.cy, initialMidi: notes[h.i].midi, rowH: h.rowH, min: h.min, max: h.max };
  };

  const editedRef = useRef(false);
  const onMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const d = dragRef.current;
    if (!d) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const shift = Math.round((d.startY - (e.clientY - rect.top)) / d.rowH);
    const raw = Math.max(21, Math.min(108, d.initialMidi + shift));
    const next = scaleLock ? snapToChromas(raw, scaleChromas) : raw;
    if (notes[d.index] && notes[d.index].midi !== next) {
      if (!editedRef.current) {
        onEditStart?.(); // geri alma için tek kayıt (sürükleme başına)
        editedRef.current = true;
      }
      onNotesChange(notes.map((n, i) => (i === d.index ? { ...n, midi: next } : n)));
      onPreviewNote?.(next);
    }
  };

  const onUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (dragRef.current) {
      e.currentTarget.releasePointerCapture(e.pointerId);
      dragRef.current = null;
      editedRef.current = false;
    }
  };

  return (
    <div className="space-y-2">
      <div ref={scrollRef} className="overflow-x-auto rounded-lg border border-slate-700">
        <canvas
          ref={canvasRef}
          onPointerDown={onDown}
          onPointerMove={onMove}
          onPointerUp={onUp}
          onPointerCancel={onUp}
          style={{ width }}
          className="h-56 block touch-pan-x cursor-pointer"
        />
      </div>
      <div className="flex items-center justify-between text-xs text-slate-500">
        <span>
          <span className="text-amber-400">━</span> mırıldandığın · notayı yukarı/aşağı sürükle
        </span>
        {selected !== null && (
          <button
            type="button"
            onClick={() => {
              onEditStart?.();
              onNotesChange(notes.filter((_, i) => i !== selected));
              setSelected(null);
            }}
            className="text-rose-500 font-semibold hover:underline"
          >
            Notayı sil
          </button>
        )}
      </div>
    </div>
  );
}
