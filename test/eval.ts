// Sentetik test seti üzerinde motoru ölçer.
// Çalıştırma: npm run test:engine
import { analyze, render, defaultSettings, parseKey } from '../lib/engine';
import { makeCase } from './synth';
import { noteF } from './metrics';

const N = Number(process.env.N ?? 24);
const rows: string[] = [];
let sTop3 = 0, sFtr = 0;
let sF = 0, sFon = 0, sKey = 0, sKeyRel = 0, sTempo = 0, sTempoOct = 0, sTime = 0;
const cases = [];
for (let i = 0; i < N; i++) cases.push(makeCase(1000 + i, { hard: i % 2 === 1 }));

for (const c of cases) {
  const t0 = Date.now();
  const a = analyze(c.samples, c.sr);
  const ms = Date.now() - t0;
  sTime += ms / (c.samples.length / c.sr);
  const s = { ...defaultSettings(a), quantize: 0, snap: 'smart' as const };
  const r = render(a, s);
  const est = r.notes.map((n) => ({ midi: n.midi, start: n.time + r.origin, end: n.time + n.duration + r.origin }));
  const f = noteF(c.truth, est);
  const fon = noteF(c.truth, est, 0.07, false);
  // Bütün melodi yarım ses kaymışsa (kişi ~50 cent kaymış söylediğinde belirsiz) aralıklar yine doğru mu?
  const ftr = Math.max(...[-1, 0, 1].map((d) => noteF(c.truth, est.map((e) => ({ ...e, midi: e.midi + d }))).f));
  sFtr += ftr;
  const k = parseKey(a.keys[0].name);
  const keyOk = k.root === c.keyRoot && k.mode === c.keyMode;
  // Paralel (relatif) majör/minör: aynı notalar
  const rel = c.keyMode === 'major' ? (c.keyRoot + 9) % 12 : (c.keyRoot + 3) % 12;
  const keyRel = keyOk || (k.root === rel && k.mode !== c.keyMode);
  const top3 = a.keys.slice(0, 3).some((m) => { const kk = parseKey(m.name); return kk.root === c.keyRoot && kk.mode === c.keyMode; });
  sTop3 += +top3;
  const ratio = a.tempo.bpm / c.bpm;
  const tempoOk = Math.abs(ratio - 1) < 0.04;
  const tempoOct = tempoOk || [0.5, 2, 2 / 3, 1.5].some((x) => Math.abs(ratio / x - 1) < 0.04);
  sF += f.f; sFon += fon.f; sKey += +keyOk; sKeyRel += +keyRel; sTempo += +tempoOk; sTempoOct += +tempoOct;
  rows.push(
    `${c.name.padEnd(12)} nota F=${f.f.toFixed(2)} (başlangıç F=${fon.f.toFixed(2)}, ${est.length}/${c.truth.length})  ` +
      `gam ${a.keys[0].name.padEnd(9)}(doğru ${['C','C#','D','Eb','E','F','F#','G','Ab','A','Bb','B'][c.keyRoot]} ${c.keyMode})  ${keyOk ? '✓' : keyRel ? '~' : '✗'}  ` +
      `tempo ${a.tempo.bpm}/${c.bpm} ${tempoOk ? '✓' : tempoOct ? '~' : '✗'}  akort ${c.detuneCents}¢→${r.tuningCents}¢`
  );
}
console.log(rows.join('\n'));
console.log(
  `\nORTALAMA (${N} kayıt): nota F=${(sF / N).toFixed(3)}  (transpoze-bağımsız ${(sFtr / N).toFixed(3)})  başlangıç F=${(sFon / N).toFixed(3)}  ` +
    `gam=${sKey}/${N} (ilk 3'te ${sTop3}, paralel dahil ${sKeyRel})  tempo=${sTempo}/${N} (kat dahil ${sTempoOct})  ` +
    `hız=${(sTime / N).toFixed(0)} ms/sn ses`
);
