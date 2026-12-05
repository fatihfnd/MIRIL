import { Midi } from '@tonejs/midi';
import * as Tone from 'tone';
import type { CleanNote } from './engine';
import { PIANO_BASE_URL, PIANO_URLS } from './pianoConfig';

/** GarageBand/Logic/DAW için MIDI: tempo + ölçü (4/4 veya 3/4), notalar vuruş (tick) cinsinden. */
export function exportToMidi(notes: CleanNote[], bpm: number, meter: 3 | 4 = 4): Blob {
  const midi = new Midi();
  midi.header.setTempo(bpm);
  midi.header.timeSignatures.push({ ticks: 0, timeSignature: [meter, 4], measures: 0 });
  midi.header.name = 'MIRIL melodi';
  midi.header.update();
  const ppq = midi.header.ppq;
  const beat = 60 / bpm;
  const track = midi.addTrack();
  track.name = 'Melodi';
  track.instrument.number = 0; // Akustik piyano
  for (const n of notes) {
    track.addNote({
      midi: n.midi,
      ticks: Math.max(0, Math.round((n.time / beat) * ppq)),
      durationTicks: Math.max(1, Math.round((n.duration / beat) * ppq)),
      velocity: n.velocity,
    });
  }
  return new Blob([new Uint8Array(midi.toArray())], { type: 'audio/midi' });
}

/** Suno'ya yüklemek için piyano ile çalınmış temiz melodi (WAV). */
export async function exportToWav(notes: CleanNote[]): Promise<Blob> {
  const totalDuration = notes.reduce((max, n) => Math.max(max, n.time + n.duration), 0) + 1.5;
  const toneBuffer = await Tone.Offline(async () => {
    const reverb = new Tone.Reverb({ decay: 1.5, wet: 0.15 }).toDestination();
    const sampler = new Tone.Sampler({ urls: PIANO_URLS, baseUrl: PIANO_BASE_URL, release: 1 }).connect(reverb);
    await Tone.loaded();
    notes.forEach((n) => {
      sampler.triggerAttackRelease(Tone.Frequency(n.midi, 'midi').toNote(), n.duration, n.time, n.velocity);
    });
  }, totalDuration);
  return audioBufferToWavBlob(toneBuffer.get() as AudioBuffer);
}

/** Ham kaydın kendisi (WAV) */
export function rawToWav(samples: Float32Array, sampleRate: number): Blob {
  return encodeWav([samples], sampleRate);
}

function audioBufferToWavBlob(buffer: AudioBuffer): Blob {
  const chans: Float32Array[] = [];
  for (let c = 0; c < buffer.numberOfChannels; c++) chans.push(buffer.getChannelData(c));
  return encodeWav(chans, buffer.sampleRate);
}

function encodeWav(chans: Float32Array[], sampleRate: number): Blob {
  const numChannels = chans.length;
  const len = chans[0]?.length ?? 0;
  const length = len * numChannels * 2 + 44;
  const view = new DataView(new ArrayBuffer(length));
  const ws = (o: number, s: string) => {
    for (let i = 0; i < s.length; i++) view.setUint8(o + i, s.charCodeAt(i));
  };
  ws(0, 'RIFF');
  view.setUint32(4, length - 8, true);
  ws(8, 'WAVE');
  ws(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * numChannels * 2, true);
  view.setUint16(32, numChannels * 2, true);
  view.setUint16(34, 16, true);
  ws(36, 'data');
  view.setUint32(40, length - 44, true);
  let o = 44;
  for (let i = 0; i < len; i++) {
    for (let c = 0; c < numChannels; c++) {
      const s = Math.max(-1, Math.min(1, chans[c][i]));
      view.setInt16(o, s < 0 ? s * 0x8000 : s * 0x7fff, true);
      o += 2;
    }
  }
  return new Blob([view.buffer], { type: 'audio/wav' });
}
