import { Scale, Note } from 'tonal';

export interface RawNoteInput {
  pitchMidi: number;
  startTimeSeconds: number;
  durationSeconds: number;
  amplitude: number;
}

export interface ScaleMatch {
  scale: string;
  confidence: number;
  score: number;
}

const ROOTS = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];
const SCALE_TYPES = ['major', 'minor'];

export function detectBestScales(
  rawNotes: RawNoteInput[],
  topN: number = 3
): ScaleMatch[] {
  const validNotes = rawNotes.filter(
    (n) => n.durationSeconds >= 0.08 && n.amplitude >= 0.2
  );

  if (validNotes.length === 0) {
    return [{ scale: 'C major', confidence: 0, score: 0 }];
  }

  const chromaWeights = new Array<number>(12).fill(0);
  let totalWeight = 0;

  for (const note of validNotes) {
    const chroma = ((note.pitchMidi % 12) + 12) % 12;
    const weight = note.durationSeconds * note.amplitude;
    chromaWeights[chroma] += weight;
    totalWeight += weight;
  }

  const sortedByTime = [...validNotes].sort(
    (a, b) => a.startTimeSeconds - b.startTimeSeconds
  );
  const firstChroma = sortedByTime[0].pitchMidi % 12;
  const lastChroma = sortedByTime[sortedByTime.length - 1].pitchMidi % 12;

  const results: ScaleMatch[] = [];

  for (const root of ROOTS) {
    const rootChroma = Note.chroma(root);
    if (rootChroma === undefined) continue;

    for (const type of SCALE_TYPES) {
      const scaleName = `${root} ${type}`;
      const scaleNotes = Scale.get(scaleName).notes;
      const scaleChromas = new Set(
        scaleNotes
          .map((n) => Note.chroma(n))
          .filter((c): c is number => c !== undefined)
      );

      let inScaleWeight = 0;
      for (let chroma = 0; chroma < 12; chroma++) {
        if (scaleChromas.has(chroma)) {
          inScaleWeight += chromaWeights[chroma];
        }
      }
      const inScaleRatio = totalWeight > 0 ? inScaleWeight / totalWeight : 0;

      let tonalBonus = 0;
      const dominantChroma = (rootChroma + 7) % 12;

      if (lastChroma === rootChroma) tonalBonus += 0.12;
      if (firstChroma === rootChroma) tonalBonus += 0.05;
      if (lastChroma === dominantChroma) tonalBonus += 0.03;

      const rootProminence = (chromaWeights[rootChroma] / totalWeight) * 0.1;
      const finalScore = inScaleRatio + tonalBonus + rootProminence;

      results.push({
        scale: scaleName,
        confidence: Math.round(inScaleRatio * 100),
        score: finalScore,
      });
    }
  }

  return results.sort((a, b) => b.score - a.score).slice(0, topN);
}
