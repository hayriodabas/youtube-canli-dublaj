# YouTube Canlı Türkçe Dublaj — Tasarım Belgesi

**Tarih:** 2026-11-29  
**Proje Dizini:** `/Users/hayriodabas/Depo/Projeler/Chrome/youtube-canli-dublaj`  
**Hedef:** Açık YouTube sekmesindeki video sesini `gemini-3.5-live-translate-preview` modeliyle gerçek zamanlı olarak Türkçe dublaja çeviren, derleme gerektirmeyen Manifest V3 Chrome uzantısı.

## 1. Kapsam ve Kullanıcı Kararları

- **Çıktı Biçimi:** Yalnızca canlı Türkçe sesli dublaj (`responseModalities: ["AUDIO"]`, `targetLanguageCode: "tr"`).
- **Kullanım Modeli:** Kişisel kullanım; harici sunucu yok. Gemini API anahtarı `chrome.storage.local` içinde yerel olarak saklanır.
- **Ses Miksajı:** Kullanıcı ayarları üzerinden orijinal video sesi tamamen kısılabilir (`%0`), arka planda hafif duyulabilir (`%15`) veya `0–100%` aralığında serbestçe ayarlanabilir. Dublaj sesi `0–200%` aralığında ayarlanır. Değişiklikler canlı akışı kesmeden anında uygulanır.
- **Kontrol ve Görünürlük:** Araç çubuğundaki açılır pencere (`popup`) ve klavye kısayolu (`Alt+Shift+D`) ile başlatma/durdurma; YouTube oynatıcısının sağ üst köşesinde canlı durum rozeti.

## 2. Mimari ve Bileşenler

Uzantı klasörü `extension/` altında paketlenir (`chrome://extensions` üzerinden "Paketlenmemiş öğe yükle" ile doğrudan yüklenir).

1. **`src/shared/` (`constants.js`, `settings.js`)**:
   - Model kimliği (`models/gemini-3.5-live-translate-preview`), `v1beta` WebSocket uç noktası, ses örnekleme hızları (`16000` Hz giriş, `24000` Hz çıkış), durum sabitleri (`idle`, `connecting`, `active`, `reconnecting`, `error`) ve ayar normalleştirme/doğrulama.
2. **`src/audio/` (`pcm-codec.js`, `capture-worklet.js`, `playback-worklet.js`)**:
   - `pcm-codec.js`: Float32'den 16 kHz mono Int16 PCM'e doğrusal örnekleme dönüştürücü, base64 kodlayıcı/çözücü ve 24 kHz çıkış için taşma korumalı halka tampon (`PcmRingBuffer`).
   - `capture-worklet.js`: 1024 örneklik (~64 ms) 16 kHz mono Int16 PCM paketleri üretip `offscreen` denetleyicisine iletir.
   - `playback-worklet.js`: 24 kHz PCM paketlerini kuyruğa alır ve tarayıcı `AudioContext` hızına (`48000` / `44100` Hz vb.) gerçek zamanlı ölçekleyerek çalar.
3. **`src/gemini/live-translate-client.js`**:
   - Ham WebSocket istemcisi:
     - İlk çerçevede `setup`: `model: "models/gemini-3.5-live-translate-preview"`, `generationConfig.responseModalities: ["AUDIO"]`, `generationConfig.translationConfig: { targetLanguageCode: "tr", echoTargetLanguage: false }`, `contextWindowCompression: { slidingWindow: {} }`, `sessionResumption: {}`.
     - Ses gönderimi: `realtimeInput.audio` (`mimeType: "audio/pcm;rate=16000"`).
     - `sessionResumptionUpdate` belirtecini saklar; `goAway` veya beklenmedik kopmada sınırlı yeniden bağlanma uygular.
4. **`src/background/` (`session-controller.js`, `service-worker.js`)**:
   - Aktif sekme doğrulama (yalnız YouTube sekmesi), `chrome.tabCapture.getMediaStreamId`, `chrome.offscreen` yaşam döngüsü yönetimi, klavye kısayolu (`toggle-dubbing`), durum senkronizasyonu ve içerik betiğine rozet durumu gönderimi.
5. **`src/offscreen/` (`offscreen.html`, `offscreen-controller.js`, `offscreen.js`)**:
   - Yakalanan `MediaStream` akışını iki kola ayırır:
     - Kol 1: `GainNode` (orijinal ses düzeyi) → `audioCtx.destination`
     - Kol 2: `capture-worklet` → `GeminiLiveTranslateClient` → `playback-worklet` → `GainNode` (dublaj ses düzeyi) → `audioCtx.destination`
6. **`src/popup/` (`popup.html`, `popup.css`, `popup-controller.js`, `popup.js`)**:
   - Türkçe arayüz: API anahtarı kaydetme, tek tıkla başlat/durdur, "Tamamen Kıs (%0)" / "Arka Planda Duy (%15)" hazır düğmeleri, ses kaydırıcıları ve net hata/durum mesajları.
7. **`src/content/` (`badge-view.js`, `youtube-badge.js`)**:
   - YouTube oynatıcısının içine (`#movie_player`) veya yoksa sayfa köşesine sabitlenen küçük durum rozeti; ayrıca dublaj açıkken YouTube `<video>` öğesi sessize alınmışsa kullanıcıyı uyarır.

## 3. Hata Yönetimi ve Doğrulama

- API anahtarı boşsa başlatma engellenir ve açılır pencerede uyarılır; WebSocket `1008` / kimlik doğrulama hatasında yeniden bağlanma denenmez, kullanıcıya anahtarı kontrol etmesi bildirilir.
- Yakalanan YouTube sekmesi kapanırsa `chrome.tabs.onRemoved` ile oturum otomatik temizlenir.
- Tüm saf iş mantığı modülleri (`pcm-codec`, `audio-worklets`, `settings`, `live-translate-client`, `session-controller`, `offscreen-controller`, `popup-controller`, `badge-view`, `manifest`) Node 22 yerel test çalıştırıcısı (`node --test`) ile sahte WebSocket/Audio/Chrome bağlayıcıları kullanılarak doğrulanır.
