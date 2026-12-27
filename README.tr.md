# MeetVoice

[English README](README.md)

![MeetVoice: Google Meet görüşmesinde kendi dilinizde altyazı](docs/media/meetvoice-tr.webp)

Google Meet'te kendi dilinizde konuşun. MeetVoice, görüşmenin iki tarafını da kendi bilgisayarınızda çeviren bir tarayıcı eklentisidir:

- **Siz onları anlarsınız.** Her cümle, altında aslıyla birlikte kendi dilinizde altyazı olarak görünür; isterseniz size okunur.
- **Onlar sizi anlar.** MeetVoice isterseniz sözlerinizi karşı tarafın dilinde, bilgisayar sesiyle görüşmeye aktarır.
- **Buluta hiçbir şey gitmez.** Konuşma bu bilgisayarda tanınır, çevrilir ve seslendirilir. Hesap yok, anahtar yok, kayıt yok.

29 dil, her birinden ötekilerin hepsine: Almanca, Arapça, Bulgarca, Çekçe, Danca, Endonezce, Fince, Fransızca, Hırvatça, Hintçe, Hollandaca, İngilizce, İspanyolca, İsveççe, İtalyanca, Japonca, Korece, Lehçe, Litvanca, Macarca, Portekizce, Rumence, Rusça, Slovakça, Slovence, Türkçe, Ukraynaca, Vietnamca ve Yunanca.

## Gerekenler

- Bilgisayarda güncel bir Chrome, Brave, Edge, Opera, Vivaldi ya da Chromium 138 veya üstüne dayanan başka bir tarayıcı. MeetVoice, Chromium ve Brave'de sınanır.
- Kulaklık. Böylece mikrofon çeviriyi duymaz.
- Bir kez indirme. Konuşma modelleri: 16 bit gölgelendirici destekleyen ekran kartıyla (Apple Silicon, güncel ekran kartları) yaklaşık 764 MB, yoksa yaklaşık 284 MB. Böyle bir kart yoksa tanıma daha az isabetlidir. İki dilinizin çevirisi: buna ek olarak 44 ile 258 MB arasında.

Firefox ve Safari MeetVoice'u çalıştıramaz: eklentinin sekme sesini duymasına izin vermezler.

## Kurulum

1. [Son sürümden](https://github.com/soft-ai-solutions/meetvoice/releases/latest) `meetvoice-<sürüm>.zip` dosyasını indirin ve silmeyeceğiniz bir klasöre açın.
2. `chrome://extensions` sayfasını açın, **Geliştirici modu**nu açın.
3. **Paketlenmemiş öğe yükle**'ye basıp klasörü seçin. Kurulum sayfası kendiliğinden açılır.

## Bir kez ayarlayın

İki dilinizi seçin ve **İndir ve bitir** düğmesine basın. Tarayıcı mikrofonu bir kez sorar. Sonradan başka bir dil seçerseniz yalnız onun çevirisi iner: düğmede o zaman **Çeviriyi indir** yazar.

## Kullanım

1. Bir Google Meet görüşmesine katılın.
2. MeetVoice simgesine tıklayın ya da <kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>M</kbd> tuşlarına basın, sonra **Çeviriyi başlat**'a basın.
3. Konuşun. Küçük pencere iki tarafı da listeler; pencereyi kapatınca altyazı Meet sayfasında kalır.

Bilmeniz iyi olur:

- Meet'te sesinizi kapatınca MeetVoice da hemen susar, çevrilen cümlenin ortasında bile. Sesinizi kapatmadan önce son cümlenizin söylenmesini bekleyin.
- MeetVoice, ayarlar sayfasında görünen mikrofonu dinler: bilgisayarınızın varsayılan mikrofonunu ya da orada seçtiğiniz başka birini. Meet'te seçtiğiniz mikrofon bunu değiştirmez.
- Konuşma bilgisayarınızdan hızlıysa MeetVoice bekleyen en eski cümleleri atlar ve bunu söyler; böylece çeviri giderek geride kalmaz.
- Mikrofon izni yoksa karşı taraf sizi kendi sesinizle duymaya devam eder.
- Görüşmeden çıkınca, sekmeyi kapatınca ya da **Durdur**'a basınca MeetVoice kendiliğinden biter. Meet mikrofonunu geri alır.
- Karşı taraf bir bilgisayar sesi duyar. Çevirmen kullandığınızı söyleyin.
- Çeviri yanlış olabilir. Sağlık, hukuk gibi hatanın zarar vereceği kararlarda çeviriye güvenmeyin.

## Gizlilik

Ayrıntılar: [PRIVACY.md](PRIVACY.md). Kısaca: görüşmeleriniz bilgisayarınızdan çıkmaz.

Lisans: [MIT](LICENSE). Kullanılan modeller ve kitaplıklar: [THIRD-PARTY.md](THIRD-PARTY.md).

MeetVoice Google tarafından yapılmamıştır ve onaylanmamıştır. Google Meet ve Chrome, Google LLC'nin ticari markalarıdır.
