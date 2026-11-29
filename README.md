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
5. **Konuşma odaklı filtre** (varsayılan açık) Gemini'ye giden yakalama sesinden bas/müzik gürültüsünü azaltır; dublaj çıkışında ani ses patlamalarını önleyen **ses dengeleyici (limiter)** otomatik çalışır.
6. Dublajı durdurmak için penceredeki **■ Dublajı Durdur** düğmesini, YouTube oynatıcısındaki yeşil rozetin **Durdur** düğmesini veya `Alt+Shift+D` (`Option+Shift+D`) kısayolunu kullanın.
7. Video 10 dakika boyunca kesintisiz sessiz kalırsa (duraklatıldı/bitti) dublaj gereksiz ücret oluşmasın diye kendiliğinden durur; rozette ve uzantı penceresinde bunu belirten bir mesaj görünür.
8. Kısa ağ kesintilerinde (yaklaşık 30 saniyeye kadar) bağlantı artan aralıklarla kendiliğinden yeniden kurulur; bu sırada gelen son birkaç saniyelik ses bekletilip bağlantı gelince gönderilir.
9. Bir hata sonrası görünen rozet yaklaşık 10 saniye sonra kendiliğinden kapanır; **Kapat** düğmesiyle hemen kapatabilirsiniz.

> Not: Videonun sesini YouTube oynatıcısından sessize almayın; sessiz olursa Chrome sekmeden ses yakalayamaz. Orijinal sesi kısmak için uzantı penceresindeki ayarı kullanın.

## Testler

```bash
npm test
```
