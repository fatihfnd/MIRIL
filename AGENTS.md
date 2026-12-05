# MIRIL — ajanlar için proje notları

Mırıldanmayı tarayıcıda notaya çeviren, akort/ritim düzelten ve GarageBand (.mid) ile Suno (.wav) için dosya üreten Next.js (statik export) uygulaması. GitHub Pages'te `/MIRIL` alt yolunda yayınlanır.

## Mimari

```
Kayıt (lib/recorder.ts)          ham PCM, AudioWorklet; isteğe bağlı metronom + 4 vuruş geri sayım
  ↓
analyze()  (lib/engine/index.ts)  AĞIR, bir kez — Web Worker'da (lib/analyzeAsync.ts)
  ├─ pitch.ts    16 kHz'e indir → pYIN (YIN olasılıklı adaylar + Viterbi/HMM) → kare başına ondalıklı MIDI
  ├─ segment.ts  ses eğrisinden nota bölme (sessizlik, perde değişimi, enerji çukuru) + başlangıç inceltme
  ├─ keyfit.ts   gam + akort kayması + aralık gerilmesi BİRLİKTE (7 sesli gam ızgarasına en iyi oturtma)
  ├─ theory.ts   gam tanımları, gama oturtma (kapalı/akıllı/tam)
  └─ tempo.ts    tempo (60–180 BPM, ızgara uyumu × ~105 BPM önseli) ve 1. ölçü başı
  ↓
render(analysis, settings)        HAFİF, ayar her değiştiğinde yeniden çalışır
  akort düzeltme → gama oturtma (kapalı/akıllı/tam) → ritim ızgarası (güç 0–1) → tek ses
  ↓
PianoRoll (elle düzeltme) → exporters.ts (MIDI tick/4-4, piyano WAV, ham WAV)
```

## Temel kararlar (değiştirmeden önce oku)

- **Basic Pitch kaldırıldı.** Çok sesli enstrüman modeliydi; mırıldanmada nota kaçırıyor, hayalet nota üretiyor, akort sapmasını yuvarlarken bilgiyi atıyordu. Yerine model dosyası gerektirmeyen pYIN geldi (TensorFlow bağımlılığı da gitti, paket ~1 MB küçüldü).
- **Ham notalar saklanır, çıktı türetilir.** Gam, tempo, ızgara, ritim gücü, akort modu, oktav değişince `render()` yeniden çalışır. Elle yapılan düzeltmeler ayar değişince sıfırlanır (geri al ile dönülür).
- **Gam ve akort birlikte bulunur (keyfit.ts).** Amatör ses aralıkları kayık söyler (Do→Si çeyrek ses, oktav 14 yarım ses). 12 yarım sese yuvarlamak yerine her gam için (kayma, gerilme) aranır ve melodinin 7 sesli ızgaraya ne kadar oturduğu puanlanır. Gerilme 0.86–1.025: kişinin aralıkları büyütmesini telafi eder. Yavaş kayma (local) komşu notaların artıklarından ±35 cent içinde düzeltilir.
- **Varsayılan: gama tam oturtma + ritim %100** (kullanıcı geri bildirimi: "yeterince düzeltmiyor"). Akıllı/kapalı seçenekleri ayarlarda.
- **MIDI zaman ekseni = 1. ölçü başı.** Notalar saniye değil tick olarak yazılır; tempo + 4/4 ölçü bilgisi eklenir, böylece GarageBand'de ölçü çizgileri melodiyle hizalı açılır.
- **Metronom tıkı perdesiz** (süzülmüş gürültü, 15 ms) — hoparlörden kayda karışsa da ses takibini yanıltmaz.

## Test

```bash
npm run test:engine        # sentetik mırıldanma seti (N=40 için: N=40 npm run test:engine)
```

`test/synth.ts` bilinen melodilerden gerçekçi kusurlu mırıldanma üretir (akort sapması ±45 cent + kayma, vibrato, glide, kaşıklama, zamanlama sapması, gürültü). Ölçütler: nota F (başlangıç ±70 ms + perde), transpoze-bağımsız F, başlangıç F, gam, tempo.

Zor kayıtlarda telefon kusurları da var: zayıf temel frekans (oktav yukarı hatası) ve çift periyotlu pürüzlü ses (oktav aşağı hatası).

Son ölçüm (40 kayıt, gama oturtma "akıllı"): nota F 0.914, transpoze-bağımsız 0.964, başlangıç F 0.993, gam 35/40 (ilk 3'te 40/40), tempo 40/40.

Gerçek kayıt dersleri (Android, erkek sesi, marş):
- Tek "sessiz" HMM durumu sesli kutularla aynı geçiş maliyetini ödemeli; yoksa sesli olasılık 0.5–0.9 olan gerçek kayıtta notalar kayboluyor.
- Telefon mikrofonunda temel frekans zayıf → YIN bir oktav yukarıyı seçiyor; kaydın ses bölgesine (register) göre aday ağırlıklandırma bunu düzeltiyor (pitch.ts → reweightByRegister).
- Dalgalı seste kayan akort tahmini tam sayı kadar kayabiliyor (−126 cent görüldü) → keyfit ile değiştirildi.
- "İyi ki doğdun" (Android, erkek sesi): kişi yüksek notalarda ~%10 aralık büyütüyor; gerilmesiz modelde Mi majör yerine Mi minör seçiliyordu, gerilme modeliyle doğru gam bulundu.
- Kısa (<200 ms) ve perdesi 0.9 yarım sesten fazla oynayan parçalar kaşıklama/kayma sayılıp sonraki notaya katılıyor.
- Hâlâ zor: legato tekrar eden aynı nota ("İyi" iki hece) tek nota çıkıyor; 3/4 ölçü otomatik bulunmuyor (ayarlardan seçiliyor).

**Motor değişikliği yapan her PR bu testi çalıştırmalı ve sonucu PR açıklamasına yazmalı.** Sentetik set gerçek kaydın yerini tutmaz; gerçek kayıtlarla test seti eklemek bir sonraki adım (README → Yol haritası).

## Geliştirme

```bash
npm install
NEXT_PUBLIC_BASE_PATH= npm run dev   # yerelde kök yolda çalıştır
npm run build                        # out/ → GitHub Pages
```

Mikrofon için HTTPS gerekir (localhost hariç). Telefonda denemek için GitHub Pages yayını kullanılabilir.

## Kurallar

- `lib/engine/` saf TypeScript kalmalı (DOM/Web Audio yok) — hem Worker'da hem Node testinde çalışıyor.
- Arayüz metinleri Türkçe.
- Yeni bağımlılık eklemeden önce düşün: uygulama telefonda hızlı açılmalı.
