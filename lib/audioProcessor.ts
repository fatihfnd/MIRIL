import { BasicPitch, noteFramesToTime, outputToNotesPoly } from '@spotify/basic-pitch';
import { Scale, Note } from 'tonal';
import { detectBestScales, ScaleMatch } from './scaleDetector';

export interface CleanNote {
  midi: number;
  time: number;
  duration: number;
  velocity: number;
}

export interface ProcessResult {
  notes: CleanNote[];
  detectedScale: string;
  suggestions: ScaleMatch[];
}

// 1. 22.05 kHz Mono + Dip Gürültü Filtresi + Ses Normalizasyonu
async function preprocessAudio(audioBuffer: AudioBuffer): Promise<AudioBuffer> {
  const targetSampleRate = 22050;
  const offlineCtx = new OfflineAudioContext(
    1,
    Math.ceil(audioBuffer.duration * targetSampleRate),
    targetSampleRate
  );

  const source = offlineCtx.createBufferSource();
  source.buffer = audioBuffer;

  // Mikrofon uğultusunu ve patlamalarını kes (85 Hz altı)
  const highpass = offlineCtx.createBiquadFilter();
  highpass.type = 'highpass';
  highpass.frequency.value = 85;

  // Aşırı tiz ortam gürültüsünü yumuşat (3000 Hz üstü)
  const lowpass = offlineCtx.createBiquadFilter();
  lowpass.type = 'lowpass';
  lowpass.frequency.value = 3000;

  source.connect(highpass);
  highpass.connect(lowpass);
  lowpass.connect(offlineCtx.destination);
  source.start(0);

  const rendered = await offlineCtx.startRendering();

  // Peak normalizasyonu (kısık mırıldanmayı netleştir)
  const channel = rendered.getChannelData(0);
  let maxPeak = 0;
  for (let i = 0; i < channel.length; i++) {
    const abs = Math.abs(channel[i]);
    if (abs > maxPeak) maxPeak = abs;
  }
  if (maxPeak > 0.01) {
    const gain = 0.9 / maxPeak;
    for (let i = 0; i < channel.length; i++) {
      channel[i] *= gain;
    }
  }

  return rendered;
}

function snapToScale(midiNote: number, scaleName: string): number {
  const scaleNotes = Scale.get(scaleName).notes;
  if (!scaleNotes.length) return midiNote;

  const allowedChromas = scaleNotes
    .map((n) => Note.chroma(n))
    .filter((c): c is number => c !== undefined);

  const noteChroma = ((midiNote % 12) + 12) % 12;
  if (allowedChromas.includes(noteChroma)) return midiNote;

  let closestOffset = 0;
  let minDistance = 12;
  for (const chroma of allowedChromas) {
    let diff = chroma - noteChroma;
    if (diff > 6) diff -= 12;
    if (diff < -6) diff += 12;
    if (Math.abs(diff) < minDistance) {
      minDistance = Math.abs(diff);
      closestOffset = diff;
    }
  }
  return midiNote + closestOffset;
}

// 2. Tek Ses (Monofonik) Zorlama — Üst üste binen harmonik/hayalet notaları temizle
function enforceMonophonic(notes: CleanNote[]): CleanNote[] {
  if (notes.length === 0) return [];

  const sorted = [...notes].sort((a, b) => a.time - b.time);
  const result: CleanNote[] = [];

  for (const current of sorted) {
    if (result.length === 0) {
      result.push({ ...current });
      continue;
    }

    const prev = result[result.length - 1];
    const prevEnd = prev.time + prev.duration;

    // Neredeyse aynı anda başlayan iki nota varsa (biri harmonik/hayalet notadır)
    if (Math.abs(current.time - prev.time) < 0.06) {
      const isOctaveHarmonic = Math.abs(current.midi - prev.midi) === 12;
      if (isOctaveHarmonic) {
        // Oktav çakışmasında pes (temel) sesi tut
        if (current.midi < prev.midi) {
          result[result.length - 1] = { ...current };
        }
      } else if (current.velocity * current.duration > prev.velocity * prev.duration) {
        // Enerjisi yüksek olanı tut
        result[result.length - 1] = { ...current };
      }
      continue;
    }

    // Önceki nota yenisinin içine taşıyorsa, tam yenisinin başladığı yerde kes
    if (prevEnd > current.time) {
      prev.duration = Math.max(0.06, current.time - prev.time);
    }

    result.push({ ...current });
  }

  return result;
}

// 3. Vibrato veya nefesle bölünmüş ardışık aynı notaları birleştir
function mergeSplitNotes(notes: CleanNote[], maxGapSeconds = 0.08): CleanNote[] {
  if (notes.length === 0) return [];

  const merged: CleanNote[] = [{ ...notes[0] }];
  for (let i = 1; i < notes.length; i++) {
    const prev = merged[merged.length - 1];
    const curr = notes[i];
    const gap = curr.time - (prev.time + prev.duration);

    if (prev.midi === curr.midi && gap <= maxGapSeconds) {
      prev.duration = curr.time + curr.duration - prev.time;
      prev.velocity = Math.max(prev.velocity, curr.velocity);
    } else {
      merged.push({ ...curr });
    }
  }
  return merged;
}

export async function processHumming(
  rawBuffer: AudioBuffer,
  scaleName: string = 'auto',
  bpm: number = 120,
  quantizeStrength: number = 0 // 0 = doğal ritim, 1 = sert ızgara
): Promise<ProcessResult> {
  const prepared = await preprocessAudio(rawBuffer);
  const basicPitch = new BasicPitch('./model/model.json');

  const frames: number[][] = [];
  const onsets: number[][] = [];

  await basicPitch.evaluateModel(
    prepared,
    (f, o) => {
      frames.push(...f);
      onsets.push(...o);
    },
    () => {}
  );

  // Daha sıkı eşik değerleri (gürültü ve hayalet notaları azaltır)
  const rawNotes = noteFramesToTime(
    outputToNotesPoly(frames, onsets, 0.55, 0.35, 8)
  ).filter(
    (n) =>
      n.pitchMidi >= 36 && // C2 altı gürültüyü at
      n.pitchMidi <= 84 && // C6 üstü harmonikleri at
      n.durationSeconds >= 0.09 &&
      n.amplitude >= 0.25
  );

  const suggestions = detectBestScales(rawNotes, 3);
  const activeScale = scaleName === 'auto' ? suggestions[0].scale : scaleName;

  if (rawNotes.length === 0) {
    return { notes: [], detectedScale: activeScale, suggestions };
  }

  // Başlangıçtaki sessizliği sıfırla
  const firstNoteStart = Math.min(...rawNotes.map((n) => n.startTimeSeconds));
  const gridStep = (60 / bpm) / 4;

  const snapped: CleanNote[] = rawNotes.map((n) => {
    const rawTime = Math.max(0, n.startTimeSeconds - firstNoteStart);
    const quantizedTime = Math.round(rawTime / gridStep) * gridStep;

    // quantizeStrength = 0 ise doğal zamanlama korunur
    const finalTime =
      rawTime + (quantizedTime - rawTime) * quantizeStrength;

    return {
      midi: snapToScale(n.pitchMidi, activeScale),
      time: Number(finalTime.toFixed(3)),
      duration: Number(Math.max(0.09, n.durationSeconds).toFixed(3)),
      velocity: Math.min(1, Math.max(0.4, n.amplitude)),
    };
  });

  // Önce tek sese indir, sonra bölünen notaları birleştir
  const monoNotes = enforceMonophonic(snapped);
  const finalNotes = mergeSplitNotes(monoNotes, 0.08);

  return {
    notes: finalNotes,
    detectedScale: activeScale,
    suggestions,
  };
}
