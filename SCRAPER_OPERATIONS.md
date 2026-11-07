# Scraper işletimi ve doğruluk sınırları

- Kaynak kapsamı yalnızca yapılandırılan dört Lolonolo üniversite köküdür. Üniversite → bölüm → ders → sınav → soru aşamaları ayrı işlerdir; önceki aşamanın bekleyen veya yeniden denenecek işi bitmeden sonraki aşama başlamaz.
- PDF/sabit bölüm listesi kullanılmaz. Yeni manuel tarama kaynağı yeniden okur. Aynı taramadaki ortak kaynaklar paylaşılır. Ayrıştırıcı sürümü değişince eski ayrıştırılmış önbellek kullanılmaz.
- Her başarılı HTTP belgesi sıkıştırılarak son geçerli içerik, SHA-256 özeti ve tarih ile saklanır. Erişim hatası son geçerli belgeyi silmez. Soru düğümünün ham HTML'i, kaynak soru kimliği, bütün seçenekleri, görselleri, orijinal numarası ve kalite işaretleri korunur.
- Aynı başlıklı farklı kaynak sınavları ayrı tutulur. Farklı ünite, yıl veya numaralı denemeye yönlendirme kabul edilmez. Sınav sorusu aranırken başka sınavın soruları tahmin edilerek doldurulmaz.
- Eksik seçenekli ve cevabı belirsiz sorular aktarılır. Kaynakta olmayan cevap yazılmaz. Belirsiz/çelişkili cevap ve önceki kaynaktan korunmuş içerik puanlanmaz. Seçenekler sunucuda doğrulanır; istemcinin doğru/yanlış iddiasına güvenilmez.
- Kaynak kimliği olan sorular numara/sıra değişse de aynı uygulama kimliğini korur. Kaynak küçülürse önceki sorular silinmez, korunmuş içerik olarak işaretlenir. Eski, kaynak kimliği olmayan verinin geçmişi geriye dönük kesin olarak kanıtlanamaz.
- Kaynakta tıklanabilir bağlantı ya da sınav yoksa bu durum bilgilendirme uyarısıdır. 404/410, erişim reddi, hız sınırı, ayrıştırma ve kimlik uyuşmazlığı ayrı kodlanır. Aynı açık hata tekrar tekrar çoğaltılmaz; başarılı doğrulamadan sonra geçmiş hata çözülmüş olarak tutulur.
- HTTP 200 yanıtındaki tarayıcı kontrol sayfası da gerçek ders/sınav içeriği sayılmaz. 401/403 ve tarayıcı kontrollerinde ağ istekleri durur; koruma atlatılmaz. Kaynak sahibinin izin verdiği erişim veya resmi veri/API gerekir.
- Redis soru önbelleği sınavın güncelleme tarihine bağlıdır; yeni aktarım eski soru yanıtını bir saat göstermeye devam etmez.
- Panelin Veri sağlığı bölümü kapsam, belirsiz cevaplar, eksik kaynak kanıtı, sayaç hataları ve tüm tarihsel uyarı türlerini gösterir. Kapsam listesi sayfa başına beş kayıttır; günlük kutuları eklenmemiştir.

Denetim: `node scripts/audit-scraper.js`
Testler: `node --test tests/scraper.test.js tests/question-display.test.cjs`
PostgreSQL testleri sadece `meddoc_scraper_test_*` isimli geçici veritabanında çalışır. Canlı veriye düzeltme uygulamadan önce tam yedek ve test kopyası kullanılmalıdır.

Bu kontroller kaynakla teknik tutarlılık sağlar. Kaynağın kendisinin eksikliği, erişim reddi ve soruların bağımsız akademik doğruluğu yazılımla garanti edilemez.

Güncel akış: Üniversite/bölüm keşfinden sonra her ders için Ders -> Sınav -> Soru tamamlanır, sonra diğer derse geçilir. Önceki global tüm-dersler bariyeri kaldırılmıştır. Kaynak kanıtı ve cevap eksikliği yayımlama filtresi değildir. Sınav listesi sıfır sorulu kayıtları da içerir; soru bulunmadan çözüm başlatılmaz. Liste açıldığında sunucudan güncellenir. Ders sayfasında sınav yoksa en fazla iki dar kapsamlı arama yapılır; başka dersin benzer adlı sınavları alınmaz.
