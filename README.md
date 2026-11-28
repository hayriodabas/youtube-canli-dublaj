# YouTube Canlı Türkçe Dublaj

YouTube sekmesindeki video sesini `models/gemini-3.5-live-translate-preview` modeliyle gerçek zamanlı olarak Türkçe sesli dublaja çeviren Manifest V3 Chrome uzantısı.

## Chrome'a Yükleme

1. Chrome'da `chrome://extensions` adresini açın.
2. Sağ üstten **Geliştirici modu**nu açın.
3. **Paketlenmemiş öğe yükle** düğmesine tıklayıp bu klasörün içindeki `extension` alt klasörünü seçin:
   `/Users/hayriodabas/Depo/Projeler/Chrome/youtube-canli-dublaj/extension`

## Kullanım

1. Uzantı simgesine tıklayıp **Gemini API Anahtarı** alanına kendi anahtarınızı yapıştırın ve **Anahtarı Kaydet**'e basın.
2. Bir YouTube videosu açın.
3. Uzantı penceresinden **Türkçe Dublajı Başlat** düğmesine tıklayın veya klavyede `Alt+Shift+D` (`Option+Shift+D`) kısayolunu kullanın.
4. Orijinal video sesini **Tamamen Kıs (%0)** veya **Arka Planda Duy (%15)** seçenekleriyle ya da kaydırıcıyla ayarlayın.

> Not: Videonun sesini YouTube oynatıcısından sessize almayın; sessiz olursa Chrome sekmeden ses yakalayamaz. Orijinal sesi kısmak için uzantı penceresindeki ayarı kullanın.

## Testler

```bash
npm test
```
