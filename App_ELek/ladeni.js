const { app, BrowserWindow, webContents, ipcMain, shell, dialog, clipboard } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const http = require('http');
const util = require('util');
const zlib = require('zlib');

const LIMIT_PAMETI = 20000;
const MAX_DELKA_TEXTU = 20000;
const MAX_VELIKOST_LOGU = 2 * 1024 * 1024;
const POCET_LOGU = 5;
const NAZEV_LOGU = 'guestbook';
const ZAPNOUT_DEVTOOLS = process.argv.includes('--devtools');

let zaznamy = [];
let dalsiId = 1;
let slozkaLogu = null;
let frontaSouboru = [];
let casovacSouboru = null;
let frontaOkna = [];
let casovacOkna = null;
let oknoLadeni = null;
let kontext = null;
let odesilam = false;
let ukoncuje = false;
const spustenoV = Date.now();

function zaloguj(zdroj, uroven, text) {
    let t = String(text == null ? '' : text);
    if (t.length > MAX_DELKA_TEXTU) t = t.slice(0, MAX_DELKA_TEXTU) + ' … (zkráceno, ' + t.length + ' znaků)';
    const z = { id: dalsiId++, cas: Date.now(), zdroj, uroven, text: t };
    zaznamy.push(z);
    if (zaznamy.length > LIMIT_PAMETI + 2000) zaznamy = zaznamy.slice(-LIMIT_PAMETI);
    if (slozkaLogu) {
        frontaSouboru.push(z);
        if (!casovacSouboru) casovacSouboru = setTimeout(vyprazdniSoubor, 400);
    }
    if (oknoLadeni && !odesilam && !ukoncuje && !oknoLadeni.isDestroyed()) {
        frontaOkna.push(z);
        if (!casovacOkna) casovacOkna = setTimeout(odesliDoOkna, 120);
    }
    return z;
}

function rozdelRadky(text) {
    const vysledek = [];
    for (const radek of String(text).split(/\r?\n/)) {
        if (!radek.trim()) continue;
        if (vysledek.length && /^\s+(at |\.\.\.|\{|\}|\w+:)/.test(radek)) vysledek[vysledek.length - 1] += '\n' + radek;
        else vysledek.push(radek.replace(/\s+$/, ''));
    }
    return vysledek;
}

function urovenServeru(uroven, text) {
    if (/^\[\d{4}-\d\d-\d\dT[^\]]+\]\s+(GET|POST|PUT|PATCH|DELETE|OPTIONS|HEAD)\s/.test(text)) return 'debug';
    if (uroven === 'error') return /varov|warn|deprecat/i.test(text) ? 'warn' : 'error';
    if (/\b(chyba|error|selhal|failed|nelze|nepodařilo)/i.test(text)) return 'warn';
    return uroven;
}

function zpracujKonzoli(uroven, args) {
    if (args[0] === '[server]') {
        const text = util.format(...args.slice(1));
        for (const kus of rozdelRadky(text)) zaloguj('server', urovenServeru(uroven, kus), kus);
        return;
    }
    const text = util.formatWithOptions({ colors: false, depth: 4 }, ...args);
    if (/^Error occurred in handler for '/.test(text)) {
        zaloguj('ipc', 'error', text.replace(/^Error occurred in handler for '([^']+)':\s*/, 'Chyba v obsluze „$1“: '));
        return;
    }
    zaloguj('main', uroven, text);
}

function zachytKonzoli() {
    const urovne = { log: 'info', info: 'info', warn: 'warn', error: 'error', debug: 'debug' };
    for (const [metoda, uroven] of Object.entries(urovne)) {
        const puvodni = console[metoda].bind(console);
        console[metoda] = (...args) => {
            try { puvodni(...args); } catch (e) {}
            try { zpracujKonzoli(uroven, args); } catch (e) {}
        };
    }
    process.on('uncaughtException', (chyba) => {
        zaloguj('system', 'error', 'Nezachycená výjimka v hlavním procesu: ' + ((chyba && chyba.stack) || chyba));
    });
    process.on('unhandledRejection', (duvod) => {
        zaloguj('system', 'error', 'Neošetřené odmítnutí promise: ' + ((duvod && duvod.stack) || duvod));
    });
}

function cas2Iso(ms) {
    const d = new Date(ms);
    const p = (n, l = 2) => String(n).padStart(l, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}.${p(d.getMilliseconds(), 3)}`;
}

function radekSouboru(z) {
    return cas2Iso(z.cas) + ' ' + z.uroven.toUpperCase().padEnd(5) + ' ' + ('[' + z.zdroj + ']').padEnd(12) + ' '
        + z.text.replace(/\n/g, '\n' + ' '.repeat(43)) + '\n';
}

function cestaLogu(i) {
    return path.join(slozkaLogu, i ? `${NAZEV_LOGU}.${i}.log` : `${NAZEV_LOGU}.log`);
}

function rotujLogy() {
    try {
        const posledni = cestaLogu(POCET_LOGU - 1);
        if (fs.existsSync(posledni)) fs.unlinkSync(posledni);
        for (let i = POCET_LOGU - 2; i >= 0; i--) {
            if (fs.existsSync(cestaLogu(i))) fs.renameSync(cestaLogu(i), cestaLogu(i + 1));
        }
    } catch (e) {}
}

function vyprazdniSoubor() {
    casovacSouboru = null;
    if (!slozkaLogu || !frontaSouboru.length) return;
    const radky = frontaSouboru.map(radekSouboru);
    frontaSouboru = [];
    try {
        let velikost = 0;
        try { velikost = fs.statSync(cestaLogu(0)).size; } catch (e) {}
        let kus = '';
        let delkaKusu = 0;
        for (const radek of radky) {
            const delka = Buffer.byteLength(radek);
            if (velikost + delkaKusu + delka > MAX_VELIKOST_LOGU && velikost + delkaKusu > 0) {
                if (kus) fs.appendFileSync(cestaLogu(0), kus, 'utf-8');
                rotujLogy();
                velikost = 0; kus = ''; delkaKusu = 0;
            }
            kus += radek;
            delkaKusu += delka;
        }
        if (kus) fs.appendFileSync(cestaLogu(0), kus, 'utf-8');
    } catch (e) {}
}

function odesliDoOkna() {
    casovacOkna = null;
    const davka = frontaOkna;
    frontaOkna = [];
    if (!davka.length || ukoncuje || !oknoLadeni || oknoLadeni.isDestroyed()) return;
    const wc = oknoLadeni.webContents;
    if (wc.isDestroyed() || wc.isCrashed() || wc.isLoading()) {
        if (!wc.isDestroyed() && wc.isLoading()) { frontaOkna = davka.concat(frontaOkna); casovacOkna = setTimeout(odesliDoOkna, 300); }
        return;
    }
    odesilam = true;
    try { wc.send('ladeni-log', davka); } catch (e) {}
    finally { odesilam = false; }
}

function zacni(konfigDir) {
    slozkaLogu = path.join(konfigDir, 'logs');
    try { fs.mkdirSync(slozkaLogu, { recursive: true }); } catch (e) { slozkaLogu = null; return; }
    frontaSouboru.unshift({
        id: 0, cas: Date.now(), zdroj: 'system', uroven: 'info',
        text: `===== GuestBook ${kontext ? verzeAplikace() : app.getVersion()} · Electron ${process.versions.electron} · ${os.type()} ${os.release()} · PID ${process.pid} =====`
    });
    frontaSouboru.push(...zaznamy);
    vyprazdniSoubor();
    app.on('before-quit', () => { ukoncuje = true; });
    app.on('will-quit', vyprazdniSoubor);
    process.on('exit', vyprazdniSoubor);
}

function druhObsahu(wc) {
    let url = '';
    try { url = wc.getURL(); } catch (e) {}
    if (/[\/\\]www[\/\\]index\.html/i.test(url)) return 'kiosek';
    if (/nastaveni\.html/i.test(url)) return 'nastaveni';
    if (/pruvodce\.html/i.test(url)) return 'pruvodce';
    if (/debug\.html/i.test(url)) return 'debug';
    if (/^https?:/i.test(url)) return 'sprava';
    return 'aplikace';
}

const NAZVY_OKEN = {
    kiosek: 'Kiosek', nastaveni: 'Nastavení', pruvodce: 'Průvodce', debug: 'Debug konzole', sprava: 'Webová správa', aplikace: 'Okno aplikace'
};

const ZKRATKY = { d: 'debug', a: 'nastaveni', t: 'diagnostika', s: 'sprava' };
const CHRANENE_PINEM = ['debug', 'diagnostika'];

function obsluzZkratku(wc, vstup) {
    if (!/^(raw)?keydown$/i.test(vstup.type) || vstup.isAutoRepeat || !vstup.shift || vstup.alt) return false;
    if (!(vstup.control || (process.platform === 'darwin' && vstup.meta))) return false;
    const cil = ZKRATKY[String(vstup.key || '').toLowerCase()];
    if (!cil || !kontext) return false;
    const kiosek = kontext.hlavniOkno();
    const zKiosku = kiosek && !kiosek.isDestroyed() && kiosek.webContents === wc;
    if (zKiosku && CHRANENE_PINEM.includes(cil) && kontext.maPin()) {
        wc.send('servis-pin', cil);
        zaloguj('main', 'info', 'Klávesová zkratka na kiosku – vyžádán servisní PIN (' + cil + ').');
    } else {
        zaloguj('main', 'info', 'Klávesová zkratka: ' + cil + '.');
        kontext.otevri(cil);
    }
    return true;
}

function sledujObsah(wc) {
    if (wc.getType() !== 'window') return;
    try { if (wc.isOffscreen()) return; } catch (e) {}
    wc.on('console-message', (udalost) => {
        if (!udalost || typeof udalost.message !== 'string' || /^devtools:/.test(wc.getURL())) return;
        let uroven = udalost.level === 'warning' ? 'warn' : udalost.level;
        if (!['debug', 'info', 'warn', 'error'].includes(uroven)) uroven = 'info';
        let text = udalost.message.replace(/%c/g, '').replace(/\s*(font-weight|color|background|padding|font-size)\s*:[^;]{1,40};\s*/g, ' ').trim();
        if ((uroven === 'warn' || uroven === 'error') && udalost.sourceId && !/^devtools:/.test(udalost.sourceId)) {
            text += '  (' + path.basename(String(udalost.sourceId).split('?')[0]) + ':' + udalost.lineNumber + ')';
        }
        zaloguj(druhObsahu(wc), uroven, text);
    });
    wc.on('did-fail-load', (udalost, kod, popis, url, hlavniRamec) => {
        if (!hlavniRamec || kod === -3) return;
        zaloguj(druhObsahu(wc), 'error', `Stránku se nepodařilo načíst: ${popis} (${kod}) – ${url}`);
    });
    wc.on('preload-error', (udalost, cesta, chyba) => {
        zaloguj(druhObsahu(wc), 'error', 'Chyba preloadu ' + cesta + ': ' + ((chyba && chyba.stack) || chyba));
    });
    wc.on('before-input-event', (udalost, vstup) => {
        if (obsluzZkratku(wc, vstup)) udalost.preventDefault();
    });
    if (ZAPNOUT_DEVTOOLS) {
        wc.once('did-finish-load', () => {
            if (/^devtools:/.test(wc.getURL())) return;
            try { wc.openDevTools({ mode: 'detach' }); } catch (e) {}
        });
    }
}

function sledujProcesy() {
    app.on('web-contents-created', (udalost, wc) => sledujObsah(wc));
    app.on('browser-window-created', (udalost, okno) => {
        okno.on('unresponsive', () => zaloguj('system', 'warn', `Okno „${NAZVY_OKEN[druhObsahu(okno.webContents)]}“ přestalo odpovídat.`));
        okno.on('responsive', () => zaloguj('system', 'info', `Okno „${NAZVY_OKEN[druhObsahu(okno.webContents)]}“ zase odpovídá.`));
    });
    app.on('render-process-gone', (udalost, wc, detail) => {
        const druh = druhObsahu(wc);
        const normalni = detail.reason === 'clean-exit';
        zaloguj('system', normalni ? 'info' : 'error',
            `Proces okna „${NAZVY_OKEN[druh]}“ skončil: ${detail.reason} (kód ${detail.exitCode}).`);
        if (!normalni && druh === 'kiosek') {
            setTimeout(() => {
                try {
                    if (!wc.isDestroyed()) { wc.reload(); zaloguj('system', 'warn', 'Kiosek byl po pádu automaticky znovu načten.'); }
                } catch (e) {}
            }, 1500);
        }
    });
    app.on('child-process-gone', (udalost, detail) => {
        if (detail.reason === 'clean-exit') return;
        zaloguj('system', 'warn', `Pomocný proces ${detail.type}${detail.name ? ' (' + detail.name + ')' : ''} skončil: ${detail.reason} (kód ${detail.exitCode}).`);
    });
}

const TAJNE_KLICE = /(KEY|SECRET|HESLO|PASSWORD|PASS|PIN|TOKEN|TAJEMSTVI|CONNECTION_STRING)/i;

function maskuj(klic, hodnota) {
    const v = String(hodnota == null ? '' : hodnota);
    if (!v) return '';
    if (TAJNE_KLICE.test(klic)) return '•'.repeat(8) + '  (' + v.length + (v.length === 1 ? ' znak' : v.length < 5 ? ' znaky' : ' znaků') + ')';
    if (/URL/i.test(klic) && /^https?:\/\//i.test(v)) {
        try {
            const u = new URL(v);
            return u.origin + ((u.pathname && u.pathname !== '/') || u.search ? '/••••' : '');
        } catch (e) { return '••••'; }
    }
    return v;
}

function maskovanyEnv(cesta) {
    const data = kontext.ctiEnvFile(cesta);
    return Object.keys(data).sort().map(k => ({ klic: k, hodnota: maskuj(k, data[k]), tajne: TAJNE_KLICE.test(k) }));
}

function tajneHodnoty() {
    const hodnoty = new Set();
    for (const cesta of [kontext.APP_ENV_PATH, kontext.SERVER_ENV_PATH]) {
        const data = kontext.ctiEnvFile(cesta);
        for (const [k, v] of Object.entries(data)) {
            if (v && v.length >= 6 && (TAJNE_KLICE.test(k) || /URL/i.test(k))) hodnoty.add(v);
        }
    }
    return [...hodnoty].sort((a, b) => b.length - a.length);
}

function skryjTajnosti(text) {
    let t = String(text);
    for (const h of tajneHodnoty()) t = t.split(h).join('••••••');
    return t;
}

function srozumitelnaChyba(chyba, cil) {
    const kod = (chyba && (chyba.code || chyba.errno)) || '';
    const zprava = String((chyba && chyba.message) || chyba || '');
    const has = (k) => kod === k || zprava.includes(k);
    if (has('ECONNREFUSED')) return `Na adrese ${cil} nic nenaslouchá – databáze neběží, nebo je nastavený jiný port.`;
    if (has('ETIMEDOUT') || has('ETIMEOUT') || /timeout/i.test(zprava)) return `Databáze na ${cil} neodpovídá (vypršel časový limit) – zkontrolujte síť a firewall.`;
    if (has('ENOTFOUND') || has('EAI_AGAIN')) return `Adresu serveru ${cil} nejde přeložit (DNS) – zkontrolujte název počítače.`;
    if (has('ER_ACCESS_DENIED_ERROR') || has('ELOGIN')) return 'Databáze odmítla přihlášení – zkontrolujte uživatele a heslo.';
    if (has('ER_BAD_DB_ERROR')) return 'Databáze s tímto názvem neexistuje – založte ji v průvodci.';
    if (has('ER_NO_SUCH_TABLE')) return 'V databázi chybí tabulky GuestBooku – založte je v průvodci.';
    return zprava || 'Neznámá chyba.';
}

function sLimitem(slib, ms, zprava) {
    return Promise.race([slib, new Promise((_, odmitni) => setTimeout(() => odmitni(new Error(zprava || 'Časový limit vypršel.')), ms))]);
}

function zmerZdravi(host, port) {
    return new Promise(resolve => {
        const zacatek = process.hrtime.bigint();
        const req = http.get({ host, port, path: '/health', timeout: 2000 }, res => {
            res.resume();
            res.on('end', () => resolve({ ok: res.statusCode === 200, ms: Number(process.hrtime.bigint() - zacatek) / 1e6, kod: res.statusCode }));
        });
        req.on('error', e => resolve({ ok: false, chyba: e.code === 'ECONNREFUSED' ? 'Na portu ' + port + ' nic nenaslouchá.' : e.message }));
        req.on('timeout', () => { req.destroy(); resolve({ ok: false, chyba: 'Server neodpověděl do 2 s.' }); });
    });
}

function verzeAplikace() {
    try { return require(path.join(kontext.SLOZKA_APLIKACE, 'package.json')).version || app.getVersion(); }
    catch (e) { return app.getVersion(); }
}

function posledniChybaPortu() {
    for (let i = zaznamy.length - 1, n = 0; i >= 0 && n < 400; i--, n++) {
        const z = zaznamy[i];
        if (z.zdroj !== 'server') continue;
        const m = z.text.match(/EADDRINUSE[^\n]*?:(\d{2,5})/);
        if (m) return m[1];
        if (/^admin panel nacten|^server bezi na/.test(z.text)) return null;
    }
    return null;
}

function popisRezimu() {
    if (kontext.jeJenServer()) return { kod: 'server', popis: 'Jen server', detail: 'API server a webová správa, bez kiosku' };
    const vzdaleny = kontext.vzdalenyServer();
    if (vzdaleny) return { kod: 'klient', popis: 'Kiosek – klient', detail: `Data na serveru ${vzdaleny.host}:${vzdaleny.port}` };
    return { kod: 'kiosek', popis: 'Kiosek se serverem', detail: 'Kiosek, API server i správa na tomto počítači' };
}

async function stavServeru() {
    const vzdaleny = kontext.vzdalenyServer();
    const es = kontext.ctiEnvFile(kontext.SERVER_ENV_PATH);
    const ea = kontext.ctiEnvFile(kontext.APP_ENV_PATH);
    const proces = kontext.serverProces();
    const cil = vzdaleny || { host: '127.0.0.1', port: kontext.serverPort(), klic: es.API_KEY || ea.API_KEY || '' };
    const vysledek = {
        lokalni: !vzdaleny,
        host: cil.host,
        port: cil.port,
        proces: proces ? { bezi: true, pid: proces.pid } : { bezi: false },
        spoustiSe: ea.SPUSTIT_SERVER === '1' || kontext.jeJenServer(),
        posledniChyba: kontext.serverPosledniChyba() || null
    };
    vysledek.zdravi = await zmerZdravi(cil.host, cil.port);
    if (!vysledek.zdravi.ok && proces) {
        const obsazeny = posledniChybaPortu();
        vysledek.zdravi.chyba = obsazeny
            ? `Port ${obsazeny} je obsazený jiným programem (nejspíš jiná instance serveru). Ukončete ji nebo změňte port a dejte Restart serveru.`
            : `Proces serveru běží, ale na portu ${cil.port} neodpovídá.`;
    }
    vysledek.databaze = { typ: (es.DB_TYP || 'mysql').toLowerCase() };
    if (vysledek.zdravi.ok && cil.klic) {
        try {
            const h = await sLimitem(kontext.dotazNaApi(cil, '/api/health', 'GET'), 4000, 'Server neodpověděl na kontrolu databáze.');
            vysledek.klicOk = h && h.server === true;
            if (h && h.error) vysledek.klicOk = false;
            vysledek.databaze.ok = !!(h && h.db);
            if (h && h.dbChyba) vysledek.databaze.chyba = srozumitelnaChyba({ message: h.dbChyba }, dbCil(es));
            if (h && h.statistiky) vysledek.databaze.statistiky = h.statistiky;
            if (h && h.kiosek) vysledek.kiosekNaServeru = h.kiosek;
            vysledek.fssSifrovani = h ? !!h.fssSifrovani : null;
            if (h && !h.server) vysledek.databaze.chyba = 'Server odmítl API klíč – kiosek a server nejsou spárované.';
        } catch (e) {
            vysledek.databaze.ok = null;
            vysledek.databaze.chyba = 'Stav databáze se nepodařilo zjistit: ' + e.message;
        }
    } else if (!vysledek.zdravi.ok) {
        vysledek.databaze.ok = null;
        vysledek.databaze.chyba = 'Server neběží, stav databáze přes něj nejde ověřit.';
    }
    return vysledek;
}

function dbCil(es) {
    if ((es.DB_TYP || '').toLowerCase() === 'mssql') {
        const m = String(es.DB_CONNECTION_STRING || '').match(/(?:server|data source)\s*=\s*([^;]+)/i);
        return m ? m[1].trim() : 'SQL Server';
    }
    return (es.DB_HOST || '127.0.0.1') + ':' + (Number(es.DB_PORT) || 3306);
}

function popisDatabaze() {
    const es = kontext.ctiEnvFile(kontext.SERVER_ENV_PATH);
    const typ = (es.DB_TYP || 'mysql').toLowerCase();
    return {
        typ,
        nazevTypu: typ === 'mssql' ? 'Microsoft SQL Server' : 'MySQL / MariaDB',
        cil: dbCil(es),
        nazev: typ === 'mssql' ? '' : (es.DB_NAME || 'evidence_navstev'),
        uzivatel: typ === 'mssql' ? '' : (es.DB_USER || ''),
        nastaveno: typ === 'mssql' ? !!es.DB_CONNECTION_STRING : !!(es.DB_HOST || es.DB_USER),
        vestavena: kontext.ctiEnvFile(kontext.APP_ENV_PATH).SPUSTIT_DB === '1',
        vestavenaBezi: !!kontext.dbProces()
    };
}

async function otestujDatabazi() {
    const es = kontext.ctiEnvFile(kontext.SERVER_ENV_PATH);
    const typ = (es.DB_TYP || 'mysql').toLowerCase();
    const cil = dbCil(es);
    const zacatek = Date.now();
    if (kontext.vzdalenyServer() && !es.DB_HOST && !es.DB_CONNECTION_STRING) {
        return { ok: false, chyba: 'Tenhle kiosek databázi přímo nepoužívá – data spravuje vzdálený server. Stav databáze vidíte u API serveru.' };
    }
    if (typ === 'mssql') {
        if (!es.DB_CONNECTION_STRING) return { ok: false, chyba: 'V server.env chybí DB_CONNECTION_STRING.' };
        let sql;
        try { sql = require('mssql'); } catch (e) { return { ok: false, chyba: 'Chybí balíček mssql.' }; }
        let pool = null;
        try {
            pool = await sLimitem(new sql.ConnectionPool(es.DB_CONNECTION_STRING).connect(), 8000);
            const r = await pool.request().query('SELECT @@VERSION AS v');
            return { ok: true, ms: Date.now() - zacatek, zprava: 'Spojení s SQL Serverem funguje.', verze: String(r.recordset[0].v).split('\n')[0] };
        } catch (e) {
            return { ok: false, ms: Date.now() - zacatek, chyba: srozumitelnaChyba(e, cil), technicky: e.message };
        } finally {
            if (pool) { try { await pool.close(); } catch (e) {} }
        }
    }
    const mysql = require('mysql2/promise');
    let conn = null;
    try {
        conn = await mysql.createConnection({
            host: es.DB_HOST || '127.0.0.1', port: Number(es.DB_PORT) || 3306,
            user: es.DB_USER || 'root', password: es.DB_PASSWORD || '',
            database: es.DB_NAME || 'evidence_navstev', connectTimeout: 5000
        });
        const [[radek]] = await conn.query('SELECT VERSION() AS v');
        const [tabulky] = await conn.query('SHOW TABLES');
        return { ok: true, ms: Date.now() - zacatek, zprava: `Spojení funguje · ${tabulky.length} tabulek`, verze: radek.v };
    } catch (e) {
        return { ok: false, ms: Date.now() - zacatek, chyba: srozumitelnaChyba(e, cil), technicky: e.code ? e.code + ': ' + e.message : e.message };
    } finally {
        if (conn) { try { await conn.end(); } catch (e) {} }
    }
}

async function stavKiosku() {
    const okno = kontext.hlavniOkno();
    if (!okno || okno.isDestroyed()) return { bezi: false };
    if (okno.webContents.isCrashed()) return { bezi: true, spadl: true };
    try {
        const s = await sLimitem(okno.webContents.executeJavaScript(
            'typeof window.servisStavKiosku === "function" ? window.servisStavKiosku() : null'), 2000, 'Kiosek neodpověděl.');
        return { bezi: true, ...(s || {}) };
    } catch (e) {
        return { bezi: true, chyba: e.message };
    }
}

function sitoveAdresy() {
    const out = [];
    for (const [rozhrani, adresy] of Object.entries(os.networkInterfaces())) {
        for (const a of adresy || []) {
            if (a.internal) continue;
            if (a.family === 'IPv6' && /^fe80/i.test(a.address)) continue;
            out.push({ rozhrani, adresa: a.address, rodina: a.family, mac: a.mac });
        }
    }
    return out.sort((a, b) => (a.rodina === b.rodina ? 0 : a.rodina === 'IPv4' ? -1 : 1));
}

function seznamCest() {
    const k = kontext;
    const polozky = [
        ['userData', 'Data aplikace', k.KONFIG_DIR, true],
        ['app', 'Konfigurace kiosku', k.APP_ENV_PATH, false],
        ['server', 'Konfigurace serveru', k.SERVER_ENV_PATH, false],
        ['theme', 'Vzhled', k.THEME_PATH, false],
        ['logy', 'Logy', slozkaLogu || path.join(k.KONFIG_DIR, 'logs'), true],
        ['podpisy', 'Podpisy (FSS)', path.join(k.KONFIG_DIR, 'signatures'), true],
        ['aplikace', 'Program', k.SLOZKA_APLIKACE, true],
        ['apiServer', 'API server', k.SLOZKA_SERVERU, true]
    ];
    return polozky.map(([id, nazev, cesta, slozka]) => ({ id, nazev, cesta, slozka, existuje: fs.existsSync(cesta) }));
}

function vsechnaOkna() {
    const okna = [];
    for (const wc of webContents.getAllWebContents()) {
        try {
            if (wc.isDestroyed() || wc.getType() !== 'window' || wc.isOffscreen() || /^devtools:/.test(wc.getURL())) continue;
            const o = BrowserWindow.fromWebContents(wc);
            if (o && !o.isDestroyed() && !okna.includes(o)) okna.push(o);
        } catch (e) {}
    }
    return okna;
}

function seznamOken() {
    return vsechnaOkna().map(o => {
        const wc = o.webContents;
        const druh = druhObsahu(wc);
        let pid = null;
        try { pid = wc.getOSProcessId(); } catch (e) {}
        return {
            id: o.id, druh, nazev: NAZVY_OKEN[druh] || o.getTitle(), titulek: o.getTitle(),
            url: druh === 'sprava' ? wc.getURL().replace(/(\/\/[^/]+).*/, '$1/…') : path.basename(wc.getURL().split('?')[0]),
            pid, viditelne: o.isVisible(), spadlo: wc.isCrashed(), devtools: wc.isDevToolsOpened()
        };
    });
}

let pametSpravy = { cas: 0, adresa: null };

async function adresaSpravy() {
    const es = kontext.ctiEnvFile(kontext.SERVER_ENV_PATH);
    const out = { port: Number(es.ADMIN_PORT) || 8889, povolena: (es.ADMIN_ENABLED || '1') !== '0' };
    try { out.adresa = await sLimitem(kontext.adresaSpravy(), 4000); }
    catch (e) { out.chyba = e.message; }
    if (out.adresa && !kontext.vzdalenyServer() && es.API_KEY) {
        if (Date.now() - pametSpravy.cas > 30000) {
            try {
                const r = await sLimitem(kontext.dotazNaApi({ host: '127.0.0.1', port: kontext.serverPort(), klic: es.API_KEY }, '/api/sprava-adresa', 'GET'), 2500);
                pametSpravy = { cas: Date.now(), adresa: r && r.cesta ? `http://127.0.0.1:${r.port || out.port}${r.cesta}` : null };
            } catch (e) { pametSpravy = { cas: 0, adresa: null }; }
        }
        if (pametSpravy.adresa) out.adresa = pametSpravy.adresa;
    }
    if (out.adresa) {
        try {
            const u = new URL(out.adresa);
            out.port = Number(u.port) || out.port;
            out.dostupna = (await zmerZdravi(u.hostname, out.port)).ok;
        } catch (e) {}
    }
    return out;
}

async function stavSystemu() {
    const [server, kiosek, sprava] = await Promise.all([stavServeru(), stavKiosku(), adresaSpravy()]);
    const pamet = process.memoryUsage();
    return {
        cas: Date.now(),
        aplikace: {
            verze: verzeAplikace(),
            electron: process.versions.electron,
            chrome: process.versions.chrome,
            node: process.versions.node,
            os: `${os.type()} ${os.release()} · ${process.arch}`,
            platforma: process.platform,
            hostitel: os.hostname(),
            uzivatel: (() => { try { return os.userInfo().username; } catch (e) { return ''; } })(),
            pid: process.pid,
            spusteno: spustenoV,
            pametMb: Math.round(pamet.rss / 1048576),
            systemPametGb: Math.round(os.totalmem() / 1073741824 * 10) / 10,
            volnaPametGb: Math.round(os.freemem() / 1073741824 * 10) / 10,
            zabaleno: app.isPackaged
        },
        rezim: popisRezimu(),
        server,
        databaze: { ...popisDatabaze(), ...server.databaze },
        sprava,
        kiosek,
        sit: { hostitel: os.hostname(), adresy: sitoveAdresy() },
        cesty: seznamCest(),
        okna: seznamOken(),
        konfigurace: {
            aplikace: maskovanyEnv(kontext.APP_ENV_PATH),
            server: maskovanyEnv(kontext.SERVER_ENV_PATH)
        },
        logy: { slozka: slozkaLogu, soubor: slozkaLogu ? cestaLogu(0) : null, vPameti: zaznamy.length }
    };
}

const CRC_TABULKA = (() => {
    const t = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
        let c = n;
        for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
        t[n] = c >>> 0;
    }
    return t;
})();

function crc32(buf) {
    let c = 0xFFFFFFFF;
    for (let i = 0; i < buf.length; i++) c = CRC_TABULKA[(c ^ buf[i]) & 0xFF] ^ (c >>> 8);
    return (c ^ 0xFFFFFFFF) >>> 0;
}

function vytvorZip(soubory) {
    const casti = [];
    const centralni = [];
    let posun = 0;
    const d = new Date();
    const dosCas = (d.getHours() << 11) | (d.getMinutes() << 5) | Math.floor(d.getSeconds() / 2);
    const dosDatum = ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
    for (const s of soubory) {
        const jmeno = Buffer.from(s.nazev, 'utf-8');
        const data = Buffer.isBuffer(s.data) ? s.data : Buffer.from(String(s.data), 'utf-8');
        const zabaleno = zlib.deflateRawSync(data, { level: 9 });
        const crc = crc32(data);
        const lokalni = Buffer.alloc(30);
        lokalni.writeUInt32LE(0x04034b50, 0);
        lokalni.writeUInt16LE(20, 4);
        lokalni.writeUInt16LE(0x0800, 6);
        lokalni.writeUInt16LE(8, 8);
        lokalni.writeUInt16LE(dosCas, 10);
        lokalni.writeUInt16LE(dosDatum, 12);
        lokalni.writeUInt32LE(crc, 14);
        lokalni.writeUInt32LE(zabaleno.length, 18);
        lokalni.writeUInt32LE(data.length, 22);
        lokalni.writeUInt16LE(jmeno.length, 26);
        lokalni.writeUInt16LE(0, 28);
        casti.push(lokalni, jmeno, zabaleno);
        const hlavicka = Buffer.alloc(46);
        hlavicka.writeUInt32LE(0x02014b50, 0);
        hlavicka.writeUInt16LE(20, 4);
        hlavicka.writeUInt16LE(20, 6);
        hlavicka.writeUInt16LE(0x0800, 8);
        hlavicka.writeUInt16LE(8, 10);
        hlavicka.writeUInt16LE(dosCas, 12);
        hlavicka.writeUInt16LE(dosDatum, 14);
        hlavicka.writeUInt32LE(crc, 16);
        hlavicka.writeUInt32LE(zabaleno.length, 20);
        hlavicka.writeUInt32LE(data.length, 24);
        hlavicka.writeUInt16LE(jmeno.length, 28);
        hlavicka.writeUInt32LE(posun, 42);
        centralni.push(hlavicka, jmeno);
        posun += 30 + jmeno.length + zabaleno.length;
    }
    const adresar = Buffer.concat(centralni);
    const konec = Buffer.alloc(22);
    konec.writeUInt32LE(0x06054b50, 0);
    konec.writeUInt16LE(soubory.length, 8);
    konec.writeUInt16LE(soubory.length, 10);
    konec.writeUInt32LE(adresar.length, 12);
    konec.writeUInt32LE(posun, 16);
    return Buffer.concat([...casti, adresar, konec]);
}

function textKonfigurace(stav) {
    const radky = [];
    for (const [nazev, polozky, cesta] of [
        ['app.env', stav.konfigurace.aplikace, kontext.APP_ENV_PATH],
        ['server.env', stav.konfigurace.server, kontext.SERVER_ENV_PATH]
    ]) {
        radky.push('# ' + nazev + ' – ' + cesta + (polozky.length ? '' : ' (soubor chybí nebo je prázdný)'));
        for (const p of polozky) radky.push(p.klic + '=' + p.hodnota);
        radky.push('');
    }
    try {
        const theme = JSON.parse(fs.readFileSync(kontext.THEME_PATH, 'utf-8'));
        for (const [k, v] of Object.entries(theme)) {
            if (typeof v === 'string' && v.startsWith('data:')) theme[k] = '(obrázek, ' + v.length + ' znaků)';
        }
        radky.push('# theme.json', JSON.stringify(theme, null, 2));
    } catch (e) { radky.push('# theme.json – nenastaveno'); }
    return radky.join('\n') + '\n';
}

function shrnuti(stav, test) {
    const ano = (b) => b === true ? 'OK' : b === false ? 'CHYBA' : 'nezjištěno';
    const a = stav.aplikace;
    return [
        'GuestBook – diagnostický balíček',
        '================================',
        'Vytvořeno:     ' + cas2Iso(Date.now()),
        'Počítač:       ' + a.hostitel + ' (' + a.os + ')',
        'Verze:         GuestBook ' + a.verze + ' · Electron ' + a.electron + ' · Node ' + a.node,
        'Režim:         ' + stav.rezim.popis + ' – ' + stav.rezim.detail,
        '',
        'API server:    ' + ano(stav.server.zdravi.ok) + ' · ' + stav.server.host + ':' + stav.server.port
            + (stav.server.zdravi.ms != null ? ' · ' + stav.server.zdravi.ms.toFixed(0) + ' ms' : '')
            + (stav.server.zdravi.chyba ? ' · ' + stav.server.zdravi.chyba : ''),
        'Databáze:      ' + ano(stav.databaze.ok) + ' · ' + stav.databaze.nazevTypu + ' ' + stav.databaze.cil
            + (stav.databaze.chyba ? ' · ' + stav.databaze.chyba : ''),
        'Přímý test DB: ' + (test.ok ? 'OK · ' + (test.zprava || '') : 'CHYBA · ' + (test.chyba || '') + (test.technicky ? ' [' + test.technicky + ']' : '')),
        'Správa:        ' + (stav.sprava.adresa || stav.sprava.chyba || '–'),
        'Kiosek:        ' + (stav.kiosek.bezi ? (stav.kiosek.tablet ? 'tablet ' + (stav.kiosek.tablet.pripojen ? 'připojen – ' + stav.kiosek.tablet.nazev : 'odpojen') : 'běží') : 'okno kiosku není otevřené'),
        '',
        'Obsah: stav-systemu.json (kompletní stav), konfigurace.txt (tajné hodnoty skryté), logy/ (posledních ' + POCET_LOGU + ' souborů logu).',
        'Hesla, API klíče, PIN, šifrovací klíč FSS ani Wacom licence v balíčku nejsou.',
        ''
    ].join('\n');
}

async function exportujBalicek(cesta) {
    vyprazdniSoubor();
    const [stav, test] = await Promise.all([stavSystemu(), otestujDatabazi()]);
    stav.testDatabaze = test;
    const soubory = [
        { nazev: 'PRECTETE.txt', data: shrnuti(stav, test) },
        { nazev: 'stav-systemu.json', data: skryjTajnosti(JSON.stringify(stav, null, 2)) },
        { nazev: 'konfigurace.txt', data: textKonfigurace(stav) }
    ];
    if (slozkaLogu) {
        for (let i = POCET_LOGU - 1; i >= 0; i--) {
            const c = cestaLogu(i);
            if (fs.existsSync(c)) soubory.push({ nazev: 'logy/' + path.basename(c), data: skryjTajnosti(fs.readFileSync(c, 'utf-8')) });
        }
    }
    const zip = vytvorZip(soubory);
    fs.mkdirSync(path.dirname(cesta), { recursive: true });
    fs.writeFileSync(cesta, zip);
    zaloguj('main', 'info', 'Diagnostický balíček uložen: ' + cesta + ' (' + Math.round(zip.length / 1024) + ' kB).');
    return { cesta, velikost: zip.length, souboru: soubory.length };
}

function vychoziCestaBalicku() {
    const d = new Date();
    const p = (n) => String(n).padStart(2, '0');
    const nazev = `GuestBook-diagnostika-${os.hostname().replace(/[^\w-]+/g, '')}-${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}.zip`;
    let slozka;
    try { slozka = app.getPath('desktop'); } catch (e) {}
    if (!slozka || !fs.existsSync(slozka)) { try { slozka = app.getPath('downloads'); } catch (e) {} }
    if (!slozka || !fs.existsSync(slozka)) slozka = kontext.KONFIG_DIR;
    return path.join(slozka, nazev);
}

function otevriLadeni() {
    if (oknoLadeni && !oknoLadeni.isDestroyed()) {
        if (oknoLadeni.isMinimized()) oknoLadeni.restore();
        oknoLadeni.show();
        oknoLadeni.focus();
        return oknoLadeni;
    }
    oknoLadeni = new BrowserWindow({
        width: 1480,
        height: 920,
        minWidth: 1100,
        minHeight: 640,
        title: 'Debug konzole – GuestBook',
        backgroundColor: '#F4F6F9',
        autoHideMenuBar: true,
        webPreferences: { nodeIntegration: true, contextIsolation: false, sandbox: false, backgroundThrottling: false }
    });
    oknoLadeni.removeMenu();
    oknoLadeni.loadFile(path.join(kontext.SLOZKA_APLIKACE, 'debug.html'));
    oknoLadeni.on('close', () => { frontaOkna = []; clearTimeout(casovacOkna); casovacOkna = null; });
    oknoLadeni.on('closed', () => { oknoLadeni = null; frontaOkna = []; });
    oknoLadeni.once('ready-to-show', () => { try { oknoLadeni.focus(); } catch (e) {} });
    return oknoLadeni;
}

function cestaPodleId(id) {
    const polozka = seznamCest().find(c => c.id === id);
    return polozka ? polozka.cesta : null;
}

async function provedAkci(akce, parametr) {
    switch (akce) {
        case 'restart-serveru': {
            if (kontext.vzdalenyServer()) return { ok: false, zprava: 'Server běží na jiném počítači – restartujte ho tam.' };
            zaloguj('main', 'info', 'Restart API serveru z debug konzole.');
            const r = await kontext.restartujServer();
            return r.ok ? { ok: true, zprava: 'Server znovu běží na portu ' + r.port + '.' } : { ok: false, zprava: r.chyba || 'Server se nepodařilo spustit.' };
        }
        case 'restart-aplikace':
            zaloguj('main', 'warn', 'Restart aplikace z debug konzole.');
            ukoncuje = true;
            setTimeout(async () => {
                try { await kontext.zastavServerAPockej(); } catch (e) {}
                vyprazdniSoubor();
                kontext.restartujAplikaci();
            }, 300);
            return { ok: true, zprava: 'Aplikace se restartuje…' };
        case 'obnov-kiosek': {
            const k = kontext.hlavniOkno();
            if (!k || k.isDestroyed()) return { ok: false, zprava: 'Okno kiosku není otevřené.' };
            k.webContents.reloadIgnoringCache();
            return { ok: true, zprava: 'Kiosek se znovu načítá.' };
        }
        case 'devtools':
        case 'obnov-okno': {
            const o = vsechnaOkna().find(x => x.id === Number(parametr));
            if (!o || o.isDestroyed()) return { ok: false, zprava: 'Okno už neexistuje.' };
            if (akce === 'obnov-okno') { o.webContents.reload(); return { ok: true, zprava: 'Okno se znovu načítá.' }; }
            if (o.webContents.isDevToolsOpened()) o.webContents.closeDevTools();
            else o.webContents.openDevTools({ mode: 'detach' });
            return { ok: true };
        }
        case 'otevri-cestu': {
            const cesta = cestaPodleId(parametr);
            if (!cesta) return { ok: false, zprava: 'Neznámá cesta.' };
            if (!fs.existsSync(cesta)) {
                if (['logy', 'podpisy'].includes(parametr)) fs.mkdirSync(cesta, { recursive: true });
                else return { ok: false, zprava: 'Soubor zatím neexistuje.' };
            }
            if (fs.statSync(cesta).isDirectory()) {
                const chyba = await shell.openPath(cesta);
                return chyba ? { ok: false, zprava: chyba } : { ok: true };
            }
            shell.showItemInFolder(cesta);
            return { ok: true };
        }
        case 'test-db':
            return otestujDatabazi();
        case 'export': {
            let cesta = parametr;
            if (!cesta) {
                const r = await dialog.showSaveDialog(oknoLadeni && !oknoLadeni.isDestroyed() ? oknoLadeni : undefined, {
                    title: 'Uložit diagnostický balíček',
                    defaultPath: vychoziCestaBalicku(),
                    filters: [{ name: 'ZIP archiv', extensions: ['zip'] }]
                });
                if (r.canceled || !r.filePath) return { ok: false, zruseno: true };
                cesta = r.filePath;
            }
            const vysledek = await exportujBalicek(cesta);
            if (!parametr) shell.showItemInFolder(vysledek.cesta);
            return { ok: true, ...vysledek };
        }
        case 'otevri':
            kontext.otevri(String(parametr || ''));
            return { ok: true };
        case 'kopiruj':
            clipboard.writeText(String(parametr || ''));
            return { ok: true };
        default:
            return { ok: false, zprava: 'Neznámá akce.' };
    }
}

function nastav(k) {
    kontext = k;
    ipcMain.handle('ladeni-historie', () => zaznamy);
    ipcMain.handle('ladeni-vycisti', () => { zaznamy = []; zaloguj('debug', 'info', 'Log v konzoli vyčištěn (soubory na disku zůstávají).'); return true; });
    ipcMain.handle('ladeni-stav', () => stavSystemu());
    ipcMain.handle('ladeni-akce', (e, akce, parametr) => provedAkci(akce, parametr));
    ipcMain.handle('servis-otevri', (e, cil) => { kontext.otevri(String(cil || '')); return true; });
}

zachytKonzoli();
sledujProcesy();

module.exports = { zacni, nastav, zaloguj, otevriLadeni, vsechnaOkna, maskuj, ZAPNOUT_DEVTOOLS };
