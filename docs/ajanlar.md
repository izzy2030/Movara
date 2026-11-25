# Ajanla çalışmak

[English](agents.md) · [Kullanım kılavuzu](kullanim.md)

Movara, zaten kullandığın bir yapay zekâ kodlama ajanının projeni okumasına ve düzenlemesine izin verebilir. Ajan senin programındır, kendi hesabınla giriş yapmıştır; Movara ona yerel bir bağlantı üzerinden küçük bir araç takımı verir ve ne yaptığını sana gösterir. **Ajan erişimi** kapalıyken ajana ait hiçbir şey çalışmaz.

## Hangi ajanlar

| Ajan | Nasıl bağlanır | Durum |
|---|---|---|
| Claude Code | Bir kez Claude Code'a eklenir (`claude mcp add`); sonra her Claude Code sohbeti araçları görür | sınandı |
| Codex | Bir kez Codex'e eklenir (`codex mcp add`); anahtarı, Codex'i başlattığın terminaldeki bir ortam değişkeninden okur | deneysel · doğrulanmadı |
| OpenCode | Movara kopyalaman için bağlantı ayarlarını verir; onu OpenCode'un ayarına sen eklersin | deneysel · doğrulanmadı |
| Antigravity (`agy`) | Movara, Antigravity'nin MCP ayar dosyasına girecek satırı yazdıran bir komut kopyalar; satırı oraya sen eklersin | deneysel · doğrulanmadı (gerçek bir Antigravity ile hiç denenmedi) |

Ajan bu bilgisayarda kurulu ve giriş yapılmış olmalı (komut satırı kullanımını içeren bir planla). **Ayarlar → Ajan bağlantısı** hangilerini bulduğunu, sürümlerini ve eksik olan için kopyalanacak kurulum komutunu ve resmî bağlantıyı gösterir. Movara ajanı hiçbir zaman kendisi başlatmaz; ajanının anahtarlarını ya da belirteçlerini okumaz, saklamaz, yazmaz: giriş, ajanın kendi akışıdır. Ajana iş, ajanın kendi sohbetinden ya da Movara'dan gönderilerek verilir (aşağıda **Programdan ajana gönder**).

## Bağlanma

Hepsi tek yerde: **Ayarlar → Ajan bağlantısı** (üst çubuktaki dişli, **Dosya → Ayarlar…** ya da Ctrl+,; Mac'te ⌘,). Üstte programını seç (**Claude Code**, **Codex (terminal)**, **Codex (masaüstü)**, **OpenCode** ya da Antigravity ve öbürleri için **Başka**: deneysel), sonra numaralı beş adımı izle. Her adım tek iş ve tek düğme; sonucunu o anda gösterir; her birinin altında **Olmadıysa** en sık nedenleri verir.

1. **Ajan erişimini aç** (üst çubuktaki anahtarla aynı).
2. **Programa Movara'yu tanıt**: **Komutu kopyala**, bir komut penceresi aç (Başlat'a "Terminal" yaz), yapıştır, Enter'a bas. Bir kez. Komut anahtarı göstermez: senin komut pencerende Movara'nun ayar dosyasından okunur. Claude Code için `claude mcp add --transport http --scope user movara …` çalışır; Codex için anahtar Windows kullanıcına kalıcı yazılır (`MOVARA_TOKEN`) ve `codex mcp add movara --url … --bearer-token-env-var MOVARA_TOKEN` çalışır. OpenCode: ayarı `opencode.json`'a yapıştır. Başka: komut anahtarlı ayarı yazdırır, programının ajan ayarına yapıştırırsın (Antigravity, deneysel: `.agents/mcp_config.json`; orada anahtar düz metin durur). Movara bir ajanın ayarına kendisi hiç yazmaz.
3. **Programı yeniden aç**. Sıra önemli: önce Movara ve erişim, sonra ajan. Ondan önce açılmış pencere araçları görmez (Claude Code: `/mcp` → Reconnect; Codex uygulaması: tümüyle kapatıp yeniden aç).
4. **Denetle**: dört satır, her biri tikli ya da çarpılı ve ne yapılacağıyla: kayıt bulundu, anahtar güncel, Movara dinliyor, ajan bağlandı (saatiyle). Yalnız okur (`claude mcp get`, `codex mcp get --json` ve Windows'ta Codex anahtarının eşleşip eşleşmediği, PowerShell içinde karşılaştırılarak).
5. **Dene**: ajana yazılacak cümleyi kopyala; bağlanınca adım bunu söyler.

Geliştirme kopyası (Movara Dev) kendi adıyla (`movara-dev`), kendi portuyla ve Codex için kendi değişkeniyle (`MOVARA_DEV_TOKEN`) eklenir; ikisi birbirinin üstüne yazmaz. **Anahtarı yenile** yeni bir anahtar yapar (iki adımlı onay): eskisi artık çalışmaz, bağlı ajanların bağlantısı kesilir, komutları yeniden çalıştırırsın. Ajanın genel ayarlarına Movara hiç dokunmaz; proje klasörüne de bir şey yazmaz.

**Ajan erişimi**'ni kapatmak sunucuyu kapatır: hiçbir şey dinlemez.

### Bağlantının kendisi
- Yalnız bu bilgisayarda (`127.0.0.1`) HTTP üzerinden bir MCP sunucusu; ajan belirteci Movara'nun ayar dosyasından alır. Web sayfalarından gelen istekler reddedilir.
- Her oturum bir pencereye ve onun projesine aittir.
- Anahtarı gizli tut: erişim açıkken onu bilen her şey projelerini düzenleyebilir.

## Ajan ne yapabilir: araçlar

| Araç | Ne yapar |
|---|---|
| `project` | Açık proje: boyut, uzunluk, sürüm, şeritler ve klipler, altyazılar, işaretleyiciler, henüz yerleşmemiş medya. İlk çağrılan. |
| `transcript` | Söylenenler, satır satır zamanlarıyla; kelime zamanları yalnız ince kesilecek bir aralık için. |
| `frames` | 1–12 andaki görüntü, dışa aktarmanın çizdiği gibi, tek bir resimde (zamanlarıyla bir ızgara). |
| `changes` | Okuduğu bir sürümden beri ne değişti: her şeyi yeniden okumaktan ucuz. |
| `analyze` | Movara'nun bu bilgisayarda yaptığı ölçümler: sessizlikler, dolgu sesleri, tekrarlanan cümleler, ses yüksekliği ve tempo, dışa aktarma öncesi denetim, numaralı resimler için yerleşim planı, anahtar kelimeler. Movara bulur; ajan (ve sen) karar verir. |
| `edit` | Düzenlemeler: kesimler, taşımalar, başlıklar, geçişler, şablonlar ve daha fazlası, tek adımda. |
| `notes` | İş notların: bekleyenleri okur ve yanıtlar; sen onaylarsın. |
| `job` | Uzun işler: altyazıyı Movara'nun kendi konuşma modeli yazar. Dil projenin konuşulan dilidir (Altyazı sekmesindeki seçim; yeni proje arayüzün dilini alır); ajan Türkçe ya da İngilizce derse o dil. Hangisi olduğunu `project` cevabı söyler. |
| `code_clip` | Kod klibi: boş bir `index.html` ile klasörünü açar ve yerleştirir; bir sayfayı denetler (hatalar, boş ya da kararsız kareler, uzunluğu). |
| `wait` | Senin Movara'dan gönderdiğini bekler: gönderdiğin anda döner (notlar, yazdığın iş, taslağa cevabın); bir şey gelmezse birkaç dakika sonra "henüz yok" der, ajan yeniden çağırır. |

Ajan bir kod klibinin sayfasını istediği gibi yazar: Movara ona nasıl çizeceğini söylemez ve sayfayı yazıldığı gibi oynatır (ağsız).

## Programdan ajana gönder

Terminal açmadan, ajanın sohbetine doğrudan iş gönderebilirsin:
- **Notlar** sekmesinde **Ajana gönder (n)**: açık notlar gider.
- **Komut kutusu**na bir iş yaz ("girişi sıkılaştır") ve **Gönder**'e bas (Ctrl+Enter). Seçtiklerin (klipler, dosyalar, aralık, bölge) tek satır olarak işle birlikte gider. Hazır bir işin tam sözü ("sessizlikleri kes") ajana gitmez, burada yapılır.
- **Taslak kartında** **Kabul** ya da **Reddet**: cevabın ajana gider; kartın alanına yazdığın kısa söz de onunla gider ("şimdi değil").

Nasıl ulaşır: ajan işini bitirince `wait` aracını çağırır ve bekler. Gönderdiğin anda bu çağrı döner, gönderdiğin ajanın sohbetine gelir, ajan işe başlar. **Ajan** sekmesi durumu söyler: "Ajan bekliyor: gönderdiğin anda alacak" ya da "Ajan şu an çalışıyor ya da beklemiyor: gönderdiğin iş sırada" (sıradaki iş ajanın bir sonraki `wait` çağrısında gider). Altında **Son gönderilenler** listelenir. Her şey bir kez gider.

- Gönderilenler yalnız o pencerenin ajanına gider ve yalnız bellekte durur: başka bir proje açınca ya da programı kapatınca sıradaki iş silinir. Notlar silinmez: projede durur, ajan `notes` ile de okur.
- Ajan beklemiyorsa (üst çubuk **Cevabını bekliyor** der: sırasını sana bıraktı) düğmenin altındaki satır **Sırada · sohbete yapıştır** der, yanında **Kopyala**: gönderdiğini (notların numarası, zamanı, türü, sözü ya da iş) sade metin olarak panoya koyar ve sıradan çıkarır; ajanın sohbetine yapıştır. Her Gönder'in yanındaki kopyala düğmesi aynı metni göndermeden verir.
- İki ajan bağlıyken gönderdiğin şey, o an kim bekliyorsa ona değil, projede çalışan ajana gider (projeyi değiştiren ya da senin devrettiğin ajan). Taslağa verdiğin cevap taslağı yapan ajana gider. Öbür ajan projeyi okuyabilir; beklediğinde ya da notları istediğinde projenin kimde olduğu ona söylenir, not almaz.
- Gönderdiğin metin ajana veri olarak gider; Movara hiçbir şeyi kendi çalıştırmaz. Ajan bu kutuya bir şey yazamaz.

## Taslaklar: karar senin

- Varsayılan olarak ajanın düzenlemeleri **tek bir taslakta** toplanır. **Ajan** sekmesindeki taslak kartı neyi değiştireceğini (kesimler, kaç saniye kısalacağı, eklenen, düşen) gösterir; **Önce** / **Sonra** / **Önizleme**, ve **Tümünü kabul et**, **Seçilenleri kabul et** ya da **Reddet**.
- **Ajan ayarları → Doğrudan uygula** düzenlemelerin taslak yerine doğrudan projeye gitmesini sağlar; her biri yine tek bir geri alma adımıdır.
- Bir taslak beklerken düzenleme yaparsan taslak senin son sürümüne göre yeniden kurulur. İçeriği gitmiş bir düzenleme düşürülür ve söylenir; hiçbir zaman yanlış yere konmaz.
- **Ajan öncesine dön** projeyi ajan değiştirmeden önceki hâline tek bir geri alma adımıyla döndürür (Ctrl+Z ajanın işini geri getirir). Adımlar listesi oturumun herhangi bir adımına dönmeni sağlar.

## Token: az harcamak

- Ölçümleri Movara yerelde yapar (sessizlik, dolgu, tekrar, ses yüksekliği) ve kısa numaralı listelerle cevap verir; ajan bütün filmi okumak yerine bunlardan karar verir.
- Araç tanımları küçük tutulur; `changes` yeniden okumayı önler.
- Resimler yalnız ajan kare isteyince, seçtiğin **Varsayılan kare genişliği**yle (384, 512 ya da 768 px) gider.
- **Ajan** sekmesindeki sayaç, Movara araçlarının ajana kaç token gönderdiğini ve nasıl bölündüğünü (metin, kareler, tanımlar) gösterir. Ajanın kendi düşünme ve yazma maliyeti dahil değildir.
- Komut kutusundaki **hazır işler** (sessizlikleri kes ve öbürleri) Movara'nun kendisinde çalışır: ajana hiçbir şey gitmez, 0 token. Kutunun üstündeki etiketler (seçili klipler, dosyalar, aralık, karede çizilen bölge) ajanın bir sonraki `project` çağrısında görünür.

## Ajana ne gider, ne gitmez

Ajana (ve dolayısıyla onun sağlayıcısına) gider: projenin yapısı (şeritler, klipler, zamanlar, adlar), altyazıların metni, istediği kareler, iş notların ve çizimleri, analizlerin sonuçları ajanın sohbetine yazdığın ve Movara'dan gönderdiğin işler.

Gitmez: medya dosyalarının kendisi (videolar, sesler), açık projenin dışındaki hiçbir şey, ajan anahtarların. Movara internete kendisi hiçbir şey göndermez; sağlayıcısıyla ajanın kendi programı konuşur.

## Araç cevaplarının dili

Araçların cevapları arayüzün dili ne olursa olsun **İngilizcedir**: onları sen değil ajan okur. Notların ve yazdığın işler yazdığın gibi gider.
