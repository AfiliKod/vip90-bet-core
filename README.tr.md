![VIP90.bet](https://img.shields.io/badge/VIP90.bet-iGaming%20Platform-1a2332?style=for-the-badge)
![Version](https://img.shields.io/badge/version-2.0.0-6366f1?style=flat-square)
![Node](https://img.shields.io/badge/node-22-339933?style=flat-square&logo=node.js&logoColor=white)
![React](https://img.shields.io/badge/react-19-61DAFB?style=flat-square&logo=react&logoColor=black)
![MongoDB](https://img.shields.io/badge/mongodb-7%20(replica%20set)-47A248?style=flat-square&logo=mongodb&logoColor=white)
![License](https://img.shields.io/badge/license-AGPL--3.0%20%2B%20commercial%20add--ons-blue?style=flat-square)

[![Ücretsiz kayıt demo](https://img.shields.io/badge/free_signup_demo-app.VIP90.bet-6366f1?style=for-the-badge)](https://app.VIP90.bet?utm_source=github&utm_medium=referral&utm_content=readme_hero&utm_campaign=vip90b2b_p1)
[![Ürün sitesi](https://img.shields.io/badge/product_site-VIP90.bet-1a2332?style=for-the-badge)](https://vip90.bet)

# VIP90.bet

[English](README.md) · **Türkçe**

<p align="center">
  <img src="assets/readme/hero.jpg" alt="VIP90.bet — admin paneli, spor bahisleri, casino lobisi ve provably-fair in-house oyunu tek üründe" width="100%">
</p>

**Self-hosted full-stack betting and casino platform with sportsbook,
live betting, casino, wallet, bonuses, affiliate and admin management.**

Kendi altyapınızda çalışan, kendi markanızı taşıyan online casino + spor
bahisleri platformu. **Çekirdek platform** (hesap, cüzdan, bonus/çevrim, KYC,
risk, admin paneli) temel üründür ve tek başına açılır. **In-house Games
(15 oyun), Sports Betting ve Casino Content ayrı ücretli eklentilerdir**;
çekirdeğe sonradan eklenir — tek kod tabanı, tek admin panel.
**Live Casino** (canlı krupiyeli masalar) planlanan gelecek bir güncellemedir,
bu sürümde yoktur.

Çoğu "casino script"i demo verisine sarılı boş bir kabuk satar; canlıya
almaya çalıştığınız an kırılır. VIP90.bet'un çekirdeği bunun tersi: cüzdan
defteri, bonus/çevrim motoru, risk ve uyumluluk araçları, tema editörü, canlı
sohbet, referans komisyonu — gerçek ve test edilmiş. Hangi özelliklerin henüz
olgunlaşmadığını gizlemiyoruz — bkz. [Yol Haritası](#yol-haritası) ve
[Bilinen Kısıtlar](docs/product/09-bilinen-kisitlar.md).

---

## Çok operatörlü platform (1.1.0–1.2.0)

Sürüm 1.1.0, birden çok bağımsız operatör için tek merkezi kurulum getirir. Her operatörün verisi, alan adı, callback'leri ve markası ayrıdır; Platform Sahipleri ayrı konsolu kullanır, partnerler ise atanmış yetenekleri içinde çalışır. Sürüm 1.2.0, günlük NGR verisini besleyen sağlayıcı ücret takvimlerini, ölçek eşikleri için kapasite ölçümünü ve operatöre göre PWA manifestini ekler. Mevcut tek operatörlü kurulumlar çalışmaya devam eder; yükseltmeden önce CHANGELOG notlarını okuyun. Ayrıntılar için [çok operatörlü kurulum kılavuzuna](docs/product/12-cok-operator.md) bakın.

## İçindekiler

- [Öne Çıkanlar](#öne-çıkanlar)
- [Çok operatörlü platform (1.1.0–1.2.0)](#çok-operatörlü-platform-110120)
- [Ekran Görüntüleri](#ekran-görüntüleri)
- [Neler Dahil](#neler-dahil)
- [Deneyin](#deneyin)
- [Modül Sistemi](#modül-sistemi)
- [Mimari ve Teknoloji Yığını](#mimari-ve-teknoloji-yığını)
- [Hızlı Başlangıç](#hızlı-başlangıç)
- [Güvenlik](#güvenlik)
- [Belgeler](#belgeler)
- [Yol Haritası](#yol-haritası)
- [Lisanslama](#lisanslama)
- [Yasal Uyarı](#yasal-uyarı)

---

## Öne Çıkanlar

| | |
|---|---|
| 🛠️ **Kapsamlı admin panel (çekirdek)** | Kullanıcılar, roller/izinler, canlı KPI+gelir grafikli analitik, tema/marka editörü, statik sayfa ve ana sayfa slider düzenleyicileri, modül aç/kapa, cüzdan (banka/kripto/Slikair), destek masası, oyuncu segmentasyonu, risk/uyumluluk, sistem sağlık izleme |
| 🏢 **Çok operatörlü işletim (1.1.0–1.2.0)** | Yalıtılmış operatörler ve doğrulanmış alan adları, Platform Sahibi konsolu, partner portalı ve kapsamlı grant'ler; NGR/ekstre, sağlayıcı ücret takvimleri, soket/event-loop/CPU ölçek sinyalleri |
| 💰 **Uçtan uca kripto ödeme (modül)** | USDT-TRC20 — HD cüzdan tabanlı yatırma takibi + hot wallet üzerinden otomatik/onaylı çekim, admin panelden işlem geçmişi, cüzdan imzasıyla Web3 girişi |
| 💳 **Slikair ödeme ağ geçidi (modül)** | Kart ve alternatif yöntemlerle para yatırma; iade ve chargeback bildirimleri doğrulanıp bakiyeye yansıtılır, chargeback'te hesap risk incelemesine alınır; yalnızca sandbox kimlikleriyle doğrulandı, canlı için Slikair KYB gerekir |
| 🪪 **Çift KYC sistemi (modül)** | Yerel belge inceleme (admin onay/red kuyruğu) veya Sumsub ile otomatik doğrulama — panelden seçilebilir |
| 👑 **VIP & gerçek zamanlı cashback** | Varsayılan 5 seviyeli VIP programı (Bronze–Diamond, panelden düzenlenir); her sonuçlanan bahis/rounddan sonra seviyeye göre anlık cashback bakiyeye işler |
| 🏆 **Turnuvalar (çekirdek)** | Her katılımla büyüyen ödül havuzlu casino ve spor turnuvaları (garanti tutar, katılım ücreti payı, katılım başına artış, isteğe bağlı üst sınır); yatırılan tutar, kazanılan tutar ya da kazanan oran ile puanlama; canlı sıralama, geri sayım, ana sayfada turnuva satırı (spor turnuvaları Bahis eklentisini gerektirir); ödüller admin panelinden tek tıkla ödenir, iptalde iade; simüle oyunculu demo modu |
| 🌍 **Çok dilli altyapı & PWA** | 8 dil sözlüğü (oyuncu ekranları 8 dilde çevrili; TR ve EN'de admin paneli de tam, diğer 6 dilde admin panelinin bir kısmı İngilizce) + global dil değiştirici, kurulabilir Progressive Web App, iOS Capacitor kabuğu |
| 🧩 **Modüler lisanslama** | Çekirdek her zaman açık; Bahis / Casino İçeriği / In-house Oyunlar / Kripto Ödeme / Slikair / KYC / SMS Gateway panelden yönetilir; ilk üçü ayrı ücretli eklentidir |
| ✉️ **E-posta ve SMS iletişimi** | Olaya bağlı sistem e-postaları ve SMS'leri, zamanlanmış kampanyalar, segment hedefleme ve gönderim günlükleri tek bir **İletişim** sayfasında; e-posta için Mailtrap Email API veya herhangi bir SMTP sağlayıcısı, SMS için Twilio |
| 💱 **Para birimi, marka, jurisdiction yöneticileri** | Settings altında Currencies / Brands / Jurisdictions sekmeleri; site tek bir görüntüleme para birimiyle çalışır, marka verisi izolasyonu uygulanmaz ([Bilinen Kısıtlar](docs/product/09-bilinen-kisitlar.md)) |
| 🚀 **Kurulum sihirbazı** | `docker compose up -d` sonrası tarayıcıdan `/install` (İngilizce/Türkçe) — ilk yönetici hesabı ve site ayarları; sunucunun açılması için önceden bir `.env` (JWT anahtarları, veritabanı) gerekir |
| 🎰 **15 in-house oyun (ücretli eklenti)** | Crash, Mines, Plinko, Dice, Limbo, Çılgın Çark (Crazy Wheel), Hi-Lo, Keno, Blackjack, Roulette, Baccarat, Video Poker, Dragon Tiger, Coin Flip ile King of Money slotu — hepsi HMAC-SHA256 **provably fair**, house edge her oyun için panelden ayarlanabilir (Çılgın Çark ve slot matematiği mühürlüdür) |
| ⚽ **Spor & Canlı Bahis (ücretli eklenti)** | 30 spor tanımı, canlı oran akışı, kupon (tekli/kombine), otomatik sonuçlandırma |
| 🃏 **Casino İçeriği (ücretli eklenti)** | Aggregator entegrasyonu ile slot ve masa oyunları — iGaming içerik sağlayıcısı entegrasyonu (bugün tek adaptör) |

## Ekran Görüntüleri

Çalışan bir örnekteki gerçek ekranlar (demo verisi, mockup değil). Admin paneli
ve oyuncu lobisi çekirdeğe ait; spor bahisleri ve in-house oyunu ücretli
eklentiler sağlar.

| | |
|---|---|
| **Admin — gelir paneli**<br>Canlı KPI'lar, GGR grafiği, gelir dağılımı, çevrimiçi sayacı | **Spor Bahisleri — maç öncesi oranlar**<br>1X2 ve alt/üst marketleri, etkinlik sayıları |
| <img src="assets/readme/admin.jpg" alt="Admin paneli gelir paneli, canlı KPI ve GGR grafikleri" width="470"> | <img src="assets/readme/sports.jpg" alt="Spor bahisleri oran listesi" width="470"> |
| **Oyuncu lobisi**<br>Sağlayıcı satırı, oyun ızgarası, son kazananlar, promosyonlar | **In-house Mines**<br>Canlı çarpan ile provably-fair tur |
| <img src="assets/readme/lobby.jpg" alt="Oyuncu casino lobisi, sağlayıcılar ve oyun ızgarası" width="470"> | <img src="assets/readme/mines.jpg" alt="Mines oyunu, provably-fair rozet" width="470"> |

## Neler Dahil

### 🧱 Çekirdek platform

- **Çok operatör katmanı (1.1.0–1.2.0):** merkezi Platform Sahibi konsolu, operatör başına ana makine/marka/callback atfı ve yalıtım, partner yetenekleri ve süreli grant'ler, NGR komisyon tanımları, sağlayıcı ücret takvimleri ve CSV ekstreleri. Kapasite örnekleyicisi ölçek sinyallerini kaydeder; PWA kurulum adı operatör markasını kullanır. Bkz. [çok operatörlü kılavuz](docs/product/12-cok-operator.md).

- Hesap, e-posta doğrulama, şifre sıfırlama; e-posta/şifre + Google/Telegram
  girişi + **Web3 cüzdan imzasıyla** kayıt/giriş.
- Cüzdan defteri (atomik, idempotent), kripto (USDT-TRC20) ve kart ödemeleri,
  bonus/çevrim (wagering) motoru, VIP programı, referans komisyonu.
- Admin: roller/izinler (RBAC), TOTP 2FA, denetim kaydı, risk motoru ve
  kuralları, uzlaşma (reconciliation) çerçevesi, sorumlu oyun kontrolleri,
  oyuncu segmentasyonu, ajan (reseller) sistemi, destek bileti sistemi,
  moderasyonlu canlı sohbet.
- Tema/marka/SEO ayarları, statik sayfalar, çok dilli arayüz.
- İletişim: düzenlenebilir sistem e-postası ve SMS şablonları, zamanlanmış
  kampanyalar ve otomasyonlar, gönderim günlükleri (e-posta Mailtrap veya SMTP,
  SMS Twilio).

### 💳 Ödeme ve KYC modülleri (çekirdekle birlikte gelir)

- **USDT-TRC20** kripto ödeme — HD cüzdan tabanlı yatırma takibi, hot wallet
  üzerinden çekim.
- **Slikair** kart/alternatif ödeme ağ geçidi (sandbox; canlı için KYB şart): doğrulanmış iade ve chargeback'ler yatırımı bakiyeden geri alır, chargeback hesabı incelemeye alır ve NGR'ye gerçek veri sağlar.

### 📊 Faturalama, NGR ve partnerler

- Platform Sahibi operatör ücret planını, sürümlü NGR tanımını ve sağlayıcı ücret takvimini tanımlar. Operatöre özel sağlayıcı takvimi platform varsayılanını ezer; zararlı sağlayıcı gününde oranlı ücret oluşmaz. Taslak partner ekstresi incelenir, kesilir, düzeltilebilir, iptal edilebilir ve CSV alınabilir.
- Partner portalı günlük toplam metrik verir; oyuncu kimliği içermez ve beşten az etkin oyuncuyu gizler. Partner grant'leri süreli, kapsamlı ve denetim kayıtlıdır.
- **KYC** — yerel belge inceleme (onay/red kuyruğu) veya **Sumsub**
  entegrasyonu, ikisinden biri panelden seçilir.

### 🎰 15 In-House Oyun (ücretli eklenti)

Hiçbir üçüncü taraf sözleşmesi gerektirmeyen, size ait oyun kütüphanesi:

**Crash · Mines · Plinko · Dice · Limbo · Çılgın Çark · Hi-Lo · Keno ·
Blackjack · Roulette · Baccarat · Video Poker · Dragon Tiger · Coin Flip ·
King of Money**

- Her round, round'dan **önce** taahhüt edilmiş (hash'i yayınlanmış) bir
  `serverSeed`'in HMAC-SHA256 türetiminden çıkar — oyuncunun
  değiştirebildiği `clientSeed` ve her turda artan `nonce` ile
  (**provably fair**). Oyunun üzerindeki **Fairness** paneli seed'i
  yeniler, eski seed'i açıklar ve geçmiş turları sunucuya güvenmeden
  tarayıcıda yeniden hesaplar.
- House edge ve bahis limitleri oyun bazında admin panelinden
  (**Products → In-house Games**) ayarlanır — tek bir soyut "RTP" alanı
  değil, her oyunun gerçek matematiğini oluşturan değişkenler doğrudan açılır.
  King of Money slotu istisnadır: matematiği mühürlü ve simülasyonla
  ölçülmüştür; yalnız bahis aralığı ve aç/kapat ayarlanır.
- Oyun arayüzü (`game-host`) ayrı bir uygulamadır, ayrı barındırılır; motor
  ana sunucu sürecine dahil olur.

### ⚽ Spor Bahisleri & Canlı Bahis (ücretli eklenti)

- 30 spor tanımı (futbol, basketbol, tenis, buz hokeyi, boks, rugby, kriket,
  motor sporları, satranç ve daha fazlası) için lig/ülke bazlı hiyerarşik
  listeleme; hangi kategorilerin gösterileceği **Products → Sportsbook →
  Categories** sekmesinden seçilir.
- Canlı ve yaklaşan etkinlikler ayrı akışlarda; etkinlik detay
  sayfasında market bazlı oran tablosu.
- Tekli / kombine kupon, otomatik sonuçlandırma motoru: bahis oynanır,
  etkinlik sonuçlanınca bakiye atomik bir işlemle kredilenir.
- Oran verisi VIP90'ın barındırdığı besleme servisinden
  (`https://feed.vip90.bet`) gelir; platform, geliştirici portalında
  (`https://developers.vip90.bet`) oluşturulan API anahtarıyla bağlanır.

### 🃏 Casino İçeriği (ücretli eklenti)

- Standart aggregator konektörü — slot ve masa oyunu kataloğunu platforma
  bağlar. Bugün tek bir iGaming içerik sağlayıcısı adaptörü var; ikinci bir
  sağlayıcı yeni bir adaptör yazmakla eklenir.
- Sağlayıcı bazlı filtreleme, favoriler, son oynananlar, arama; admin
  panelden popüler oyunlar ve bonus/freeround yönetimi (**Products → Casino
  Provider**).
- Canlı krupiyeli **Live Casino planlanan gelecek bir güncellemedir**, bu
  sürümde kodu yoktur.

### 🎉 Topluluk ve Elde Tutma Araçları

- Moderasyonlu canlı sohbet, "rain" bonus dağıtımı, oyuncular arası bahşiş.
- Canlı kazanç akışı (Son Kazananlar), favoriler, son oynananlar.
- Tek seviyeli referans linki ve komisyon sistemi — davet edilen kullanıcının
  ürettiği ev karının bir yüzdesi (varsayılan %10, panelden ayarlanır)
  doğrudan referans veren kullanıcıya ödenir.
- Yapılandırılabilir "çevrimiçi oyuncu" sosyal kanıt katmanı.
- **Turnuvalar**: ücretsiz ya da ücretli katılımlı, ödül havuzu büyüyen casino ve
  spor sıralamaları; oyuncular `/tournaments`'ta katılır, yerlerini canlı izler,
  süren turnuvaları ana sayfada görür. Katılım sorumlu oyun limitlerine uyar; her
  para hareketi (katılım, ödül, iade) tek bir defter işlemidir.

### 🎨 Marka ve Görsel Kimlik

- Canlı önizlemeli tema editörü ve 3 hazır tema, logo/favicon/font yükleme
  (**Personalization**).
- Form tabanlı statik sayfa ve ana sayfa slider düzenleyicileri (Hakkımızda,
  Kariyer, Basın, İletişim vb.); sürükle-bırak editör yoktur.

### 🛠️ Yönetim Paneli

Menü grupları: **Overview** (Dashboard, Analytics) · **Customers** (Users,
Agents, Segments, Tickets) · **Wallet** · **Compliance** (KYC, Risk,
Reconciliation, Responsible Gaming; Audit Log) · **Products** (Casino
Provider, In-house Games, Sportsbook) · **Engagement** (Promotions, VIP,
Tournaments, Communication, Chat) · **Platform** (Settings: General · Modules ·
Currencies · Jurisdictions · Brands · SEO; Personalization; Roles; System
Health & Logs) ·
**Demo & Simulation** (Demo Data, Bots).

## Deneyin

| | |
|---|---|
| **Canlı demo** | [app.VIP90.bet](https://app.VIP90.bet?utm_source=github&utm_medium=referral&utm_content=readme_hero&utm_campaign=vip90b2b_p1) — ücretsiz kayıt demosu: play-money bakiye, gerçek para yok; kayıt zorunludur. |
| **Kendi sunucunda** | `git clone` → `docker compose up -d` → `/install` sihirbazı (EN/TR). |
| **Ürün ve satış** | [vip90.bet](https://vip90.bet) — modüller, entegrasyon ve destek görüşmeleri. |

## Modül Sistemi

VIP90.bet'un çekirdeği (kullanıcı yönetimi, cüzdan, bonus/çevrim motoru,
referans komisyonu, KYC, risk, admin panel, i18n) satın alma sonrası **her
zaman açıktır** — bir modül değildir, eklentiler olmadan da tam çalışır.

Yedi modül admin panelinden (**Settings → Modules**) tek bir anahtarla
açılıp kapatılır; lisans sunucusu tanımlıysa lisans durumu da kontrol edilir
(`server/src/modules/registry.js`). Aynı ekranın sonundaki **Email Gateway**
kartı modül değildir, çekirdeğe aittir ve hep açıktır: e-posta sağlayıcısı
(Mailtrap Email API veya SMTP) orada ayarlanır.

| Modül | Sağlar | Nasıl gelir | Bağımlılık |
|---|---|---|---|
| **Bahis** (`betting`) | Oran akışı, kupon, otomatik sonuçlandırma | **Ücretli eklenti** (`server/src/premium/betting`) | Spor verisi sağlayıcısıyla sözleşme |
| **Casino İçeriği** (`casino-content`) | Slot/masa oyunları aggregator konektörü | **Ücretli eklenti** (`server/src/premium/igames`) | Aggregator sözleşmesi |
| **In-house Oyunlar** (`inhouse-games`) | 15 provably-fair oyun, ayrı bir oyun sunucusundan (JWT+origin korumalı) servis edilir | **Ücretli eklenti** (`server/src/premium/inhouse-provider`) | Yok — üçüncü taraf sözleşmesi gerekmez |
| **Crypto Ödeme Ağ Geçidi** (`crypto-payment`) | USDT-TRC20 yatırma/çekme | Çekirdekle birlikte | Yok |
| **Slikair Ödeme Ağ Geçidi** (`slikair-payment`) | Kart ve alternatif yöntemlerle yatırma | Çekirdekle birlikte; lisans kontrolünden muaf | Slikair merchant hesabı |
| **KYC Kimlik Doğrulama** (`kyc-verification`) | Yerel belge inceleme veya Sumsub | Çekirdekle birlikte | Sumsub seçilirse üçüncü taraf sözleşmesi |
| **SMS Gateway** (`sms-gateway`) | Sistem ve kampanya SMS'leri | Çekirdekle birlikte | Twilio hesabı |

Üç ücretli eklenti `server/src/premium/` altında **özel git alt modülleri**
olarak durur; çekirdek bunlar olmadan da açılır (opsiyonel dinamik import —
yoksa ilgili uçlar `503 MODULE_NOT_INSTALLED` döner). Bir modül kapalıyken
ilgili API uçları `MODULE_DISABLED` hatası döner — platformun geri kalanı
etkilenmeden çalışmaya devam eder. Eklentilerin kurulumu için
[Kurulum § Add-on modules](docs/product/01-kurulum.md#add-on-modules-in-house-games-sports-betting-casino-content).
**Live Casino planlanan gelecek güncellemedir**, henüz modül olarak yoktur.
Veri/içerik sağlayıcısı sözleşmesi platformdan ayrıdır: **kendi
sağlayıcınızı bağlayın** ya da başlangıç için yönlendirme isteyin.

## Mimari ve Teknoloji Yığını

```
client/    React 19 + Vite + Tailwind + Zustand — SPA, PWA, Capacitor (iOS)
server/    Node.js + Express + MongoDB (Mongoose) + Socket.IO
           JWT auth · Zod doğrulama · Helmet · rate limiting
installer/ Tarayıcı tabanlı kurulum sihirbazı (/install)
deploy/    Caddy ters vekil yapılandırması (Docker)
server/src/premium/   Ücretli eklentiler (özel git alt modülleri)
  inhouse-provider/   oyun motoru + game-host/ (ayrı React/Vite uygulaması)
  betting/            sonuçlandırma + oran beslemesi istemcisi + sync job'ları
  igames/             casino aggregator entegrasyonu
console/   Çok operatörlü kurulumlar için Platform Sahibi konsolu SPA'sı
```

`docker compose` yalnızca `mongo`, `app` ve `caddy` servislerini çalıştırır;
`game-host` Docker'da **yoktur** — ayrı kurulur
([Kurulum](docs/product/01-kurulum.md)). MongoDB tek düğümlü replica set
olarak çalışmalıdır (çoklu doküman transaction'ları kullanılır).

**Öne çıkan teknik kararlar:**

- **Gerçek zamanlı katman** Socket.IO üzerinden — bahis oranları,
  çevrimiçi oyuncu sayacı, canlı sohbet, kazanç akışı hepsi push
  tabanlı (polling yok).
- **Modül kapısı** (`moduleGate` middleware) her istekte lisans +
  panel anahtarı durumunu kontrol eder, tutarlı hata sözleşmesi sunar
  (`/api/igames` hariç — bu uçlar yalnızca sağlayıcı token'ına bakar).
- **Paylaşılan UI bileşenleri** — sayfa şablonları (`PageWithRail`,
  `HomeSidebar`) tek yerden yönetilir, kopyala-yapıştır drift riski yok.
- Otomatik test paketi: auth, bahis, çevrim, modül kapısı ve i18n
  kapsıyor (`npm test`).
- **Tenancy katmanı:** doğrulanmış ana makineden operatör çözümü, operatör kapsamlı veri erişimi, operatör başına callback atfı ve ayrı platform/partner API'leri.
- **Kapasite örnekleyicisi:** her 10 saniyede bağlı soketleri ve süreç CPU'sunu; her 15 dakikada soket p95, event-loop p99 ve CPU ortalamasını kaydeder.

## Hızlı Başlangıç

Tek operatörlü kurulumda aşağıdaki sihirbazı kullanın. Yeni merkezi çok operatörlü kurulumda sihirbazı kullanmayın: çok mod ortam değerlerini ayarlayın, migrations çalıştırın, ilk Platform Sahibini bootstrap edin ve operatörleri `/console` üzerinden sağlayın. Kesin [tek/çok mod kontrol listesi](docs/product/12-cok-operator.md#boş-veritabanından-yeni-merkezi-kurulum) kılavuzdadır.

### Docker ile (önerilen)

```bash
cp .env.docker.example .env     # DOMAIN, JWT_SECRET, JWT_REFRESH_SECRET, CLIENT_URL, SMTP...
docker compose up -d            # mongo + app + caddy
```

Ardından tarayıcıdan **`https://DOMAIN/install`** adresine gidin — ilk yönetici
hesabı ve site adı/para birimi tek sayfalık bir sihirbazla tamamlanır.
`.env` dosyasını önceden doldurmanız gerekir (JWT anahtarları olmadan oturum
açılamaz); sihirbaz yönetici hesabını, site adı/para birimini ve başlangıçta açık olacak Kripto/KYC modüllerini yazar (KYC varsayılan açık, Kripto kapalı).

### Elle kurulum

```bash
npm i && npm i --prefix server && npm i --prefix client   # çekirdek bağımlılıklar
cp server/.env.example server/.env                        # MONGODB_URI, JWT_*, CLIENT_URL doldurun
npm start                                                 # client build + server
```

`npm run install:all` eklenti dizinini (`game-host`) de kurar; eklenti yoksa
o adımı uyarıyla atlar. MongoDB replica set olmalıdır.
Sunucu ayaktayken **`/install`** adresine gidin.

Eklentileri (In-house Games, Sports Betting, Casino Content) kurmak için:
[docs/product/01-kurulum.md § Add-on modules](docs/product/01-kurulum.md#add-on-modules-in-house-games-sports-betting-casino-content).

### Geliştirme ortamı

```bash
npm run dev   # client + server
```

### Testler

```bash
npm test               # birim/entegrasyon testleri (server + client i18n/admin/utils); yerelde MongoDB ister
npm run test:network   # gerçek dış servislere giden testler (Slikair sandbox)
npm run test:e2e       # Playwright uçtan uca testleri
```

## Güvenlik

- HMAC-SHA256 **provably fair** round üretimi, oyuncu tarafında
  doğrulanabilir.
- JWT tabanlı oturum, gömülü/casino görünümleri için kapsamlı token'lar.
- `helmet`, `express-mongo-sanitize`, katmanlı `express-rate-limit` (sınırlar
  `server/src/middleware/rateLimit.js` içinde sabit, env ile ayarlanmaz).
- Admin için TOTP tabanlı 2FA; isteğe bağlı `ADMIN_ALLOWED_IPS` ile `/api/admin/*` IP/CIDR kısıtı ve Cloudflare Turnstile (ikisi de env tanımlanınca açılır, varsayılan kapalı).
- Çok modda personel 2FA zorunludur; operatöre ait koleksiyonlar tenancy katmanıyla zorlanır ve platform personeli süreli/denetimli yazma grant'i yoksa operatör rotalarında salt okunurdur.
- `kyc-verification` modülü açıkken oyuncu para çekimleri onaylı KYC ister (`KYC_REQUIRED`).
- Modül kapısı ile lisans/yetki sınırları API seviyesinde uygulanır.
- RBAC ile rol bazlı erişim kontrolü — tüm admin endpointleri izin
  doğrulaması yapar.
- Audit trail — tüm kritik admin işlemleri kaydedilir (oyuncu
  müdahaleleri, finansal işlemler, KYC kararları, modül değişiklikleri).
- Faturalama kayıtları ve NGR tanımları yasal saklama metaverisini taşır; çok modda denetim saklama alt sınırı beş yıldır.
- Sorumlu oyun kontrolleri — para yatırma/çekme/kayıp/çevrim limitleri,
  soğuma süreleri, kendi kendine hariç tutma, hesap kısıtlamaları.
- Canlı sohbet moderasyonu — yasaklama/susturma/mesaj silme işlemleri
  denetim izniyle kaydedilir.
- Finansal defter — tüm cüzdan işlemleri atomik, idempotent ve
  denetlenebilir.
- Görsel varlıkların kaynak ve lisans durumu kayıt altında; sağlayıcı
  logoları casino içerik aggregator'ının garantisiyle kullanılır.

## Belgeler

Operatörler için hazırlanan dokümantasyon [`docs/product/`](docs/product/README.md)
altında (İngilizce):

- [Kurulum](docs/product/01-kurulum.md) · [Yapılandırma](docs/product/02-yapilandirma.md)
- [Modül Sistemi](docs/product/03-modul-sistemi.md) · [API Referansı](docs/product/05-api-referansi.md)
- [SSS](docs/product/06-sss.md) · [Video Storyboard'ları](docs/product/07-video-storyboardlari.md)
- [Bilinen Kısıtlar](docs/product/09-bilinen-kisitlar.md) · [Bonus ve Çevrim](docs/product/10-bonus-ve-cevrim.md)
- [Admin Araçları — Aktivite Akışı, Demo Veri, Casino Ödülleri](docs/product/11-admin-araclari.md)
- [Çok Operatörlü Kurulum](docs/product/12-cok-operator.md)
- [Yeni Sağlayıcı Ekleme](docs/providers/adding-a-provider.md)

Çekirdekle gelen ödeme ve KYC entegrasyonları:
[Kripto Ödeme — TRC20 USDT](docs/providers/crypto-trc20.md) ·
[Yerel (Manuel) KYC](docs/providers/local-kyc.md) ·
[Sumsub KYC](docs/providers/sumsub-kyc.md) ·
[Slikair Ödemeleri](docs/providers/slikair.md).

Ücretli eklentilerin (In-house Games, Sports Betting, Casino Content) teknik
belgeleri ve oyun matematiği eklentilerle birlikte teslim edilir. Sürüm
geçmişi: [`CHANGELOG.md`](CHANGELOG.md).

## Yol Haritası

Platform aktif geliştirme altında. Aşağıdakiler, kod tabanında **eksik olan,
planlanan ya da şema/kısmi altyapısı bulunan ama uçtan uca çalışmayan**
özellikler — kod denetimiyle doğrulandı, gizlenmiyor. Tam ayrıntı ve kod
referansları için [Bilinen Kısıtlar](docs/product/09-bilinen-kisitlar.md):

- **Live Casino** — canlı krupiyeli masa/video oyunları planlanan gelecek
  güncellemedir; kodda `live-casino` modülü, bağlayıcı ve kapı yoktur.
- **Çok kademeli affiliate** — bugün yalnızca tek kademe var: davet edilen
  oyuncunun ürettiği kazancın bir yüzdesi doğrudan davet edene gider; alt
  davetler (2. kademe ve sonrası) henüz kazanç üretmez.
- **Operatör içinde marka verisi izolasyonu** — operatörler (kiracılar) 1.1.0'dan
  beri birbirinden yalıtılmıştır, ama bir operatörün markaları aynı veriyi
  paylaşır; çekirdek modellerde `brandId` yoktur.
- **Ölçüm sonrasında yatay ölçekleme (İP-10):** 1.2.0 kapasiteyi ölçer ve eşik uyarısı üretir; dağıtık ölçekleme denetleyicisi eklemez.
- **Casino round dışındaki sağlayıcı ücretleri:** ücret takvimleri bugün yalnız casino sağlayıcı GGR'sinden toplanır.
- **Slikair dışındaki chargeback kaynağı:** doğrulanmış chargeback alma bugün Slikair için uygulanmıştır.

## Lisanslama

Çekirdek platform [GNU Affero General Public License v3.0](LICENSE)
(`AGPL-3.0-only`) ile lisanslıdır ve herkese açık
[`vip90-bet-core`](https://github.com/AfiliKod/vip90-bet-core) deposunda yayımlanır.
AGPL gereği, çekirdeği değiştirip ağ üzerinden kullanıcılara sunan
operatör, değiştirilmiş kaynak kodunu bu kullanıcılara açmakla yükümlüdür.

VIP90'ın kendi ürün modülleri çekirdekle birlikte, AGPL 7. bölüm kapsamındaki
ek izinle ([`LICENSE-EXCEPTION.md`](LICENSE-EXCEPTION.md)) çalışır; çekirdeğin
kendisi ve her değiştirilmiş sürümü AGPL kalır.

In-house Games, Sports Betting ve Casino Content eklentileri ayrı, kapalı
kaynaklı ticari ürünlerdir; kendi private depolarında tutulur ve çekirdek
lisansından bağımsız olarak lisanslanır.

### Üçüncü taraf verisi

Coğrafi engellemenin isteğe bağlı GeoIP yedeği DB-IP'nin IP to Country Lite
veritabanını kullanabilir; her kurulum onu kendisi indirir
(`scripts/geoip-update.mjs`), bu depoda veritabanı yoktur. Lisansı
[CC BY 4.0](https://creativecommons.org/licenses/by/4.0/): **[IP geolocation by
DB-IP](https://db-ip.com)**. Bir DB-IP ülke veritabanı yüklü olduğunda CORE
istemcisi bu atfı site altbilgisinde ve yasal sayfalarda otomatik gösterir;
özel ön yüzler bu atfı kendileri göstermelidir.

Fiyatlandırma, destek süresi ve tedarik detayları için
[vip90.bet](https://vip90.bet) üzerinden satış ekibiyle iletişime geçin.

## Yasal Uyarı

**Bu yazılım bir araç setidir, işletme ruhsatı değildir.** Gerçek parayla bahis
veya şans oyunu sunmak ülkelerin çoğunda düzenlemeye tabidir ve genellikle
yetkili kurumdan önceden alınmış bir operatör lisansı gerektirir. Bu kodu
gerçek parayla, söz konusu lisans olmadan çalıştırmak — ya da yasak olan bir
ülkeden erişilebilir kılmak — o yerlerde yasadışıdır ve sorumluluğu bu
deponun yazarlarına değil, size aittir.

- Buradaki hiçbir şey hukuki tavsiye değildir. Gerçek para temas eden bir
  kurulum yapmadan önce hedef jurisdictions hakkında hukuki görüş alın ve
  ödeme sağlayıcılarının kendi şartlarını kontrol edin.
- Yerleşik sorumlu oyun kontrolleri (depozisyon/kayıp/bahis limitleri,
  cool-off, self-exclusion), KYC kancaları ve kayıt izleme birer
  **uygulama aracıdır**. Tek başlarına herhangi bir düzenleyici kurum
  gereksinimini karşıladığı iddia edilmez.
- Yaş sınırı: oyuncu arayüzü yetişkinler içindir (18+, veya operasyon
  yaptığınız yerdeki daha yüksek yasal yaş).
- Provably-fair tarafı, tur şeffaflığı için kriptografik bir taahhüt
  şemasıdır; **sertifika değildir**. Oyun adilliği ve RNG sertifikasyonu
  akredite bir test laboratuvarı gerektirir.
- Ekran görüntüleri yerel bir örnekte üretilmiş demo verisini gösterir; gerçek
  oyuncu, operatör veya ödeme sağlayıcısı verisi içermez.
- Bu yazılım dünya genelinde kullanılabilir; bir bahis servisini işletmenin
  yasal zemini, her operatörün kendi ülkesindeki yükümlülüğüdür. Burada hiçbir
  bahis lisansı iddia edilmez veya ima edilmez; hiçbir yerde kazanç, ikramiye
  veya ciro vaadi yapılmaz.
- **Türkiye'de bahis oynatma hizmeti yasal değildir; bu proje Türkiye'de
  işletilmek üzere pazarlanmaz, satılmaz veya desteklenmez.** Türkçe arayüz ve
  bu Türkçe belge, yazılımı denetleyecek geliştiriciler içindir — Türkiye
  pazarına bir teklif değildir.

Kendi ürününüzü geliştirmek/test etmek ya da gerekli izinleri almış bir
operasyonu çalıştırmak için kullanın.

---

<sub>Node.js · Express · React · MongoDB · Socket.IO ile geliştirildi.</sub>
