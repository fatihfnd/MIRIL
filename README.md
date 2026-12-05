# Hum2Studio MVP

Mırıldanmayı tarayıcıda analiz edip otomatik gam ve ritim düzeltmesi yapan, ardından **GarageBand (`.mid`)** ve **Suno (`.wav`)** için temiz çıktılar üreten Next.js PWA projesi.

## Kurulum Adımları

1. Bağımlılıkları yükleyin:
   ```bash
   npm install
   ```

2. **KRİTİK ADIM — Basic Pitch Model Dosyalarını Kopyalayın:**
   `@spotify/basic-pitch` yapay zeka modeli tarayıcıdan `/model/model.json` yoluyla çekilir. Kurulumdan sonra şu komutu çalıştırın:
   ```bash
   mkdir -p public/model
   cp -r node_modules/@spotify/basic-pitch/model/* public/model/
   ```

3. **PWA İkonları (Opsiyonel):**
   `public/icons/` klasörüne `icon-192.png` (192x192) ve `icon-512.png` (512x512) dosyalarını ekleyin.

4. Geliştirme sunucusunu başlatın:
   ```bash
   npm run dev
   ```

Tarayıcıda `http://localhost:3000` adresini açın. (Mobilde mikrofon ve PWA kurulumu için projeyi Vercel gibi HTTPS destekli bir ortama deploy etmeniz gerekir.)
