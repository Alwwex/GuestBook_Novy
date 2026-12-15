<div align="center"> eee

<img src="docs/screenshots/icon.ico" alt="GuestBook" width="120">

# GuestBook

**Elektronická kniha návštěv pro recepci** — dotykový kiosek, podpisový tablet Wacom a webová správa v jedné aplikaci.

![Platform](https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux%20%7C%20Pi%20OS-00205B)
![Electron](https://img.shields.io/badge/Electron-42-47848F)
![Node](https://img.shields.io/badge/Node.js-18%2B-339933)
![MySQL](https://img.shields.io/badge/MySQL%20%2F%20MariaDB%20%2F%20MSSQL-8%2B-4479A1)

[Instalace](#instalace) · [Sestavení zdrojového kódu](#sestavení-ze-zdrojáků) · [Konfigurace](#konfigurace) · [Webová správa](#webová-správa)

</div>

---

![Kiosek – úvodní obrazovka](docs/screenshots/kiosek-uvod.png)

Návštěvník přijde na recepci, na dotykové obrazovce se zaregistruje (nebo se vyhledá, pokud už tu někdy byl), projde si bezpečnostní pokyny firmy a podepíše se — prstem na obrazovce, nebo na podpisovém tabletu Wacom. Recepce a správce mají k dispozici webovou administraci: vidí, kdo je zrovna v budově, exportují docházku, upravují pokyny a vzhled kiosku, a v případě potřeby se dostanou přímo k databázi.

## Obsah

- [Hlavní funkce](#hlavní-funkce)
- [Screenshoty](#screenshoty)
- [Architektura](#architektura)
  - [Role zařízení](#role-zařízení)
  - [Jak spolu části komunikují](#jak-spolu-části-komunikují)
- [Instalace](#instalace)
  - [Instalační průvodce krok za krokem](#instalační-průvodce-krok-za-krokem)
- [Sestavení zdrojového kódu](#sestavení-zdrojového-kódu)
  - [Prerekvizity](#prerekvizity)
  - [Spuštění ve vývojovém režimu](#spuštění-ve-vývojovém-režimu)
  - [Build instalátorů](#build-instalátorů)
- [Konfigurace](#konfigurace)
  - [Kde konfigurace leží](#kde-konfigurace-leží)
  - [app.env — nastavení kiosku](#appenv--nastavení-kiosku)
  - [server.env — nastavení serveru](#serverenv--nastavení-serveru)
  - [Ukázkové konfigurace pro každou roli](#ukázkové-konfigurace-pro-každou-roli)
- [Databáze](#databáze)
- [Webová správa](#webová-správa)
- [Podpisy a šifrování FSS](#podpisy-a-šifrování-fss)
- [Zabezpečení](#zabezpečení)
- [Nasazení na Raspberry Pi](#nasazení-na-raspberry-pi)
- [Struktura projektu](#struktura-projektu)

## Hlavní funkce

- **Registrace návštěvníků** — jméno, e-mail, telefon a firma přes dotykový formulář. Systém hlídá duplicity: pokud e-mail nebo telefon už v databázi existuje, kiosek návštěvníka navede na variantu „Už jsem u vás byl(a)", kde se jen vyhledá podle jména.
- **Bezpečnostní pokyny** — libovolný počet stran, kterými návštěvník před podpisem prolistuje. Strany jsou buď textové (píšou se přímo ve správě), nebo naimportované z PDF. PDF strany jdou na kiosku přiblížit tlačítky **− / +** (100–250 %).
- **Podpis** — prstem přímo na obrazovce kiosku, nebo perem na tabletu Wacom. Tablet zároveň ukazuje návštěvníkovi výzvu k podpisu. S platnou licencí Wacom Signature SDK se podpis ukládá i jako **šifrovaný FSS soubor** s biometrickými daty tahu (tlak, rychlost, čas ...).
- **Docházka** — každý příchod a odchod se zaznamenává s časem a podpisem. Ve správě je vidět kompletní historie s exportem do CSV a náhledy podpisů.
- **Webová správa** — běží přímo na API serveru, přistupuje se k ní prohlížečem odkudkoli ze sítě. Podrobně v sekci [Webová správa](#webová-správa).
- **Jednotný vzhled** — logo, firemní barvy a texty se nastaví jednou (v průvodci nebo ve správě) a platí pro kiosek i administraci. Změna provedená ve správě se na běžícím kiosku projeví do několika sekund, bez restartu.
- **Vícejazyčný kiosek** — návštěvník si jazyk přepne sám na úvodní obrazovce.
- **Notifikace o provozu** — výpadky databáze, tabletu i nová adresa správy se vždy vypíší do konzole serveru, volitelně navíc do Microsoft Teams kanálu nebo na vlastní podepsaný webhook (HMAC).

## Screenshoty

| Kiosek | Správa |
|---|---|
| ![Registrační formulář](docs/screenshots/kiosek-formular.png) | ![Správa – přehled](docs/screenshots/sprava-prehled.png) |
| ![Bezpečnostní pokyny s PDF stranou](docs/screenshots/kiosek-pokyny.png) | ![Správa – pokyny s náhledem kiosku](docs/screenshots/sprava-pokyny.png) |
| ![Podpis na obrazovce](docs/screenshots/kiosek-podpis.png) | ![Správa – docházka](docs/screenshots/sprava-dochazka.png) |
| ![Instalační průvodce](docs/screenshots/pruvodce.png) | ![Správa – vzhled](docs/screenshots/sprava-vzhled.png) |


## Architektura

Repozitář obsahuje dvě části, které se distribuují jako jedna aplikace:

| Část | Technologie | K čemu je |
|---|---|---|
| **App_ELek** | Electron 42 | Obrazovka kiosku, instalační průvodce, okno nastavení, tray ikona. Umí sama spustit a hlídat API server jako podproces. |
| **API_Server** | Node.js + Express + mysql2 (nebo Microsoft SQL Server) | REST API pro kiosky, práce s databází, šifrování FSS podpisů. Dá se provozovat i samostatně bez Electronu. |

Při buildu instalátoru se `API_Server` přibalí do Electronu jako *extra resource*, takže koncový uživatel instaluje jediný soubor.

### Role zařízení

Roli vybíráte v instalačním průvodci při prvním spuštění; kdykoli později jde změnit přes `npm run pruvodce`.

| Role | Co na zařízení běží | Typické použití |
|---|---|---|
| **Kiosek + server** | Electron kiosek + lokální API server + (volitelně) lokální MariaDB | Jeden počítač na recepci, nejjednodušší nasazení |
| **Jen kiosek** | Pouze Electron kiosek, připojuje se na server po síti | Raspberry Pi s dotykovou obrazovkou na recepci, server jinde |
| **Jen server** | Pouze API server + webová správa (bez okna kiosku) | Firemní server / virtuál, obsluhuje jeden i více kiosků |

### Jak spolu části komunikují

```mermaid
flowchart LR
    subgraph Recepce
        K[Kiosek<br>Electron, fullscreen]
        W[Tablet Wacom]
    end
    subgraph Server
        A[API server<br>Express, port 3000]
        S[Webová správa<br>vlastní port 8889<br>rotující adresa /sprava_xxxxxxxx]
    end
    D[(MySQL / MariaDB / MSSQL)]
    B[Prohlížeč<br>recepce / správce]

    W -- Signature SDK --> K
    K -- "REST + X-API-Key" --> A
    B -- "heslo správy" --> S
    S -. sdílené DB spojení .- A
    A -- databázový pool --> D
```

- Kiosek se serverem mluví přes REST API a autentizuje se hlavičkou `X-API-Key`. Klíč musí být na obou stranách stejný — průvodce ho generuje a synchronizuje sám.
- Webová správa běží jako **samostatný listener na vlastním portu** (`ADMIN_PORT`, výchozí `8889`) — podobně jako phpMyAdmin v aaPanelu. API port cesty správy vůbec neobsluhuje a naopak, takže jde port správy klidně zavřít firewallem jen pro vnitřní síť, aniž by to omezilo kiosky.
- Správa se autentizuje heslem (`ADMIN_HESLO`); po přihlášení dostane prohlížeč token, který se posílá v hlavičce `X-Admin-Token`.
- Server drží databázový pool a všechny dotazy parametrizuje.
- Adresa správy **rotuje** (viz [Zabezpečení](#zabezpečení)) — kiosek si aktuální cestu vyžádá přes `/api/sprava-adresa` svým API klíčem, takže tlačítko „Správa" v aplikaci funguje vždy.

## Instalace

Hotové instalátory jsou v [Releases](../../releases):

| Platforma | Soubor | Poznámka |
|---|---|---|
| Windows 10/11 x64 | `GuestBook-<verze>-win-x64-setup.exe` | Instalátor v češtině s licenční smlouvou, volbou instalační složky a zástupcem na ploše |
| macOS 12+ Apple Silicon | `GuestBook-<verze>-mac-arm64.dmg` | Otevřít, přetáhnout GuestBook do složky Aplikace |
| macOS 12+ Intel | `GuestBook-<verze>-mac-x64.dmg` | Stejně jako u Apple Silicon |
| Linux x64 / ARM64 | `GuestBook-<verze>-linux-<arch>.AppImage` | Spustitelný bez instalace: `chmod +x` a spustit |
| Debian / Ubuntu / Raspberry Pi OS | `GuestBook-<verze>-linux-<arch>.deb` | `sudo apt install ./GuestBook-<verze>-linux-arm64.deb` |

Pokud macOS při prvním spuštění hlásí, že aplikaci nelze ověřit (build bez notarizace, viz [Podpis a notarizace pro macOS](#podpis-a-notarizace-pro-macos)), otevřete ji pravým tlačítkem → **Otevřít**, případně v **Nastavení systému → Soukromí a zabezpečení → Přesto otevřít**.

Po instalaci aplikaci spusťte — při prvním startu se automaticky otevře instalační průvodce.

### Instalační průvodce krok za krokem

Průvodce provede kompletním nastavením; nic se needituje ručně. Kroky se liší podle zvolené role (u role *jen server* se přeskakuje krok vzhledu):

1. **Role zařízení** — kiosek + server / jen kiosek / jen server (viz [Role zařízení](#role-zařízení)).
2. **Databáze** — buď MySQL/MariaDB (výchozí), nebo existující Microsoft SQL Server:
   - **MySQL/MariaDB**: připojit se k existujícímu serveru (průvodce otestuje spojení a vypíše dostupné databáze), na Windows nechat průvodce **stáhnout a rozjet portable MariaDB** (11.4) přímo do datové složky aplikace bez instalace a bez administrátorských práv, nebo založit novou databázi — průvodce sám vytvoří schéma (tabulky `navstevnici`, `dochazka`, `pravidla`).
   - **Microsoft SQL Server**: připojení k existující databázi přes connection string a názvy tří tabulek — do obsahu ani schématu se nezasahuje, průvodce jen ověří spojení a existenci tabulek (bez zápisu). Podrobně v sekci [Databáze](#databáze).
3. **Zabezpečení** — heslo do webové správy a port, na kterém správa poběží (výchozí `8889`). API klíč mezi kioskem a serverem se generuje a rozkopíruje automaticky.
4. **Wacom** *(volitelné)* — licence Signature SDK pro šifrované FSS podpisy. Bez ní vše funguje, podpis se ale ukládá jen jako obrázek.
5. **SSH přístup** *(role server, volitelné)* — aby se šlo z kiosku dostat na server terminálem: průvodce ověří, jestli SSH server běží, případně ho jedním tlačítkem zapne (na Windows včetně vyvolání UAC dialogu pro práva správce) a nahraje veřejný klíč kiosku.
6. **Firma a vzhled** *(role s kioskem)* — název firmy, logo, firemní barvy, texty na tabletu. Vše se propíše na kiosek i do správy.
7. **Microsoft Teams** *(volitelné)* — webhook (přes Teams Workflows) pro hlášení výpadků a nové adresy správy. Hlášení se vždy vypisují i do konzole serveru, Teams je jen navíc.
8. **Souhrn** — kontrola a zápis konfigurace, spuštění v cílové roli.

## Sestavení zdrojového kódu

### Prerekvizity

- **Node.js 18 nebo novější** — potřeba jen pro vývoj a build; hotový instalátor si nese vlastní Electron runtime a uživatel Node nepotřebuje. Ověřte `node --version`.
- **npm** — instaluje se s Node.js.
- **MySQL 8+ nebo MariaDB 10.6+** — kamkoli dosáhnete po síti; pro lokální vývoj stačí `docker run -e MYSQL_ROOT_PASSWORD=devheslo -p 3306:3306 mariadb:11`.
- **Přístup k npm registru Wacomu** — balíček `@wacom/signature-sdk` **není na veřejném npm**; bez nastavení registru skončí `npm install` v `App_ELek` chybou `404 Not Found`. Postup níže.
- **Wacom Signature SDK licence** *(volitelné)* — klíč a secret pro `@wacom/signature-sdk`; bez nich se přeskočí FSS a podpisy fungují jen jako obrázek z canvasu. Pozor, licence je jiná věc než přístup k registru — registr je potřeba vždy už při instalaci závislostí, licence až za běhu pro FSS.

#### Přístup k npm registru Wacomu

SDK se stahuje z privátního registru `npm.wacom.com`. Repozitář proto obsahuje soubor `App_ELek/.npmrc`, který scope `@wacom` na tento registr přesměruje:

```ini
@wacom:registry=https://npm.wacom.com/node-modules/
```

Pokud registr vrátí `401 Unauthorized` nebo `403 Forbidden`, vyžaduje navíc autentizační token vázaný na vývojářský účet Wacomu:

1. Zaregistrujte se (zdarma) na [developer.wacom.com](https://developer.wacom.com) a přihlaste se do [Developer Dashboardu](https://developer.wacom.com/developer-dashboard).
2. V dashboardu u *Signature SDK for JavaScript* najdete návod, který vám vygeneruje hotový `.npmrc` — obsahuje řádek s registrem a řádek s tokenem ve tvaru:
   ```ini
   //npm.wacom.com/node-modules/:_authToken=VÁŠ_TOKEN
   ```
3. Řádek s tokenem doplňte do `App_ELek/.npmrc` a spusťte `npm install` znovu.


Podporované buildovací platformy: macOS (jediná, na které jde postavit `.dmg`), Windows 10/11 a Linux (x64 i ARM64 pro Raspberry Pi). Instalátory pro Windows a Linux stavějte na jejich vlastní platformě (nebo v CI).

### Spuštění ve vývojovém režimu

```bash
git clone <url-tohoto-repozitáře> guestbook && cd guestbook

# závislosti serveru
cd API_Server
npm install

# závislosti aplikace (vyžaduje přístup k registru Wacomu – viz Prerekvizity)
cd ../App_ELek
npm install

npm start                  # normální start; při prvním spuštění otevře průvodce
npm run kiosek             # kiosek (v běžící aplikaci ho přenese do popředí)
npm run nastaveni          # místní nastavení kiosku
npm run sprava             # okno webové správy
npm run pruvodce           # vynutí průvodce (např. změna role)
npm run diagnostika        # diagnostika kiosku a test tabletu
npm run debug              # aplikace + debug konzole (živý log, stav systému, export pro podporu)
npm run vyvoj              # jako debug, navíc DevTools ve všech oknech
npm run server             # jen API server a správa, bez oken
npm run pomoc              # přehled příkazů a klávesových zkratek
npm run nastaveni -- --devtools   # DevTools k libovolnému příkazu
```

Když už aplikace běží, příkaz se předá běžící instanci a jen otevře požadované okno. V oknech aplikace fungují zkratky Ctrl+Shift+D (debug konzole), Ctrl+Shift+T (diagnostika kiosku), Ctrl+Shift+A (nastavení) a Ctrl+Shift+S (správa); na kiosku si D a T vyžádají servisní PIN. Logy jsou v `<data aplikace>/logs/`.

Ve vývoji spouští Electron server ze sousední složky `../API_Server` (v zabaleném stavu z `resources/API_Server`). Server jde pustit i samostatně, bez Electronu:

```bash
cd API_Server
# server čte .env vedle server.js, nebo cestu z proměnné SERVER_ENV_PATH
SERVER_ENV_PATH=~/.config/guestbook/server.env node server.js
```

Server při startu validuje konfiguraci a odmítne nastartovat bez platného `API_KEY` (min. 16 znaků) a `FSS_ENCRYPTION_KEY` (64 hex znaků).

### Build instalátorů

```bash
cd App_ELek
npm run dist:mac           # macOS: dist/GuestBook-<verze>-mac-arm64.dmg a …-mac-x64.dmg
npm run dist:win           # Windows: dist/GuestBook-<verze>-win-x64-setup.exe
npm run dist:linux         # Linux: dist/GuestBook-<verze>-linux-{x86_64,arm64}.AppImage + .deb
npm run dist               # build pro aktuální platformu
npm run grafika            # znovu vygeneruje ikony a grafiku instalátorů (scripts/grafika.js)
```

Každý `dist:*` nejdřív doinstaluje produkční závislosti serveru (`npm --prefix ../API_Server install --omit=dev`) a pak spustí `scripts/dist.js`, který volá electron-builder a na macOS sám zvolí způsob podpisu (viz níže). Výsledky jsou ve složce `App_ELek/dist/`.

Co se do balíčku dostane, řídí sekce `build` v `App_ELek/package.json`:

- `files` — všechno ze složky `App_ELek` kromě `build/`, `scripts/`, `dist/` a citlivých souborů; z `build/` jen `ikona.png` pro ikonu u hodin,
- `extraResources` — `API_Server` jako `resources/API_Server` (bez vlastních `node_modules`: zabalený server bere moduly z aplikace přes `NODE_PATH`, proto musí mít `App_ELek/package.json` mezi závislostmi i všechny balíčky serveru – `scripts/dist.js` to před buildem zkontroluje a případně build zastaví),
- citlivé věci se do instalátoru **nikdy nebalí**: `.env` a `*.env`, `.npmrc`, logy, `signatures/`, `*.fss`, `admin_runtime/`, `admin_rotace.json`, lokální databáze `*.db` / `*.sqlite`. Konfigurace vzniká až u zákazníka v datové složce aplikace.

Aby byl instalátor co nejmenší, balí se jen jazyky Chromia `cs`, `en` a `de`, z `node_modules` se vynechávají zdrojové mapy, typové definice, prohlížečové a ESM varianty balíčků Azure (server je nepotřebuje) a z Wacom SDK vše kromě `dist/signature-sdk.cjs` a hlavní licence. Obraz disku pro macOS je komprimovaný formátem ULFO (LZFSE) a má kolem 115 MB.

Obsah hotového balíčku jde zkontrolovat:

```bash
npx asar list "dist/mac-arm64/GuestBook.app/Contents/Resources/app.asar"
ls "dist/mac-arm64/GuestBook.app/Contents/Resources/API_Server"
```

Grafika instalátorů leží v `App_ELek/build/` a generuje ji `npm run grafika` z jednoho zdroje (SVG v `scripts/grafika.js`, písmo Funnel Display z `www/fonts`) — bez dalších závislostí, vykresluje ji přímo Electron:

| Soubor | Použití |
|---|---|
| `icon.icns`, `icon-mac.png` | ikona aplikace na macOS (1024 px, mřížka a stín podle macOS) |
| `icon.ico` | ikona pro Windows, instalátor i odinstalátor (16–256 px) |
| `icon.png`, `icons/*.png` | ikona 1024 px a sada pro Linux (16–512 px) |
| `ikona.png` | ikona u hodin (tray) |
| `dmg-pozadi.png`, `@2x`, `.tiff` | pozadí okna obrazu disku na macOS (660 × 420, Retina) |
| `instalator-panel.bmp`, `instalator-hlavicka.bmp` | boční panel (164 × 314) a hlavička (150 × 57) instalátoru pro Windows, 24bit BMP |
| `licence.txt` | licenční smlouva, kterou instalátor pro Windows zobrazí před instalací |
| `entitlements.mac.plist` | oprávnění pro hardened runtime na macOS |

#### macOS

- Cíl: `dmg`, zvlášť pro **arm64** (Apple Silicon) a **x64** (Intel). ZIP (např. pro automatické aktualizace) jde doplnit jako další cíl v `build.mac.target`. Univerzální balíček záměrně nestavíme – byl by dvojnásobně velký a slučování obou architektur je zbytečný zdroj chyb.
- Kategorie `public.app-category.business`, minimálně macOS 12, hardened runtime, oprávnění v `build/entitlements.mac.plist`.
- Server běží v zabalené aplikaci jako podproces téhož spustitelného souboru (`ELECTRON_RUN_AS_NODE=1`) ze složky `GuestBook.app/Contents/Resources/API_Server`.
- Data aplikace: `~/Library/Application Support/guestbook/`.

#### Podpis a notarizace pro macOS

`scripts/dist.js` se rozhoduje podle proměnných prostředí:

| Situace | Co se stane |
|---|---|
| bez certifikátu | aplikace dostane **ad-hoc podpis** (`identity: "-"`), notarizace se přeskočí. Funguje na Macu, kde vznikla; jinde ji Gatekeeper napoprvé zablokuje (otevřít pravým tlačítkem). |
| `CSC_LINK` + `CSC_KEY_PASSWORD` (nebo certifikát v klíčence a `CSC_NAME`) | podpis certifikátem **Developer ID Application** |
| navíc `APPLE_ID` + `APPLE_APP_SPECIFIC_PASSWORD` + `APPLE_TEAM_ID` | podpis + **notarizace** u Applu (stačí i `APPLE_API_KEY` + `APPLE_API_KEY_ID` + `APPLE_API_ISSUER`, nebo `APPLE_KEYCHAIN_PROFILE`) |

```bash
export CSC_LINK=~/certifikaty/developer-id.p12      # nebo base64 obsah .p12
export CSC_KEY_PASSWORD='heslo-k-p12'
export APPLE_ID='vyvojar@firma.cz'
export APPLE_APP_SPECIFIC_PASSWORD='xxxx-xxxx-xxxx-xxxx'   # appleid.apple.com → Hesla pro aplikace
export APPLE_TEAM_ID='ABCDE12345'
npm run dist:mac
```

Certifikát ani hesla nikdy nepatří do repozitáře – nastavte je jen v prostředí buildu (CI secrets). S certifikátem Developer ID jde z `build/entitlements.mac.plist` vynechat `com.apple.security.cs.disable-library-validation`; ad-hoc podpis ho potřebuje.

#### Windows

- NSIS instalátor v češtině: licenční smlouva (`build/licence.txt`), volba instalační složky, zástupci na ploše a v nabídce Start, vlastní boční panel, hlavička a ikony.
- Při odinstalaci se instalátor zeptá, zda smazat i data aplikace (`build/installer.nsh`).
- Stavějte na Windows nebo v CI; podepsání `.exe` certifikátem přes `WIN_CSC_LINK` a `WIN_CSC_KEY_PASSWORD`.

#### Linux

- `AppImage` a `deb` pro **x64** i **arm64** (Raspberry Pi OS 64bit), ikony 16–512 px, záznam v nabídce aplikací (kategorie Office, české názvy a klíčová slova).
- Stavějte na Linuxu (nebo v CI); `arm64` balíčky jdou postavit i na x64 stroji.

#### Datová složka pro testy a přenosné nasazení

Proměnná prostředí `GUESTBOOK_DATA_DIR` nebo přepínač `--data-dir=<cesta>` přesměruje celou datovou složku aplikace (konfigurace, logy, podpisy, databáze). Hodí se pro testy zabalené aplikace vedle skutečné instalace a pro přenosné nasazení třeba z USB disku:

```bash
GUESTBOOK_DATA_DIR=/tmp/guestbook-test "/Applications/GuestBook.app/Contents/MacOS/GuestBook"
GuestBook.exe --data-dir=D:\GuestBook-data
```

Každá datová složka je samostatná instance – vlastní konfigurace, porty i zámek proti dvojímu spuštění.

## Konfigurace

### Kde konfigurace leží

Průvodce zapisuje konfiguraci do **datové složky aplikace** (Electron `userData`) — díky tomu přežije reinstalaci i update:

| OS | Cesta |
|---|---|
| Windows | `%APPDATA%\guestbook\` |
| macOS | `~/Library/Application Support/guestbook/` |
| Linux | `~/.config/guestbook/` |

Jinou složku jde zvolit proměnnou `GUESTBOOK_DATA_DIR` nebo přepínačem `--data-dir=` (viz [Datová složka pro testy a přenosné nasazení](#datová-složka-pro-testy-a-přenosné-nasazení)).

Uvnitř najdete `app.env` (kiosek), `server.env` (server), `theme.json` (vzhled) a případně `mariadb/` + `mariadb-data/` (portable databáze z průvodce).

### `app.env` — nastavení kiosku

| Klíč | Výchozí | Význam |
|---|---|---|
| `REZIM` | *(prázdné)* | `server` = zařízení běží jen jako server bez okna kiosku. Cokoli jiného = kiosek. |
| `SPUSTIT_SERVER` | `0` | `1` = Electron při startu spustí a hlídá lokální API server jako podproces. |
| `API_HOST` | `127.0.0.1` | Adresa API serveru, pokud běží jinde v síti. Při `SPUSTIT_SERVER=1` se ignoruje a vynutí se localhost. |
| `PORT` | `3000` | Port API serveru. |
| `API_KEY` | *(generuje průvodce)* | Sdílený klíč kiosek ↔ server, min. 16 znaků. Aplikace ho při startu sama synchronizuje s lokálním serverem, pokud se liší. |
| `WACOM_LICENCE_KEY` | *(prázdné)* | Licenční klíč Wacom Signature SDK. |
| `WACOM_LICENCE_SECRET` | *(prázdné)* | Licenční secret.  |

### `server.env` — nastavení serveru

| Klíč | Výchozí | Význam |
|---|---|---|
| `PORT` | `3000` | Port, na kterém poslouchá API pro kiosky. |
| `HOST` | `127.0.0.1` | Bind adresa. Pro přístup ze sítě nastavte `0.0.0.0`. |
| `ADMIN_PORT` | `8889` | Port, na kterém běží webová správa — **samostatný listener**, nezávislý na `PORT`. |
| `API_KEY` | **povinné** | Musí odpovídat klíči kiosků. Min. 16 znaků, jinak server nenastartuje. |
| `FSS_ENCRYPTION_KEY` | **povinné** | 64 hex znaků (32 bajtů) pro AES šifrování FSS podpisů. Vygenerujte: `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`. **Zálohujte ho** — bez něj jsou uložené FSS podpisy nečitelné. |
| `DB_TYP` | `mysql` | `mysql` (výchozí, MySQL/MariaDB) nebo `mssql` (existující Microsoft SQL Server). |
| `DB_HOST` | `127.0.0.1` | Adresa databáze (MySQL/MariaDB i MSSQL bez connection stringu). |
| `DB_PORT` | `3306` | Port databáze. |
| `DB_USER` | `root` | Databázový uživatel. |
| `DB_PASSWORD` | *(prázdné)* | Heslo. |
| `DB_NAME` | `evidence_navstev` | Název databáze. |
| `DB_CONNECTION_STRING` | *(prázdné)* | Jen pro `DB_TYP=mssql`: celý connection string k SQL Serveru místo jednotlivých `DB_*` klíčů. |
| `DB_TABULKA_NAVSTEVNICI` | `TabEnNavstevnici` | Jen pro `DB_TYP=mssql`: název tabulky návštěvníků v existující databázi. |
| `DB_TABULKA_DOCHAZKA` | `TabEnDochazka` | Jen pro `DB_TYP=mssql`: název tabulky docházky. |
| `DB_TABULKA_PRAVIDLA` | `TabEnPravidla` | Jen pro `DB_TYP=mssql`: název tabulky pravidel. |
| `ADMIN_HESLO` | *(generuje se)* | Heslo do webové správy. Když chybí, server si při startu vygeneruje náhodné, **zapíše ho do `server.env`** a vypíše do konzole. |
| `ADMIN_PATH` | `/sprava` | Základ adresy správy; k němu se přidává rotující náhodný přípona. |
| `ADMIN_ENABLED` | `1` | `0` = webová správa se vůbec nespustí (server pak slouží jen kioskům). |
| `ADMIN_POVOLENE_IP` | *(prázdné)* | Čárkami oddělený seznam IP adres, které smí do správy. Prázdné = bez omezení. |
| `LAN_ONLY` | `0` | `1` = server přijímá požadavky jen z privátních rozsahů (192.168.x.x, 10.x.x.x, …). Doporučeno, pokud stroj kouká do internetu. |
| `OZNAMENI_KANAL` | `none` | Kam navíc posílat hlášení o provozu (výpadky, nová adresa správy) — `none` (jen konzole), `teams`, nebo `webhook`. |
| `OZNAMENI_TEAMS_URL` | *(prázdné)* | Webhook z Microsoft Teams (Workflows) pro `OZNAMENI_KANAL=teams`. |
| `OZNAMENI_WEBHOOK_URL` | *(prázdné)* | Vlastní webhook pro `OZNAMENI_KANAL=webhook` — POST s JSON tělem a HMAC podpisem. |
| `OZNAMENI_WEBHOOK_TAJEMSTVI` | *(prázdné)* | Sdílený klíč pro podpis vlastního webhooku (`X-Guestbook-Signature`). |

### Ukázkové konfigurace pro každou roli

**Kiosek + server na jednom počítači** (výchozí instalace):

```ini
# app.env
SPUSTIT_SERVER=1
PORT=3000
API_KEY=vygenerovany-32znakovy-klic-abc123
```
```ini
# server.env
PORT=3000
HOST=0.0.0.0
API_KEY=vygenerovany-32znakovy-klic-abc123
FSS_ENCRYPTION_KEY=64hexznaku...
DB_HOST=127.0.0.1
DB_NAME=evidence_navstev
DB_USER=guestbook
DB_PASSWORD=silne-heslo
LAN_ONLY=1
```

**Jen kiosek** (např. Raspberry Pi, server je na `192.168.1.10`):

```ini
# app.env
API_HOST=192.168.1.10
PORT=3000
API_KEY=stejny-klic-jako-na-serveru
WACOM_LICENCE_KEY=...
WACOM_LICENCE_SECRET=...
```

**Jen server:**

```ini
# app.env
REZIM=server
```
```ini
# server.env  – stejné jako výše, HOST=0.0.0.0 aby na něj kiosky dosáhly
```

## Databáze

Podporovány jsou dvě varianty (`DB_TYP` v `server.env`):

- **MySQL / MariaDB** (výchozí) — schéma zakládá instalační průvodce (`CREATE DATABASE` + tři tabulky, kódování `utf8mb4_czech_ci`).
- **Microsoft SQL Server** (`DB_TYP=mssql`) — připojení k existující databázi s vlastními tabulkami (typicky `TabEnNavstevnici`/`TabEnDochazka`/`TabEnPravidla`, názvy nastavitelné). Server do jejího schématu nijak nezasahuje — jen čte a zapisuje záznamy; SQL dotazy se za běhu překládají z MySQL syntaxe do T-SQL.

Sloupce jsou v obou případech stejné:

| Tabulka | Obsah |
|---|---|
| `navstevnici` | Kmenová data: jméno, e-mail, telefon, firma, registrační podpis (`podpis_base64`), šifrovaný FSS (`fss_encrypted`), čas vytvoření.|
| `dochazka` | Jednotlivé návštěvy: vazba na návštěvníka, stav `Uvnitr`/`Odesel`, časy příchodu a odchodu, podpis při vstupu, FSS. |
| `pravidla` | Strany bezpečnostních pokynů: HTML obsah (text nebo obrázek strany PDF) a pořadí. |

Zálohu celé databáze (struktura + data jako `.sql`) pořídíte jedním kliknutím ve správě, záložka Přehled → *Stáhnout zálohu*, případně `GET /api/export-db` s admin tokenem — dostupné jen pro MySQL/MariaDB (na SQL Serveru použijte `BACKUP DATABASE`). Při upgradu ze starší verze bez FSS sloupců server po startu upozorní na chybějící migraci (`migrace_fss.sql`).

## Webová správa

Správa běží jako **samostatný webový server na vlastním portu** (`ADMIN_PORT`, výchozí `8889`) — na API portu (`PORT`, výchozí `3000`) není dostupná vůbec, takže se dá např. zpřístupnit jen z vnitřní sítě, aniž by to omezilo API pro kiosky. Aktuální adresu vypisuje konzole serveru při startu; z kiosku se otevírá tlačítkem v Nastavení (aplikace si aktuální rotovanou cestu i port zjistí sama). Po zadání hesla (`ADMIN_HESLO`) se otevře panel se záložkami:

- **Přehled** — kdo je právě uvnitř, počet evidovaných osob, počet FSS podpisů, stav rotace adresy s odpočtem, tlačítko pro zálohu databáze (jen MySQL/MariaDB).
- **Docházka** — kompletní historie příchodů a odchodů s náhledy podpisů a příznakem FSS, export do CSV.
- **Pokyny** — psaní textových stran, **import PDF** (dokument se rozdělí na strany a rastruje ve vysokém rozlišení; jde nahrát víc dokumentů po sobě), řazení, úpravy, mazání. Tlačítko **Náhled kiosku** otevře strany přesně tak, jak je uvidí návštěvník — včetně listování šipkami a progress baru; náhled konkrétní strany je i u každé položky seznamu.
- **Databáze** — přímý pohled na vlastní tabulky GuestBooku (`navstevnici`, `dochazka`, `pravidla`) — i na sdíleném databázovém serveru s dalšími systémy se sem cizí tabulky nedostanou. Stránkování, fulltextové hledání, úprava buňky dvojklikem, mazání řádků. Dlouhé hodnoty (podpisy) se zobrazují zkráceně, FSS soubory jdou stáhnout.
- **Vzhled** — logo, firemní barvy, texty; uložení se do pár sekund propíše na běžící kiosek i do samotné správy.

## Podpisy a šifrování FSS

Bez Wacom licence se podpis (prstem i perem) ukládá jako PNG obrázek v base64. S vyplněnou licencí v `app.env` a podpisem **perem na tabletu** se navíc vytvoří FSS záznam — formát Wacom obsahující biometrii tahu. Ten se na serveru šifruje AES-256-GCM klíčem `FSS_ENCRYPTION_KEY` a ukládá do sloupce `fss_encrypted`; ve správě jde stáhnout jako `.fss` soubor.

Prakticky to znamená:

- podpis prstem na obrazovce kiosku FSS **nevytvoří** — to není chyba, biometrii umí dodat jen tablet,
- stav licence a spojení s tabletem ukazuje diagnostika v okně Nastavení,
- ztráta `FSS_ENCRYPTION_KEY` = trvalá ztráta přístupu k uloženým FSS podpisům. Klíč zálohujte mimo server.

## Zabezpečení

- **API klíč** — každý požadavek kiosku nese hlavičku `X-API-Key`; server bez platného klíče odmítne cokoli kromě health-checku a loguje odmítnuté pokusy včetně začátku poslaného klíče.
- **Oddělený port správy** — webová správa (`ADMIN_PORT`) je samostatný listener; API port (`PORT`) cesty správy vůbec neobsluhuje a naopak. Jde tak port správy zavřít firewallem jen pro vnitřní síť bez dopadu na kiosky.
- **Rotující adresa správy** — cesta k administraci se periodicky mění (`/sprava_` + náhodný osmiznakový přípona, výchozí interval 10 minut). Stará adresa přestane platit, takže odkoukaná URL je bezcenná. Rotaci lze vypnout nebo zpomalit ve správě (Přehled) nebo v `API_Server/admin_rotace.json`.
- **Databáze jen na vlastní tabulky** — záložka Databáze ve správě ukáže a dovolí upravovat výhradně `navstevnici`/`dochazka`/`pravidla`, i když databázový server obsahuje další tabulky (typicky na sdíleném MSSQL). Pokus o přístup k jiné tabulce server odmítne.
- **Rate limiting** — všechny endpointy mají limity na počet požadavků za minutu, zápisové operace přísnější.
- **`LAN_ONLY`** — jedním přepínačem omezíte server na privátní síťové rozsahy.
- **`ADMIN_POVOLENE_IP`** — volitelná IP whitelist pro správu.
- **Parametrizované SQL** — veškeré dotazy jdou přes prepared statements (u MSSQL přes parametrizované dotazy `mssql` knihovny).
- Instalátor nikdy neobsahuje `.env` ani uložené podpisy.

## Nasazení na Raspberry Pi

Ověřená sestava: Raspberry Pi s dotykovým displejem jako *jen kiosek*, server na Windows nebo Linuxu jinde v síti.

1. Nainstalujte `.deb` (`sudo apt install ./GuestBook-<verze>-linux-arm64.deb`) nebo použijte AppImage.
2. V průvodci zvolte *jen kiosek* a zadejte adresu serveru; API klíč si zařízení vymění při párování.
3. Kiosek běží fullscreen, v systémové liště má tray ikonu s rychlými akcemi (restart, nastavení, správa).
4. V Nastavení → Systém lze nahrát SSH klíč kiosku pro připojení na server terminálem přímo z kiosku — funguje i kombinace Linux kiosek → Windows server (nahrání klíče přes PowerShell řeší aplikace sama, včetně `administrators_authorized_keys`).

## Struktura projektu

```
.
├── App_ELek/                  Electron aplikace
│   ├── main.js                hlavní proces: okna, role, tray, spouštění serveru,
│   │                          zakládání DB schématu, stažení portable MariaDB (Windows)
│   ├── www/
│   │   └── index.html         kompletní obrazovka kiosku (UI, překlady, Wacom, API klient)
│   ├── pruvodce.html          instalační průvodce
│   ├── nastaveni.html         místní nastavení + diagnostika kiosku
│   ├── build/                 ikony, grafika instalátorů, licence, entitlements pro macOS
│   ├── scripts/               generátor grafiky (grafika.js) a spouštěč buildu (dist.js)
│   └── package.json           skripty + konfigurace electron-builderu
└── API_Server/                Node.js server (jde provozovat i samostatně)
    ├── server.js              REST API + samostatný port webové správy, databázová
    │                          vrstva (MySQL/MariaDB i MSSQL), šifrování FSS, rotace
    │                          adresy správy, export databáze
    ├── admin_panel.html       webová správa (server ji čte a servíruje přímo)
    ├── admin_rotace.json      nastavení rotace adresy správy
    └── databaze_mssql.md      jak připojit existující Microsoft SQL Server
```
