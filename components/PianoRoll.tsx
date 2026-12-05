'use client';

import { useEffect, useRef, useState } from 'react';
import { Scale, Note } from 'tonal';
import { CleanNote } from '@/lib/audioProcessor';

interface PianoRollProps {
  notes: CleanNote[];
  currentTime: number;
  totalDuration: number;
  scale: string;
  scaleLock?: boolean;
  onNotesChange: (updated: CleanNote[]) => void;
  onPreviewNote?: (midi: number) => void;
}

interface DragState {
  index: number;
  startY: number;
  initialMidi: number;
  rowHeight: number;
  lockedMinMidi: number;
  lockedMaxMidi: number;
}

function getAllowedChromas(scaleName: string): Set<number> {
  const scaleNotes = Scale.get(scaleName).notes;
  return new Set(
    scaleNotes
      .map((n) => Note.chroma(n))
      .filter((c): c is number => c !== undefined)
  );
}

function snapMidiToScale(targetMidi: number, allowedChromas: Set<number>): number {
  if (allowedChromas.size === 0) return targetMidi;
  const chroma = ((targetMidi % 12) + 12) % 12;
  if (allowedChromas.has(chroma)) return targetMidi;

  let closestOffset = 0;
  let minDistance = 12;

  for (const allowed of Array.from(allowedChromas)) {
    let diff = allowed - chroma;
    if (diff > 6) diff -= 12;
    if (diff < -6) diff += 12;
    if (Math.abs(diff) < minDistance) {
      minDistance = Math.abs(diff);
      closestOffset = diff;
    }
  }

  return Math.max(21, Math.min(108, targetMidi + closestOffset));
}

export function PianoRoll({
  notes,
  currentTime,
  totalDuration,
  scale,
  scaleLock = true,
  onNotesChange,
  onPreviewNote,
}: PianoRollProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const dragRef = useRef<DragState | null>(null);
  const [selectedIndex, setSelectedIndex] = useState<number | null>(null);

  const getPitchBounds = () => {
    if (dragRef.current) {
      return {
        minMidi: dragRef.current.lockedMinMidi,
        maxMidi: dragRef.current.lockedMaxMidi,
      };
    }
    const midiValues = notes.map((n) => n.midi);
    const minMidi = midiValues.length ? Math.min(...midiValues) - 2 : 55;
    const maxMidi = midiValues.length ? Math.max(...midiValues) + 2 : 72;
    return { minMidi, maxMidi };
  };

  const deleteSelected = () => {
    if (selectedIndex === null) return;
    onNotesChange(notes.filter((_, idx) => idx !== selectedIndex));
    setSelectedIndex(null);
  };

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.key === 'Delete' || e.key === 'Backspace') && selectedIndex !== null) {
        e.preventDefault();
        deleteSelected();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [selectedIndex, notes]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const dpr = window.devicePixelRatio || 1;
    const rect = canvas.getBoundingClientRect();
    canvas.width = rect.width * dpr;
    canvas.height = rect.height * dpr;
    ctx.scale(dpr, dpr);

    const width = rect.width;
    const height = rect.height;

    ctx.fillStyle = '#0f172a';
    ctx.fillRect(0, 0, width, height);

    if (notes.length === 0) return;

    const { minMidi, maxMidi } = getPitchBounds();
    const pitchRange = Math.max(12, maxMidi - minMidi + 1);
    const rowHeight = height / pitchRange;
    const duration = Math.max(totalDuration, 1);
    const allowedChromas = getAllowedChromas(scale);

    for (let i = 0; i < pitchRange; i++) {
      const y = i * rowHeight;
      const rowMidi = maxMidi - i;
      const isInScale = allowedChromas.has(((rowMidi % 12) + 12) % 12);

      if (scaleLock) {
        ctx.fillStyle = isInScale ? 'rgba(56, 189, 248, 0.08)' : 'rgba(0, 0, 0, 0.25)';
      } else {
        ctx.fillStyle = i % 2 === 0 ? 'rgba(255,255,255,0.03)' : 'transparent';
      }
      ctx.fillRect(0, y, width, rowHeight);

      ctx.strokeStyle = 'rgba(255,255,255,0.06)';
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(width, y);
      ctx.stroke();
    }

    for (let t = 0; t < duration; t += 0.5) {
      const x = (t / duration) * width;
      ctx.strokeStyle = t % 1 === 0 ? 'rgba(255,255,255,0.12)' : 'rgba(255,255,255,0.04)';
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, height);
      ctx.stroke();
    }

    notes.forEach((note, idx) => {
      const x = (note.time / duration) * width;
      const w = Math.max(6, (note.duration / duration) * width - 2);
      const y = (maxMidi - note.midi) * rowHeight;

      const isActive =
        currentTime >= note.time && currentTime <= note.time + note.duration;
      const isSelected = idx === selectedIndex;

      if (isSelected) {
        ctx.fillStyle = '#facc15';
      } else if (isActive) {
        ctx.fillStyle = '#34d399';
      } else {
        ctx.fillStyle = '#38bdf8';
      }

      ctx.beginPath();
      ctx.roundRect(x, y + 1, w, Math.max(6, rowHeight - 2), 3);
      ctx.fill();

      if (isSelected) {
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 1.5;
        ctx.stroke();
      }
    });

    if (currentTime > 0 && currentTime <= duration) {
      const playheadX = (currentTime / duration) * width;
      ctx.strokeStyle = '#f43f5e';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(playheadX, 0);
      ctx.lineTo(playheadX, height);
      ctx.stroke();
    }
  }, [notes, currentTime, totalDuration, selectedIndex, scale, scaleLock]);

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas || notes.length === 0) return;

    const rect = canvas.getBoundingClientRect();
    const clickX = e.clientX - rect.left;
    const clickY = e.clientY - rect.top;

    const { minMidi, maxMidi } = getPitchBounds();
    const pitchRange = Math.max(12, maxMidi - minMidi + 1);
    const rowHeight = rect.height / pitchRange;
    const duration = Math.max(totalDuration, 1);

    let hitIndex: number | null = null;
    for (let i = notes.length - 1; i >= 0; i--) {
      const n = notes[i];
      const x = (n.time / duration) * rect.width;
      const w = Math.max(6, (n.duration / duration) * rect.width - 2);
      const y = (maxMidi - n.midi) * rowHeight;
      const h = Math.max(6, rowHeight);

      if (clickX >= x && clickX <= x + w && clickY >= y && clickY <= y + h) {
        hitIndex = i;
        break;
      }
    }

    setSelectedIndex(hitIndex);

    if (hitIndex !== null) {
      e.currentTarget.setPointerCapture(e.pointerId);
      const targetNote = notes[hitIndex];
      onPreviewNote?.(targetNote.midi);

      dragRef.current = {
        index: hitIndex,
        startY: clickY,
        initialMidi: targetNote.midi,
        rowHeight,
        lockedMinMidi: minMidi,
        lockedMaxMidi: maxMidi,
      };
    }
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const drag = dragRef.current;
    const canvas = canvasRef.current;
    if (!drag || !canvas) return;

    const rect = canvas.getBoundingClientRect();
    const currentY = e.clientY - rect.top;
    const deltaY = drag.startY - currentY;
    const semitoneShift = Math.round(deltaY / drag.rowHeight);

    const rawTargetMidi = Math.max(21, Math.min(108, drag.initialMidi + semitoneShift));

    const nextMidi = scaleLock
      ? snapMidiToScale(rawTargetMidi, getAllowedChromas(scale))
      : rawTargetMidi;

    if (notes[drag.index] && notes[drag.index].midi !== nextMidi) {
      const updated = notes.map((n, idx) =>
        idx === drag.index ? { ...n, midi: nextMidi } : n
      );
      onNotesChange(updated);
      onPreviewNote?.(nextMidi);
    }
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (dragRef.current) {
      e.currentTarget.releasePointerCapture(e.pointerId);
      dragRef.current = null;
    }
  };

  return (
    <div className="space-y-2">
      <canvas
        ref={canvasRef}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        className="w-full h-44 rounded-lg border border-slate-700 block touch-none cursor-pointer"
      />
      <div className="flex items-center justify-between text-xs text-slate-500">
        <span>Notaya tıkla ve yukarı/aşağı sürükle</span>
        {selectedIndex !== null && (
          <button
            type="button"
            onClick={deleteSelected}
            className="text-rose-500 font-semibold hover:underline"
          >
            Seçili Notayı Sil
          </button>
        )}
      </div>
    </div>
  );
}
