import { Midi } from '@tonejs/midi';
import * as Tone from 'tone';
import { CleanNote } from './audioProcessor';
import { PIANO_BASE_URL, PIANO_URLS } from './pianoConfig';

export function exportToMidi(notes: CleanNote[], bpm: number): Blob {
  const midi = new Midi();
  midi.header.setTempo(bpm);
  const track = midi.addTrack();

  notes.forEach((n) => {
    track.addNote({
      midi: n.midi,
      time: n.time,
      duration: n.duration,
      velocity: n.velocity,
    });
  });

  return new Blob([new Uint8Array(midi.toArray())], { type: 'audio/midi' });
}

export async function exportToWav(notes: CleanNote[]): Promise<Blob> {
  const totalDuration =
    notes.reduce((max, n) => Math.max(max, n.time + n.duration), 0) + 1.5;

  const toneBuffer = await Tone.Offline(async () => {
    const reverb = new Tone.Reverb({ decay: 1.5, wet: 0.15 }).toDestination();

    const sampler = new Tone.Sampler({
      urls: PIANO_URLS,
      baseUrl: PIANO_BASE_URL,
      release: 1,
    }).connect(reverb);

    await Tone.loaded();

    notes.forEach((n) => {
      const freq = Tone.Frequency(n.midi, 'midi').toNote();
      sampler.triggerAttackRelease(freq, n.duration, n.time, n.velocity);
    });
  }, totalDuration);

  return audioBufferToWavBlob(toneBuffer.get() as AudioBuffer);
}

function audioBufferToWavBlob(buffer: AudioBuffer): Blob {
  const numChannels = buffer.numberOfChannels;
  const sampleRate = buffer.sampleRate;
  const length = buffer.length * numChannels * 2 + 44;
  const arrayBuffer = new ArrayBuffer(length);
  const view = new DataView(arrayBuffer);

  const writeString = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i++) view.setUint8(offset + i, str.charCodeAt(i));
  };

  writeString(0, 'RIFF');
  view.setUint32(4, length - 8, true);
  writeString(8, 'WAVE');
  writeString(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * numChannels * 2, true);
  view.setUint16(32, numChannels * 2, true);
  view.setUint16(34, 16, true);
  writeString(36, 'data');
  view.setUint32(40, length - 44, true);

  let offset = 44;
  for (let i = 0; i < buffer.length; i++) {
    for (let ch = 0; ch < numChannels; ch++) {
      const sample = Math.max(-1, Math.min(1, buffer.getChannelData(ch)[i]));
      view.setInt16(offset, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true);
      offset += 2;
    }
  }
  return new Blob([arrayBuffer], { type: 'audio/wav' });
}
