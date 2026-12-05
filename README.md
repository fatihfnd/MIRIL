# MIRIL

Aklındaki melodiyi mırıldan; MIRIL notaları çıkarır, akordunu ve ritmini düzeltir, **GarageBand (.mid)** ve **Suno (.wav)** için dosya hazırlar. Her şey tarayıcıda çalışır, ses hiçbir yere gönderilmez.

Canlı: https://fatihfnd.github.io/MIRIL/

## Neler yapar

- **Kayıt:** ham ses (sıkıştırmasız), 60 sn'ye kadar. İsteğe bağlı metronom + 4 vuruş geri sayım. Ses dosyası da yüklenebilir.
- **Nota çıkarma:** tek sesli ses takibi (pYIN), model dosyası gerekmez.
- **Akort düzeltme:** 440 Hz'e göre kaymış ya da söylerken kayan akordu bulur ve düzeltir.
- **Gam:** otomatik önerir; "akıllı" mod yalnızca belirsiz notaları gama çeker.
- **Ritim:** tempoyu kayıttan bulur (veya metronomdan alır), notaları ayarlanabilir güçte ızgaraya oturtur.
- **Düzenleme:** piyano rulosunda notayı sürükle/sil, mırıldandığın ses eğrisini notaların üstünde gör, geri al.
- **Dışa aktarma:** tempo ve 4/4 ölçü bilgili MIDI (GarageBand'de ölçülerle hizalı), piyanoyla çalınmış WAV, ham kayıt WAV.

## Ölçüm (sentetik mırıldanma seti, 40 kayıt)

| | Eski (Basic Pitch) | Yeni (pYIN) |
|---|---|---|
| Nota F (başlangıç ±70 ms + doğru perde) | 0.730 | **0.945** |
| Transpoze-bağımsız nota F | 0.758 | **0.993** |
| Başlangıç F | 0.820 | **0.993** |
| Gam (doğru tahmin) | 37/40 | 37/40 |
| Tempo | algılamıyordu (hep 120) | **40/40** |

Yeni motorda iki kayıt, kişinin ~50 cent kaymış söylediği belirsiz durumlarda bütünüyle yarım ses kaymış çıkıyor (aralıklar doğru); "transpoze-bağımsız" satırı bunu gösterir. Sentetik set gerçek kayıtların yerini tutmaz.

```bash
npm run test:engine
```

## Geliştirme

```bash
npm install
NEXT_PUBLIC_BASE_PATH= npm run dev
npm run build   # out/ → GitHub Pages (Actions ile otomatik)
```

Mimari ve tasarım kararları: [AGENTS.md](AGENTS.md).
