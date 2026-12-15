require('dotenv').config();

const { app, BrowserWindow, Tray, Menu, session, ipcMain, dialog } = require('electron');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const https = require('https');
const http = require('http');
const { spawn } = require('child_process');
const ladeni = require('./ladeni');

const VLASTNI_DATA = (() => {
    const prepinac = process.argv.find(a => a.startsWith('--data-dir='));
    const zadano = String(prepinac ? prepinac.slice('--data-dir='.length) : (process.env.GUESTBOOK_DATA_DIR || '')).trim();
    if (!zadano) return null;
    return path.resolve(zadano.replace(/^~(?=$|[\\/])/, require('os').homedir()));
})();
if (VLASTNI_DATA) {
    try { fs.mkdirSync(VLASTNI_DATA, { recursive: true }); } catch (e) {}
    app.setPath('userData', VLASTNI_DATA);
}

const zamekInstance = app.requestSingleInstanceLock();
if (!zamekInstance) {
    const predano = servisniPozadavek(process.argv).cil;
    console.log(predano
        ? 'GuestBook už běží – požadavek „' + predano + '“ byl předán běžící aplikaci.'
        : 'Aplikace už běží (podívejte se na ikonu u hodin). Tahle instance se ukončuje.');
    app.quit();
} else {
    app.on('second-instance', (udalost, argv) => {
        if (prevezmiPozadavekDruheInstance(argv)) return;
        const okno = BrowserWindow.getAllWindows()[0];
        if (okno) {
            if (okno.isMinimized()) okno.restore();
            okno.focus();
            return;
        }
        if (!jeNakonfigurovano()) vytvorPruvodce();
        else if (jeJenServer()) otevriSpravu();
        else vytvorKiosek();
    });
}

app.setPath('sessionData', path.join(app.getPath('userData'), 'session'));

app.commandLine.appendSwitch('webrtc-ip-handling-policy', 'disable_non_proxied_udp');

const SLOZKA_APLIKACE = __dirname;
const SLOZKA_SERVERU = app.isPackaged
    ? path.join(process.resourcesPath, 'API_Server')
    : path.resolve(__dirname, '..', 'API_Server');

const KONFIG_DIR = app.getPath('userData');
try { fs.mkdirSync(KONFIG_DIR, { recursive: true }); } catch (e) {}

const APP_ENV_PATH = path.join(KONFIG_DIR, 'app.env');
const SERVER_ENV_PATH = path.join(KONFIG_DIR, 'server.env');
const THEME_PATH = path.join(KONFIG_DIR, 'theme.json');

function envPath(ktera) {
    return ktera === 'server' ? SERVER_ENV_PATH : APP_ENV_PATH;
}

let hlavniOkno = null;
let oknoSpravy = null;
let tray = null;
let serverProces = null;

function ctiEnvFile(cesta) {
    const out = {};
    if (!fs.existsSync(cesta)) return out;
    for (const line of fs.readFileSync(cesta, 'utf-8').split(/\r?\n/)) {
        const t = line.trim();
        if (!t || t.startsWith('#')) continue;
        const i = t.indexOf('=');
        if (i === -1) continue;
        out[t.slice(0, i).trim()] = t.slice(i + 1).trim();
    }
    return out;
}

function zapisEnvFile(cesta, hodnoty) {
    try { fs.mkdirSync(path.dirname(cesta), { recursive: true }); } catch (e) {}
    const vysledek = { ...ctiEnvFile(cesta), ...hodnoty };
    const radky = Object.entries(vysledek)
        .filter(([, v]) => v !== undefined && v !== null)
        .map(([k, v]) => `${k}=${v}`);
    fs.writeFileSync(cesta, radky.join('\n') + '\n', 'utf-8');
    return cesta;
}

function migrujStareEnv() {
    try {
        const stareApp = path.join(SLOZKA_APLIKACE, '.env');
        if (fs.existsSync(stareApp)) {
            const stare = ctiEnvFile(stareApp);
            if (!fs.existsSync(APP_ENV_PATH)) {
                zapisEnvFile(APP_ENV_PATH, stare);
            } else {
                const aktualni = ctiEnvFile(APP_ENV_PATH);
                const doplnit = {};
                for (const [k, v] of Object.entries(stare)) {
                    if (v && (aktualni[k] === undefined || aktualni[k] === '')) doplnit[k] = v;
                }
                if (Object.keys(doplnit).length) zapisEnvFile(APP_ENV_PATH, doplnit);
            }
        }
    } catch (e) {}
    try {
        const stareSrv = path.join(SLOZKA_SERVERU, '.env');
        if (fs.existsSync(stareSrv)) {
            const stare = ctiEnvFile(stareSrv);
            if (!fs.existsSync(SERVER_ENV_PATH)) {
                zapisEnvFile(SERVER_ENV_PATH, stare);
            } else {
                const aktualni = ctiEnvFile(SERVER_ENV_PATH);
                const doplnit = {};
                for (const [k, v] of Object.entries(stare)) {
                    if (v && (aktualni[k] === undefined || aktualni[k] === '')) doplnit[k] = v;
                }
                if (Object.keys(doplnit).length) zapisEnvFile(SERVER_ENV_PATH, doplnit);
            }
        }
    } catch (e) {}
}

function jeNakonfigurovano() {
    const ea = ctiEnvFile(APP_ENV_PATH);
    return ea.NAKONFIGUROVANO === '1' || !!ea.API_KEY;
}

function rezimZarizeni() {
    return ctiEnvFile(APP_ENV_PATH).REZIM || '';
}
function jeJenServer() {
    return rezimZarizeni() === 'server';
}

function vzdalenyServer() {
    const ea = ctiEnvFile(APP_ENV_PATH);
    if (ea.SPUSTIT_SERVER === '1' || serverProces || jeJenServer()) return null;
    const host = ea.API_HOST;
    if (!host || host === '127.0.0.1' || host === 'localhost') return null;
    const es = ctiEnvFile(SERVER_ENV_PATH);
    return { host, port: Number(es.PORT || ea.PORT) || 3000, klic: ea.API_KEY || '' };
}

function zapisKlicDoSouboru(cesta, klic) {
    try {
        if (!fs.existsSync(cesta)) return false;
        let text = fs.readFileSync(cesta, 'utf-8');
        const bezpecny = klic.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        if (new RegExp('^\\s*API_KEY\\s*=\\s*' + bezpecny + '\\s*$', 'm').test(text)) return false;
        if (/^\s*API_KEY\s*=.*$/m.test(text)) text = text.replace(/^\s*API_KEY\s*=.*$/m, 'API_KEY=' + klic);
        else text += (text.endsWith('\n') ? '' : '\n') + 'API_KEY=' + klic + '\n';
        fs.writeFileSync(cesta, text, 'utf-8');
        return true;
    } catch (e) { return false; }
}

function srovnejApiKlice() {
    try {
        const ea = ctiEnvFile(APP_ENV_PATH);
        const es = ctiEnvFile(SERVER_ENV_PATH);
        const oprava = {};
        const lokalniServer = ea.SPUSTIT_SERVER === '1'
            || !ea.API_HOST || ea.API_HOST === '127.0.0.1' || ea.API_HOST === 'localhost';
        if (es.API_KEY && lokalniServer && ea.API_KEY !== es.API_KEY) {
            oprava.API_KEY = es.API_KEY;
            console.log('API klíč aplikace se lišil od lokálního serveru – srovnán podle server.env.');
        }
        if (ea.SPUSTIT_SERVER === '1' && ea.API_HOST && ea.API_HOST !== '127.0.0.1' && ea.API_HOST !== 'localhost') {
            oprava.API_HOST = '127.0.0.1';
            console.log('API_HOST přepnut na 127.0.0.1 (server běží lokálně, adresa ' + ea.API_HOST + ' se nepoužije).');
        }
        if (Object.keys(oprava).length) zapisEnvFile(APP_ENV_PATH, oprava);
        if (es.API_KEY && lokalniServer) {
            if (zapisKlicDoSouboru(path.join(SLOZKA_APLIKACE, '.env'), es.API_KEY)) {
                console.log('API klíč sjednocen i v App_ELek/.env.');
            }
            if (zapisKlicDoSouboru(path.join(SLOZKA_SERVERU, '.env'), es.API_KEY)) {
                console.log('API klíč sjednocen i v API_Server/.env.');
            }
        }
    } catch (e) {}
}

function ctiTheme() {
    try { return JSON.parse(fs.readFileSync(THEME_PATH, 'utf-8')); } catch (e) { return {}; }
}

function argKonfigDir() {
    return '--konfig-dir=' + KONFIG_DIR;
}

function vytvorKiosek() {
    hlavniOkno = new BrowserWindow({
        width: 1280,
        height: 800,
        fullscreen: true,
        autoHideMenuBar: true,
        webPreferences: {
            nodeIntegration: true,
            contextIsolation: false,
            sandbox: false,
            additionalArguments: [argKonfigDir()]
        }
    });
    hlavniOkno.removeMenu();
    hlavniOkno.loadFile(path.join(SLOZKA_APLIKACE, 'www', 'index.html'));
    hlavniOkno.on('closed', () => { hlavniOkno = null; });
}

function vytvorPruvodce() {
    const okno = new BrowserWindow({
        width: 1200,
        height: 800,
        minWidth: 960,
        minHeight: 640,
        autoHideMenuBar: true,
        backgroundColor: '#F4F6F9',
        title: 'Průvodce instalací – GuestBook',
        webPreferences: {
            nodeIntegration: true,
            contextIsolation: false,
            sandbox: false,
            additionalArguments: [argKonfigDir()]
        }
    });
    okno.removeMenu();
    okno.loadFile(path.join(SLOZKA_APLIKACE, 'pruvodce.html'));
    return okno;
}

let oknoNastaveni = null;
function vytvorNastaveni() {
    if (oknoNastaveni && !oknoNastaveni.isDestroyed()) { oknoNastaveni.focus(); return oknoNastaveni; }
    oknoNastaveni = new BrowserWindow({
        width: 1360,
        height: 860,
        minWidth: 1080,
        minHeight: 680,
        autoHideMenuBar: true,
        title: 'Nastavení kiosku',
        webPreferences: {
            nodeIntegration: true,
            contextIsolation: false,
            sandbox: false,
            additionalArguments: [argKonfigDir()]
        }
    });
    oknoNastaveni.removeMenu();
    oknoNastaveni.loadFile(path.join(SLOZKA_APLIKACE, 'nastaveni.html'));
    oknoNastaveni.on('closed', () => { oknoNastaveni = null; });
    return oknoNastaveni;
}

function dotazNaApi(cil, cesta, metoda, telo) {
    return new Promise((resolve, reject) => {
        const data = telo ? JSON.stringify(telo) : null;
        const req = http.request({
            method: metoda || 'GET', hostname: cil.host, port: cil.port, path: cesta,
            headers: {
                'x-api-key': cil.klic,
                ...(data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {})
            },
            timeout: 6000
        }, res => {
            let text = '';
            res.on('data', d => text += d);
            res.on('end', () => {
                try { resolve(JSON.parse(text)); }
                catch (e) { reject(new Error('Server odpověděl nečekaně (' + res.statusCode + ').')); }
            });
        });
        req.on('timeout', () => { req.destroy(); reject(new Error('Server neodpovídá.')); });
        req.on('error', e => reject(e));
        if (data) req.write(data);
        req.end();
    });
}

async function adresaSpravy() {
    const es = ctiEnvFile(SERVER_ENV_PATH);
    const ea = ctiEnvFile(APP_ENV_PATH);
    const port = es.ADMIN_PORT || ea.ADMIN_PORT || 8889;
    const cesta = es.ADMIN_PATH || '/sprava';
    const cil = vzdalenyServer();
    if (!cil) return `http://127.0.0.1:${port}${cesta}`;
    const odpoved = await dotazNaApi(cil, '/api/sprava-adresa', 'GET');
    if (!odpoved.cesta) throw new Error('Server aktuální adresu správy nevrátil.');
    return `http://${cil.host}:${odpoved.port || 8889}${odpoved.cesta}`;
}

async function otevriSpravu() {
    if (oknoSpravy && !oknoSpravy.isDestroyed()) { oknoSpravy.focus(); return; }
    let adresa;
    try {
        adresa = await adresaSpravy();
    } catch (e) {
        dialog.showErrorBox('Správa není dostupná',
            'Nepodařilo se od serveru zjistit adresu správy.\n\n' + e.message
            + '\n\nZkontrolujte, že API server běží a kiosek je s ním spárovaný (Nastavení → Systém).');
        return;
    }
    oknoSpravy = new BrowserWindow({
        width: 1100,
        height: 780,
        autoHideMenuBar: true,
        title: 'Správa',
        webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true }
    });
    oknoSpravy.removeMenu();
    oknoSpravy.loadURL(adresa).catch(() => {
        dialog.showErrorBox('Správa není dostupná', 'Server neběží nebo je jinde v síti. Zkontrolujte, že API server je spuštěný.');
    });
    oknoSpravy.on('closed', () => { oknoSpravy = null; });
}

let serverLog = [];
let serverPosledniChyba = null;

function pridejDoServerLogu(text) {
    for (const radek of String(text).split(/\r?\n/)) {
        if (!radek.trim()) continue;
        serverLog.push(radek.trim());
    }
    if (serverLog.length > 120) serverLog = serverLog.slice(-120);
}

function spustServer() {
    if (serverProces) return true;
    const serverJs = path.join(SLOZKA_SERVERU, 'server.js');
    if (!fs.existsSync(serverJs)) {
        serverPosledniChyba = 'Soubor server.js nebyl nalezen (' + serverJs + ').';
        return false;
    }
    serverPosledniChyba = null;
    const nodePath = [
        path.join(SLOZKA_SERVERU, 'node_modules'),
        path.join(SLOZKA_APLIKACE, 'node_modules'),
        process.env.NODE_PATH || ''
    ].filter(Boolean).join(path.delimiter);
    serverProces = spawn(process.execPath, [serverJs], {
        cwd: SLOZKA_SERVERU,
        env: {
            ...process.env,
            ELECTRON_RUN_AS_NODE: '1',
            SERVER_ENV_PATH,
            NODE_PATH: nodePath,
            SIGNATURES_DIR: path.join(KONFIG_DIR, 'signatures')
        },
        stdio: ['ignore', 'pipe', 'pipe']
    });
    serverProces.stdout.on('data', d => { const t = String(d).trim(); console.log('[server]', t); pridejDoServerLogu(t); });
    serverProces.stderr.on('data', d => {
        const t = String(d).trim();
        console.error('[server]', t);
        pridejDoServerLogu(t);
        const radky = t.split(/\r?\n/).filter(r => r.trim());
        if (radky.length) serverPosledniChyba = radky[radky.length - 1];
    });
    serverProces.on('exit', code => {
        console.log('[server] skoncil, kod', code);
        if (code !== 0 && !serverPosledniChyba) serverPosledniChyba = 'Server skončil s kódem ' + code + '.';
        serverProces = null;
    });
    serverProces.on('error', e => {
        console.error('[server] spusteni selhalo:', e.message);
        serverProces = null;
        serverPosledniChyba = 'Server se nepodařilo spustit: ' + e.message;
    });
    return true;
}

function serverPort() {
    const es = ctiEnvFile(SERVER_ENV_PATH);
    return Number(es.PORT) || 3000;
}

function zkusZdravi(port) {
    return new Promise(resolve => {
        const req = http.get({ host: '127.0.0.1', port, path: '/health', timeout: 1500 }, res => {
            res.resume();
            resolve(res.statusCode === 200);
        });
        req.on('error', () => resolve(false));
        req.on('timeout', () => { req.destroy(); resolve(false); });
    });
}

async function pockejNaServer(maxMs = 10000) {
    const port = serverPort();
    const zacatek = Date.now();
    while (Date.now() - zacatek < maxMs) {
        if (await zkusZdravi(port)) return { ok: true, port };
        if (!serverProces) break;
        await new Promise(r => setTimeout(r, 400));
    }
    return {
        ok: false,
        port,
        chyba: serverPosledniChyba || (serverProces ? 'Server běží, ale neodpovídá na portu ' + port + '.' : 'Server se nespustil.'),
        log: serverLog.slice(-15)
    };
}

function zastavServer() {
    if (!serverProces) return;
    try { serverProces.kill('SIGINT'); } catch (e) {}
    serverProces = null;
}

function ikonaKrizek() {
    const { nativeImage } = require('electron');
    const R = 36, buf = Buffer.alloc(R * R * 4);
    const [cr, cg, cb] = TEMA.hexNaRgb(TEMA.efektivniBarvy(ctiTheme()).akcent);
    const bod = (x, y) => { const i = (y * R + x) * 4; buf[i] = cb; buf[i + 1] = cg; buf[i + 2] = cr; buf[i + 3] = 255; };
    const stred = R / 2, tl = 2, mezera = 4;
    for (let p = 2; p < R - 2; p++) {
        if (Math.abs(p - stred + 0.5) < mezera) continue;
        for (let w = -tl; w < tl; w++) { bod(p, Math.floor(stred) + w); bod(Math.floor(stred) + w, p); }
    }
    return nativeImage.createFromBitmap(buf, { width: R, height: R, scaleFactor: 2 });
}

function trayIkona() {
    const { nativeImage } = require('electron');
    const t = ctiTheme();
    const kandidati = [];
    if (t.logo && /\.(png|jpe?g)$/i.test(t.logo)) kandidati.push(t.logo);
    kandidati.push(
        path.join(SLOZKA_APLIKACE, 'build', 'ikona.png'),
        path.join(SLOZKA_APLIKACE, 'www', 'ikona.png')
    );
    for (const cesta of kandidati) {
        try {
            if (!fs.existsSync(cesta)) continue;
            const obrazek = nativeImage.createFromPath(cesta);
            if (obrazek.isEmpty()) continue;
            const { width, height } = obrazek.getSize();
            if (cesta === t.logo && width / height > 1.6) continue;
            return obrazek.resize(width >= height ? { width: 22, quality: 'best' } : { height: 22, quality: 'best' });
        } catch (e) {}
    }
    try { return ikonaKrizek(); } catch (e) { return null; }
}

function obnovTrayIkonu() {
    try {
        if (!tray || (tray.isDestroyed && tray.isDestroyed())) return;
        const ikona = trayIkona();
        if (ikona) tray.setImage(ikona);
        const nazev = ctiTheme().companyName || 'GuestBook';
        tray.setToolTip(nazev === 'GuestBook' ? 'GuestBook' : nazev + ' – GuestBook');
    } catch (e) {}
}

function trayMenu() {
    const polozky = [];
    if (!jeJenServer()) {
        polozky.push({ label: 'Kiosek', click: () => { if (!hlavniOkno) vytvorKiosek(); else hlavniOkno.focus(); } });
    }
    polozky.push(
        { label: 'Nastavení', click: vytvorNastaveni },
        { label: 'Správa', click: otevriSpravu }
    );
    if (!jeNakonfigurovano()) polozky.push({ label: 'Průvodce instalací', click: vytvorPruvodce });
    polozky.push({ type: 'separator' });
    if (!jeJenServer()) polozky.push({ label: 'Diagnostika kiosku', click: () => otevriServisniCil('diagnostika') });
    polozky.push(
        { label: 'Debug konzole', click: () => otevriServisniCil('debug') },
        { type: 'separator' },
        { label: 'Restartovat aplikaci', click: () => restartujAplikaciBezpecne() },
        { label: 'Ukončit', click: () => app.quit() }
    );
    return Menu.buildFromTemplate(polozky);
}

function obnovTrayMenu() {
    if (tray) try { tray.setContextMenu(trayMenu()); } catch (e) {}
}

function vytvorTray() {
    try {
        const ikona = trayIkona();
        if (!ikona) return;
        tray = new Tray(ikona);
    } catch (e) { return; }
    const nazev = ctiTheme().companyName || 'GuestBook';
    tray.setToolTip(nazev === 'GuestBook' ? 'GuestBook' : nazev + ' – GuestBook');
    tray.setContextMenu(trayMenu());
}

const TEMA = require(path.join(__dirname, 'www', 'tema.js'));
const UA_PROHLIZEC = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36';

function stahniText(url, limit = 400000, presmerovani = 0) {
    return new Promise((resolve, reject) => {
        if (presmerovani > 5) return reject(new Error('Příliš mnoho přesměrování.'));
        const klient = url.startsWith('https') ? https : http;
        const req = klient.get(url, { timeout: 8000, headers: { 'User-Agent': UA_PROHLIZEC, 'Accept-Language': 'cs,en;q=0.8' } }, res => {
            if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
                const dalsi = new URL(res.headers.location, url).href;
                res.resume();
                return stahniText(dalsi, limit, presmerovani + 1).then(resolve, reject);
            }
            if (res.statusCode >= 400) { res.resume(); return reject(new Error('Web odpověděl chybou ' + res.statusCode + '.')); }
            let data = '';
            res.setEncoding('utf-8');
            res.on('data', ch => { data += ch; if (data.length > limit) { req.destroy(); resolve(data); } });
            res.on('end', () => resolve(data));
        });
        req.on('timeout', () => { req.destroy(); reject(new Error('Web neodpověděl včas.')); });
        req.on('error', er => reject(new Error(er.code === 'ENOTFOUND' ? 'Adresa webu neexistuje nebo není dostupná.' : er.message)));
    });
}

function stahniBuffer(url, presmerovani = 0) {
    return new Promise((resolve, reject) => {
        if (presmerovani > 5) return reject(new Error('Příliš mnoho přesměrování.'));
        const klient = url.startsWith('https') ? https : http;
        const req = klient.get(url, { timeout: 10000, headers: { 'User-Agent': UA_PROHLIZEC } }, res => {
            if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
                const dalsi = new URL(res.headers.location, url).href;
                res.resume();
                return stahniBuffer(dalsi, presmerovani + 1).then(resolve, reject);
            }
            if (res.statusCode !== 200) { res.resume(); return reject(new Error('HTTP ' + res.statusCode)); }
            const kusy = [];
            let delka = 0;
            res.on('data', ch => { kusy.push(ch); delka += ch.length; if (delka > 6 * 1024 * 1024) req.destroy(); });
            res.on('end', () => resolve({ buffer: Buffer.concat(kusy), contentType: res.headers['content-type'] || '' }));
        });
        req.on('timeout', () => { req.destroy(); reject(new Error('Časový limit vypršel.')); });
        req.on('error', reject);
    });
}

const RAMCOVE_BARVY = new Set(['#007bff', '#0d6efd', '#6c757d', '#28a745', '#198754', '#dc3545', '#ffc107', '#17a2b8', '#0dcaf0', '#6610f2', '#6f42c1', '#e83e8c', '#d63384', '#fd7e14', '#20c997', '#2271b1', '#0073aa', '#00a0d2', '#3858e9', '#1e73be', '#32373c', '#cf2e2e', '#ff6900', '#fcb900', '#7bdcb5', '#00d084', '#8ed1fc', '#0693e3', '#abb8c3', '#eb144c', '#f78da7', '#9b51e0']);

function barvyZCss(html, css) {
    const text = html + '\n' + css;
    const vysledek = { themeColor: null, promenne: [], caste: [] };
    let m = html.match(/<meta[^>]+name=["']theme-color["'][^>]*content=["']([^"']+)["']/i)
        || html.match(/<meta[^>]+content=["']([^"']+)["'][^>]*name=["']theme-color["']/i);
    if (m && TEMA.jeHex(m[1])) vysledek.themeColor = TEMA.normalizujHex(m[1]);
    const reProm = /--([\w-]*(?:primary|brand|main|accent|secondary|highlight)[\w-]*)\s*:\s*(#[0-9a-fA-F]{6}\b|#[0-9a-fA-F]{3}\b)/gi;
    while ((m = reProm.exec(text)) !== null) {
        const hex = TEMA.normalizujHex(m[2]);
        if (!hex || RAMCOVE_BARVY.has(hex) || TEMA.hexNaLch(hex)[1] < 18) continue;
        if (!vysledek.promenne.some(p => p.nazev === m[1].toLowerCase())) vysledek.promenne.push({ nazev: m[1].toLowerCase(), hex });
    }
    const pocty = new Map();
    const reHex = /#([0-9a-fA-F]{6}|[0-9a-fA-F]{3})\b/g;
    while ((m = reHex.exec(text)) !== null) {
        const hex = TEMA.normalizujHex(m[0]);
        if (hex) pocty.set(hex, (pocty.get(hex) || 0) + 1);
    }
    const reRgb = /rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})\s*(?:,\s*(?:1|1\.0|0?\.9\d*))?\s*\)/g;
    while ((m = reRgb.exec(text)) !== null) {
        const hex = TEMA.rgbNaHex([+m[1], +m[2], +m[3]]);
        pocty.set(hex, (pocty.get(hex) || 0) + 1);
    }
    vysledek.caste = [...pocty.entries()]
        .map(([hex, n]) => { const [L, C] = TEMA.hexNaLch(hex); return { hex, n, L, C }; })
        .filter(k => k.C >= 18 && k.L > 12 && k.L < 90 && !RAMCOVE_BARVY.has(k.hex))
        .sort((a, b) => b.n - a.n)
        .slice(0, 8);
    return vysledek;
}

function najdiLoga(html, zakladUrl) {
    const kandidati = [];
    const pridej = (typ, hodnota, vaha) => {
        if (!hodnota) return;
        if (typ === 'url') {
            try { hodnota = new URL(hodnota.replace(/&amp;/g, '&'), zakladUrl).href; } catch (e) { return; }
            if (/^data:/i.test(hodnota) && !/^data:image\//i.test(hodnota)) return;
        }
        if (kandidati.some(k => k.hodnota === hodnota)) return;
        kandidati.push({ typ, hodnota, vaha });
    };
    const hlavicka = (html.match(/<header[\s\S]{0,60000}?<\/header>/i) || [''])[0];
    const obrazky = (zdroj, vaha) => {
        const re = /<img\b[^>]*>/gi;
        let m;
        while ((m = re.exec(zdroj)) !== null) {
            const tag = m[0];
            const src = (tag.match(/\ssrc=["']([^"']+)["']/i) || [])[1] || (tag.match(/\sdata-src=["']([^"']+)["']/i) || [])[1];
            if (!src) continue;
            const logoVeJmene = /logo/i.test(tag);
            if (logoVeJmene) pridej('url', src, vaha + 3);
            else if (vaha >= 5) pridej('url', src, vaha - 2);
        }
    };
    obrazky(hlavicka, 6);
    obrazky(html, 3);
    const reSvg = /<svg\b[\s\S]{0,40000}?<\/svg>/gi;
    let m;
    while ((m = reSvg.exec(hlavicka || html)) !== null) {
        const svg = m[0];
        const pred = (hlavicka || html).slice(Math.max(0, m.index - 300), m.index);
        if (/logo/i.test(svg.slice(0, 400)) || /logo/i.test(pred)) { pridej('svg', svg, 7); break; }
    }
    const meta = [
        [/rel=["']apple-touch-icon(?:-precomposed)?["'][^>]*href=["']([^"']+)["']/i, 2.5],
        [/href=["']([^"']+)["'][^>]*rel=["']apple-touch-icon(?:-precomposed)?["']/i, 2.5],
        [/rel=["'](?:shortcut )?icon["'][^>]*href=["']([^"']+\.(?:svg|png)[^"']*)["']/i, 2],
        [/property=["']og:logo["'][^>]*content=["']([^"']+)["']/i, 5],
        [/property=["']og:image["'][^>]*content=["']([^"']+)["']/i, 1],
        [/content=["']([^"']+)["'][^>]*property=["']og:image["']/i, 1]
    ];
    for (const [re, vaha] of meta) { const x = html.match(re); if (x) pridej('url', x[1], vaha); }
    return kandidati.sort((a, b) => b.vaha - a.vaha).slice(0, 5);
}

function dekodujEntity(text) {
    const pojmenovane = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
    return String(text || '')
        .replace(/&#x([0-9a-f]+);/gi, (m, h) => String.fromCodePoint(parseInt(h, 16)))
        .replace(/&#(\d+);/g, (m, d) => String.fromCodePoint(Number(d)))
        .replace(/&([a-z]+);/gi, (m, k) => pojmenovane[k.toLowerCase()] !== undefined ? pojmenovane[k.toLowerCase()] : m);
}

function najdiNazevFirmy(html) {
    let m = html.match(/property=["']og:site_name["'][^>]*content=["']([^"']+)["']/i);
    if (m) return dekodujEntity(m[1]).trim().slice(0, 120);
    m = html.match(/<title[^>]*>([^<]+)<\/title>/i);
    if (m) return dekodujEntity(m[1]).split(/[|\-–—·]/)[0].trim().slice(0, 120);
    return '';
}

function jeFontNazev(v) {
    return TEMA.jePlatnyNazevPisma(v)
        && !/^(sans-serif|serif|monospace|inherit|initial|unset|system-ui|arial|helvetica|-apple-system|blinkmacsystemfont)$/i.test(v.trim());
}

function pixelyObrazku(dataUrl, max = 180) {
    return new Promise(resolve => {
        let okno;
        try {
            okno = new BrowserWindow({
                show: false, width: 240, height: 240,
                webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false }
            });
        } catch (e) { return resolve(null); }
        let hotovo = false;
        const konec = v => {
            if (hotovo) return;
            hotovo = true;
            clearTimeout(pojistka);
            try { okno.destroy(); } catch (e) {}
            resolve(v);
        };
        const pojistka = setTimeout(() => konec(null), 9000);
        const kod = '(' + TEMA.pixelyZDataUrl.toString() + ')(' + JSON.stringify(dataUrl) + ', document, ' + Number(max) + ')'
            + '.then(r => r && { sirka: r.sirka, vyska: r.vyska, data: Array.from(r.data) })';
        okno.loadURL('about:blank')
            .then(() => okno.webContents.executeJavaScript(kod))
            .then(r => konec(r && r.data ? { sirka: r.sirka, vyska: r.vyska, data: Uint8ClampedArray.from(r.data) } : null))
            .catch(() => konec(null));
    });
}

function pixelyZNativeImage(obraz, sirka = 200) {
    try {
        if (!obraz || obraz.isEmpty()) return null;
        const maly = obraz.getSize().width > sirka ? obraz.resize({ width: sirka, quality: 'good' }) : obraz;
        const { width, height } = maly.getSize();
        const bgra = maly.toBitmap();
        const rgba = new Uint8ClampedArray(width * height * 4);
        for (let i = 0; i < width * height * 4; i += 4) {
            rgba[i] = bgra[i + 2]; rgba[i + 1] = bgra[i + 1]; rgba[i + 2] = bgra[i]; rgba[i + 3] = bgra[i + 3];
        }
        return { sirka: width, vyska: height, data: rgba };
    } catch (e) { return null; }
}

async function analyzaLoga(dataUrl) {
    let px = await pixelyObrazku(dataUrl);
    if (!px && /^data:image\/(png|jpe?g)/i.test(dataUrl)) {
        const { nativeImage } = require('electron');
        px = pixelyZNativeImage(nativeImage.createFromDataURL(dataUrl), 180);
    }
    if (!px) return null;
    return TEMA.analyzujPixely(px.data, px.sirka, px.vyska);
}

async function paletaZLoga(dataUrl) {
    const an = await analyzaLoga(dataUrl);
    return an ? TEMA.vysledekZAnalyzy(an) : null;
}

function screenshotWebu(url) {
    return new Promise((resolve) => {
        let hotovo = false;
        const okno = new BrowserWindow({
            width: 1280, height: 900, show: false,
            webPreferences: {
                offscreen: true,
                sandbox: true,
                nodeIntegration: false,
                contextIsolation: true,
                backgroundThrottling: false
            }
        });
        try { okno.webContents.setUserAgent(UA_PROHLIZEC); } catch (e) {}
        try { okno.webContents.setAudioMuted(true); } catch (e) {}
        const konec = (img) => {
            if (hotovo) return;
            hotovo = true;
            try { okno.destroy(); } catch (e) {}
            resolve(img && !img.isEmpty() ? img : null);
        };
        const zachyt = async () => {
            try { konec(await okno.webContents.capturePage()); } catch (e) { konec(null); }
        };
        const pojistka = setTimeout(zachyt, 10000);
        okno.webContents.once('did-finish-load', () => setTimeout(() => { clearTimeout(pojistka); zachyt(); }, 2200));
        okno.webContents.once('did-fail-load', () => { clearTimeout(pojistka); konec(null); });
        okno.loadURL(url).catch(() => { clearTimeout(pojistka); konec(null); });
    });
}

function najdiFontZCss(html, css) {
    const text = html + '\n' + css;
    let m = text.match(/fonts\.googleapis\.com\/css2?\?[^"')]*family=([^&:"')]+)/i);
    if (m) {
        const f = decodeURIComponent(m[1]).replace(/\+/g, ' ').trim();
        if (jeFontNazev(f)) return f;
    }
    const pocty = new Map();
    const re = /font-family\s*:\s*([^;}"]+)/gi;
    while ((m = re.exec(text)) !== null) {
        const prvni = m[1].split(',')[0].trim().replace(/^["']|["']$/g, '');
        if (!jeFontNazev(prvni)) continue;
        if (/^(Segoe UI|Times|Times New Roman|Georgia|Verdana|Tahoma|var\(.*)$/i.test(prvni)) continue;
        if (/icon|awesome|glyph|material symbols|dashicons|swiper|slick/i.test(prvni)) continue;
        pocty.set(prvni, (pocty.get(prvni) || 0) + 1);
    }
    const top = [...pocty.entries()].sort((a, b) => b[1] - a[1])[0];
    return top ? top[0] : null;
}

function jeHex(v) { return TEMA.jeHex(v); }

function priponaObrazku(contentType, url, buffer) {
    const zUrl = (String(url).split('?')[0].match(/\.(png|jpg|jpeg|svg|webp|ico)$/i) || [null, ''])[1].toLowerCase();
    if (zUrl) return zUrl === 'jpeg' ? 'jpg' : zUrl;
    if (/svg/i.test(contentType)) return 'svg';
    if (/jpe?g/i.test(contentType)) return 'jpg';
    if (/webp/i.test(contentType)) return 'webp';
    if (/icon/i.test(contentType)) return 'ico';
    if (buffer && buffer.slice(0, 200).toString('utf-8').includes('<svg')) return 'svg';
    return 'png';
}

function mimeObrazku(pripona) {
    return { svg: 'image/svg+xml', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', ico: 'image/x-icon' }[pripona] || 'image/png';
}

function ulozKopiiLoga(zdroj) {
    let buffer, pripona;
    if (zdroj.dataUrl) {
        const m = String(zdroj.dataUrl).match(/^data:image\/(png|jpeg|jpg|svg\+xml|webp|x-icon|vnd\.microsoft\.icon);base64,(.+)$/);
        if (!m) throw new Error('Tento soubor není podporovaný obrázek. Použijte PNG, JPG, SVG nebo WebP.');
        pripona = m[1] === 'svg+xml' ? 'svg' : m[1] === 'jpeg' ? 'jpg' : /icon/.test(m[1]) ? 'ico' : m[1];
        buffer = Buffer.from(m[2], 'base64');
    } else {
        const src = String(zdroj.cesta || '');
        pripona = path.extname(src).slice(1).toLowerCase().replace('jpeg', 'jpg');
        if (!['png', 'jpg', 'svg', 'webp', 'ico'].includes(pripona)) throw new Error('Tento soubor není podporovaný obrázek. Použijte PNG, JPG, SVG nebo WebP.');
        if (path.dirname(path.resolve(src)) === path.resolve(KONFIG_DIR)) return src;
        buffer = fs.readFileSync(src);
    }
    if (buffer.length > 4 * 1024 * 1024) throw new Error('Logo je větší než 4 MB. Použijte menší soubor.');
    const cil = path.join(KONFIG_DIR, 'logo-' + Date.now() + '.' + pripona);
    fs.writeFileSync(cil, buffer);
    return cil;
}

function uklidStaraLoga(t) {
    try {
        const pouzite = new Set([t.logo, t.tabletObrazek].filter(Boolean).map(p => path.resolve(p)));
        for (const f of fs.readdirSync(KONFIG_DIR)) {
            if (!/^logo-\d{10,}\.(png|jpg|svg|webp|ico)$/i.test(f)) continue;
            const plna = path.join(KONFIG_DIR, f);
            if (pouzite.has(path.resolve(plna))) continue;
            if (Date.now() - fs.statSync(plna).mtimeMs < 10 * 60 * 1000) continue;
            fs.rmSync(plna, { force: true });
        }
    } catch (e) {}
}

const pripravovanaPisma = new Set();
async function pripravPismo(nazev) {
    if (!TEMA.jePlatnyNazevPisma(nazev) || TEMA.jeLokalniPismo(nazev)) return false;
    const slozka = path.join(KONFIG_DIR, 'pisma', TEMA.slugPisma(nazev));
    const cssCesta = path.join(slozka, 'pismo.css');
    if (fs.existsSync(cssCesta)) return true;
    if (pripravovanaPisma.has(nazev)) return false;
    pripravovanaPisma.add(nazev);
    try {
        for (const url of TEMA.googleUrlyPisma(nazev)) {
            let css;
            try { css = await stahniText(url, 300000); } catch (e) { continue; }
            if (!/@font-face/.test(css)) continue;
            const odkazy = [...new Set([...css.matchAll(/url\((https:\/\/fonts\.gstatic\.com\/[^)]+)\)/g)].map(m => m[1]))];
            if (!odkazy.length || odkazy.length > 40) continue;
            fs.mkdirSync(slozka, { recursive: true });
            const mapa = new Map();
            let i = 0;
            for (const u of odkazy) {
                const { buffer } = await stahniBuffer(u);
                const jmeno = 'p' + (i++) + path.extname(u.split('?')[0]);
                fs.writeFileSync(path.join(slozka, jmeno), buffer);
                mapa.set(u, jmeno);
            }
            css = css.replace(/url\((https:\/\/fonts\.gstatic\.com\/[^)]+)\)/g, (m, u) => 'url(' + mapa.get(u) + ')');
            fs.writeFileSync(cssCesta + '.tmp', css, 'utf-8');
            fs.renameSync(cssCesta + '.tmp', cssCesta);
            return true;
        }
    } catch (e) {
        console.warn('pismo ' + nazev + ' se nepodarilo ulozit pro offline provoz:', e.message);
    } finally { pripravovanaPisma.delete(nazev); }
    return false;
}



ipcMain.handle('cesty', () => ({
    platforma: process.platform,
    sqliteVychozi: SQLITE_VYCHOZI,
    aplikace: SLOZKA_APLIKACE,
    server: SLOZKA_SERVERU,
    konfig: KONFIG_DIR,
    serverExistuje: fs.existsSync(path.join(SLOZKA_SERVERU, 'server.js'))
}));

ipcMain.handle('env-cti', (e, ktera) => ctiEnvFile(envPath(ktera)));

ipcMain.handle('env-zapis', (e, ktera, hodnoty) => zapisEnvFile(envPath(ktera), hodnoty));

ipcMain.handle('klic', (e, delka) => crypto.randomBytes(delka || 24).toString('hex'));

const ZALOHA_SOUBOR = path.join(KONFIG_DIR, 'zaloha_offline.json');
ipcMain.handle('zaloha-cti', () => {
    try { return JSON.parse(fs.readFileSync(ZALOHA_SOUBOR, 'utf-8')); }
    catch (e) { return null; }
});
ipcMain.handle('zaloha-zapis', (e, data) => {
    const tmp = ZALOHA_SOUBOR + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(data));
    fs.renameSync(tmp, ZALOHA_SOUBOR);
    return true;
});

const STITEK_FORMATY = Object.freeze({
    '62x100': { sirka: 62000, vyska: 100000, okno: [235, 378] },
    'a6': { sirka: 105000, vyska: 148000, okno: [397, 560] }
});

function nastaveniStitku() {
    const ea = ctiEnvFile(APP_ENV_PATH);
    const format = String(ea.STITEK_FORMAT || '').trim().toLowerCase() === 'a6' ? 'a6' : '62x100';
    return { format, tiskarna: String(ea.STITEK_TISKARNA || '').trim() };
}

async function pripravStitek(data, format) {
    const [w, h] = STITEK_FORMATY[format].okno;
    const okno = new BrowserWindow({
        show: false, width: w, height: h, useContentSize: true, skipTaskbar: true, focusable: false,
        webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false }
    });
    await okno.loadFile(path.join(SLOZKA_APLIKACE, 'www', 'stitek.html'));
    const ok = await Promise.race([
        okno.webContents.executeJavaScript('window.vykresliStitek(' + JSON.stringify({ ...(data || {}), format }) + ')'),
        new Promise((_, rej) => setTimeout(() => rej(new Error('štítek se nepodařilo připravit včas')), 8000))
    ]);
    if (ok !== true) throw new Error('štítek se nepodařilo připravit');
    return okno;
}

ipcMain.handle('stitek-tisk', async (e, data) => {
    const { format, tiskarna } = nastaveniStitku();
    let okno = null;
    try {
        okno = await pripravStitek(data, format);
        const tiskarny = await okno.webContents.getPrintersAsync();
        if (!tiskarny.length) throw new Error('v systému není žádná tiskárna');
        if (tiskarna && !tiskarny.some(t => t.name === tiskarna)) throw new Error('tiskárna „' + tiskarna + '“ není dostupná');
        const rozmer = STITEK_FORMATY[format];
        await new Promise((resolve, reject) => {
            const casovac = setTimeout(() => reject(new Error('tiskárna neodpověděla do 30 s')), 30000);
            okno.webContents.print({
                silent: true,
                printBackground: true,
                deviceName: tiskarna || undefined,
                margins: { marginType: 'none' },
                pageSize: { width: rozmer.sirka, height: rozmer.vyska },
                landscape: false,
                copies: 1
            }, (uspech, duvod) => {
                clearTimeout(casovac);
                if (uspech) resolve(); else reject(new Error(duvod || 'tisk selhal'));
            });
        });
        console.log('Štítek návštěvníka vytištěn (' + format + (tiskarna ? ', ' + tiskarna : ', výchozí tiskárna') + ').');
        return { ok: true };
    } catch (err) {
        console.warn('Štítek návštěvníka se nepodařilo vytisknout: ' + (err && err.message || err));
        return { ok: false, chyba: String(err && err.message || err) };
    } finally {
        if (okno && !okno.isDestroyed()) okno.destroy();
    }
});

ipcMain.handle('stitek-nahled', async (e, data) => {
    const { format } = nastaveniStitku();
    let okno = null;
    try {
        okno = await pripravStitek(data, format);
        const rozmer = STITEK_FORMATY[format];
        const pdf = await okno.webContents.printToPDF({
            printBackground: true,
            margins: { marginType: 'none' },
            pageSize: { width: rozmer.sirka / 25400, height: rozmer.vyska / 25400 }
        });
        return { ok: true, format, pdf: pdf.toString('base64') };
    } catch (err) {
        console.warn('Náhled štítku se nepodařilo vytvořit: ' + (err && err.message || err));
        return { ok: false, chyba: String(err && err.message || err) };
    } finally {
        if (okno && !okno.isDestroyed()) okno.destroy();
    }
});

ipcMain.handle('db-test', async (e, cfg) => {
    if (cfg && cfg.typ === 'sqlite') return overSqlite(cfg.soubor);
    const mysql = require('mysql2/promise');
    const conn = await mysql.createConnection({ host: cfg.host, port: Number(cfg.port) || 3306, user: cfg.user, password: cfg.password, connectTimeout: 6000 });
    const [rows] = await conn.query('SHOW DATABASES');
    await conn.end();
    return rows.map(r => Object.values(r)[0]);
});

const SQLITE_VYCHOZI = path.join(path.dirname(SERVER_ENV_PATH), 'guestbook.db');

function sqliteSoubor(soubor) {
    const s = String(soubor == null ? (ctiEnvFile(SERVER_ENV_PATH).DB_SOUBOR || '') : soubor).trim();
    return s ? path.resolve(path.dirname(SERVER_ENV_PATH), s) : SQLITE_VYCHOZI;
}

function jeSqlite(es) {
    return String((es || ctiEnvFile(SERVER_ENV_PATH)).DB_TYP || '').toLowerCase() === 'sqlite';
}

function otevriSqlite(soubor, jenCteni) {
    const { DatabaseSync } = require('node:sqlite');
    const db = new DatabaseSync(soubor, jenCteni ? { readOnly: true } : {});
    db.exec('PRAGMA busy_timeout = 4000');
    return db;
}

function overSqlite(soubor) {
    const cesta = sqliteSoubor(soubor);
    const slozka = path.dirname(cesta);
    try { fs.mkdirSync(slozka, { recursive: true }); }
    catch (er) { throw new Error('Složku pro databázi se nepodařilo vytvořit: ' + slozka); }
    try { fs.accessSync(slozka, fs.constants.W_OK); }
    catch (er) { throw new Error('Do složky ' + slozka + ' nelze zapisovat. Zvolte jiné umístění.'); }
    const existovala = fs.existsSync(cesta);
    let db;
    try { db = otevriSqlite(cesta); }
    catch (er) { throw new Error('Soubor databáze nejde otevřít. Není poškozený nebo otevřený jiným programem?'); }
    try {
        const kontrola = db.prepare('PRAGMA quick_check').get();
        if (kontrola && Object.values(kontrola)[0] !== 'ok') throw new Error('Soubor databáze je poškozený. Zvolte jiné umístění, nebo ho obnovte ze zálohy.');
        db.exec('BEGIN IMMEDIATE');
        try {
            db.exec('CREATE TABLE gb_zkouska_zapisu (x INTEGER)');
            db.exec('INSERT INTO gb_zkouska_zapisu VALUES (1)');
        } finally { db.exec('ROLLBACK'); }
        const tabulky = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all().map(r => r.name);
        let navstevniku = null;
        if (tabulky.includes('navstevnici')) {
            try { navstevniku = Number(db.prepare('SELECT COUNT(*) AS n FROM navstevnici').get().n); } catch (er) {}
        }
        return { soubor: cesta, vychozi: cesta === SQLITE_VYCHOZI, existovala, tabulky, navstevniku, velikost: fs.statSync(cesta).size };
    } catch (er) {
        if (/readonly|read-only|SQLITE_READONLY/i.test(er.message)) throw new Error('Do souboru databáze nelze zapisovat. Zkontrolujte oprávnění, nebo zvolte jiné umístění.');
        if (/SQLITE_NOTADB|not a database|file is (encrypted|not a database)/i.test(er.message)) throw new Error('Vybraný soubor není databáze GuestBooku. Zvolte jiný soubor, nebo nové umístění.');
        if (/SQLITE_BUSY|database is locked/i.test(er.message)) throw new Error('Databázi právě používá jiný program. Zkuste to za chvíli znovu.');
        throw er;
    } finally {
        try { db.close(); } catch (er) {}
    }
}

ipcMain.handle('db-sqlite-vyber', async (e, aktualni) => {
    const okno = BrowserWindow.fromWebContents(e.sender);
    const r = await dialog.showSaveDialog(okno, {
        title: 'Umístění databáze',
        defaultPath: sqliteSoubor(aktualni || ''),
        buttonLabel: 'Použít',
        filters: [{ name: 'Databáze GuestBook', extensions: ['db', 'sqlite'] }],
        properties: ['createDirectory', 'showOverwriteConfirmation']
    });
    if (r.canceled || !r.filePath) return null;
    return r.filePath;
});

ipcMain.handle('db-sqlite-vychozi', () => SQLITE_VYCHOZI);

ipcMain.handle('db-zaloha', async (e) => {
    const es = ctiEnvFile(SERVER_ENV_PATH);
    if (!jeSqlite(es)) throw new Error('Zálohu MySQL nebo SQL Serveru dělá jejich správce. Data můžete stáhnout i exportem ve webové správě.');
    const zdroj = sqliteSoubor();
    if (!fs.existsSync(zdroj)) throw new Error('Databáze zatím neexistuje – vznikne po prvním spuštění serveru.');
    const datum = new Date().toISOString().slice(0, 10);
    const okno = BrowserWindow.fromWebContents(e.sender);
    const r = await dialog.showSaveDialog(okno, {
        title: 'Uložit zálohu databáze',
        defaultPath: path.join(app.getPath('documents'), 'guestbook-zaloha-' + datum + '.db'),
        buttonLabel: 'Uložit zálohu',
        filters: [{ name: 'Databáze GuestBook', extensions: ['db'] }],
        properties: ['createDirectory', 'showOverwriteConfirmation']
    });
    if (r.canceled || !r.filePath) return null;
    const cil = r.filePath;
    if (path.resolve(cil) === path.resolve(zdroj)) throw new Error('Zálohu nejde uložit přes samotnou databázi. Zvolte jiný soubor.');
    const docasny = cil + '.ukladani';
    fs.rmSync(docasny, { force: true });
    const db = otevriSqlite(zdroj, true);
    try { db.prepare('VACUUM INTO ?').run(docasny); }
    finally { try { db.close(); } catch (er) {} }
    fs.renameSync(docasny, cil);
    return { soubor: cil, velikost: fs.statSync(cil).size };
});

ipcMain.handle('db-slozka', () => {
    const es = ctiEnvFile(SERVER_ENV_PATH);
    const cil = jeSqlite(es) ? sqliteSoubor() : SERVER_ENV_PATH;
    if (fs.existsSync(cil)) require('electron').shell.showItemInFolder(cil);
    else require('electron').shell.openPath(path.dirname(cil));
    return true;
});

const SCHEMA_SQL = `
CREATE DATABASE IF NOT EXISTS \`__DB__\` CHARACTER SET utf8mb4 COLLATE utf8mb4_czech_ci;
USE \`__DB__\`;
CREATE TABLE IF NOT EXISTS navstevnici (
  id INT AUTO_INCREMENT PRIMARY KEY,
  jmeno VARCHAR(255) NOT NULL,
  email VARCHAR(255) NOT NULL,
  telefon VARCHAR(30) DEFAULT NULL,
  spolecnost VARCHAR(255) DEFAULT NULL,
  podpis_base64 LONGTEXT DEFAULT NULL,
  fss_encrypted LONGTEXT DEFAULT NULL,
  vytvoreno DATETIME DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_jmeno (jmeno),
  INDEX idx_email (email)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_czech_ci;
CREATE TABLE IF NOT EXISTS dochazka (
  id INT AUTO_INCREMENT PRIMARY KEY,
  navstevnik_id INT NOT NULL,
  stav ENUM('Uvnitr','Odesel') NOT NULL DEFAULT 'Uvnitr',
  cas_prichodu DATETIME DEFAULT NULL,
  cas_odchodu DATETIME DEFAULT NULL,
  podpis_vstup_base64 LONGTEXT DEFAULT NULL,
  fss_encrypted LONGTEXT DEFAULT NULL,
  INDEX idx_navstevnik (navstevnik_id),
  INDEX idx_stav (stav),
  CONSTRAINT fk_dochazka_navstevnik FOREIGN KEY (navstevnik_id) REFERENCES navstevnici(id) ON DELETE CASCADE ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_czech_ci;
CREATE TABLE IF NOT EXISTS pravidla (
  id INT AUTO_INCREMENT PRIMARY KEY,
  obsah LONGTEXT NOT NULL,
  poradi INT NOT NULL DEFAULT 1,
  INDEX idx_poradi (poradi)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_czech_ci;
`;

ipcMain.handle('db-zaloz', async (e, cfg) => {
    const mysql = require('mysql2/promise');
    const conn = await mysql.createConnection({ host: cfg.host, port: Number(cfg.port) || 3306, user: cfg.user, password: cfg.password, multipleStatements: true, connectTimeout: 8000 });
    const nazev = String(cfg.database || 'evidence_navstev').replace(/[^a-zA-Z0-9_]/g, '');
    await conn.query(SCHEMA_SQL.split('__DB__').join(nazev));
    await conn.end();
    return nazev;
});

const MARIADB_VERZE = '11.4.5';
const MARIADB_URL = process.platform === 'win32'
    ? `https://archive.mariadb.org/mariadb-${MARIADB_VERZE}/winx64-packages/mariadb-${MARIADB_VERZE}-winx64.zip`
    : `https://archive.mariadb.org/mariadb-${MARIADB_VERZE}/bintar-linux-systemd-x86_64/mariadb-${MARIADB_VERZE}-linux-systemd-x86_64.tar.gz`;
const MARIADB_VELIKOST = process.platform === 'win32' ? '~90 MB' : '~350 MB';
const DB_DIR = path.join(KONFIG_DIR, 'mariadb');
const DB_DATA_DIR = path.join(KONFIG_DIR, 'mariadb-data');
const DB_SOCKET = path.join(KONFIG_DIR, 'mariadb.sock');
let dbProces = null;

function dbBinarka(nazvy) {
    for (const n of nazvy) {
        const cesta = path.join(DB_DIR, 'bin', n);
        if (fs.existsSync(cesta)) return cesta;
    }
    return path.join(DB_DIR, 'bin', nazvy[0]);
}
function dbMysqld() {
    return process.platform === 'win32'
        ? path.join(DB_DIR, 'bin', 'mysqld.exe')
        : dbBinarka(['mariadbd', 'mysqld']);
}
function dbNainstalovana() { return fs.existsSync(dbMysqld()); }

function stahniSoubor(url, cil, priebeh, presmerovani = 0) {
    return new Promise((resolve, reject) => {
        if (presmerovani > 5) return reject(new Error('Příliš mnoho přesměrování.'));
        const soubor = fs.createWriteStream(cil);
        const req = https.get(url, res => {
            if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
                soubor.close();
                return resolve(stahniSoubor(new URL(res.headers.location, url).href, cil, priebeh, presmerovani + 1));
            }
            if (res.statusCode !== 200) { soubor.close(); return reject(new Error('Stažení selhalo (HTTP ' + res.statusCode + ').')); }
            const celkem = Number(res.headers['content-length']) || 0;
            let stazeno = 0;
            res.on('data', d => { stazeno += d.length; if (celkem && priebeh) priebeh(Math.round(stazeno / celkem * 100)); });
            res.pipe(soubor);
            soubor.on('finish', () => soubor.close(resolve));
        });
        req.on('error', err => { soubor.close(); reject(err); });
        req.setTimeout(120000, () => { req.destroy(); reject(new Error('Stažení vypršelo.')); });
    });
}

function spustPrikaz(prikaz, argumenty, moznosti = {}) {
    return new Promise((resolve, reject) => {
        const p = spawn(prikaz, argumenty, { windowsHide: true, ...moznosti });
        let vystup = '';
        p.stdout && p.stdout.on('data', d => { vystup += d; });
        p.stderr && p.stderr.on('data', d => { vystup += d; });
        p.on('error', reject);
        p.on('exit', kod => kod === 0 ? resolve(vystup) : reject(new Error('Příkaz skončil s kódem ' + kod + ': ' + vystup.slice(-400))));
    });
}

function volnyPort(start) {
    const net = require('net');
    const zkus = port => new Promise(resolve => {
        const s = net.createServer();
        s.once('error', () => resolve(false));
        s.once('listening', () => s.close(() => resolve(true)));
        s.listen(port, '127.0.0.1');
    });
    return (async () => {
        for (let p = start; p < start + 10; p++) if (await zkus(p)) return p;
        return start;
    })();
}

function pockejNaPort(port, maxMs = 20000) {
    const net = require('net');
    const start = Date.now();
    return new Promise(resolve => {
        (function zkus() {
            const s = net.connect({ host: '127.0.0.1', port, timeout: 1200 }, () => { s.destroy(); resolve(true); });
            s.on('error', () => { s.destroy(); Date.now() - start < maxMs ? setTimeout(zkus, 500) : resolve(false); });
            s.on('timeout', () => { s.destroy(); Date.now() - start < maxMs ? setTimeout(zkus, 500) : resolve(false); });
        })();
    });
}

function spustDatabazi() {
    if (dbProces || !dbNainstalovana()) return !!dbProces;
    const es = ctiEnvFile(SERVER_ENV_PATH);
    const port = Number(es.DB_PORT) || 3306;
    const argumenty = [
        '--basedir=' + DB_DIR,
        '--datadir=' + DB_DATA_DIR,
        '--port=' + port,
        '--bind-address=127.0.0.1'
    ];
    if (process.platform === 'win32') {
        argumenty.push('--console');
    } else {
        argumenty.push('--socket=' + DB_SOCKET);
        if (typeof process.getuid === 'function' && process.getuid() === 0) argumenty.push('--user=root');
    }
    dbProces = spawn(dbMysqld(), argumenty, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    dbProces.stdout.on('data', d => console.log('[db]', String(d).trim()));
    dbProces.stderr.on('data', d => console.log('[db]', String(d).trim()));
    dbProces.on('error', err => { console.log('[db] nejde spustit:', err.message); dbProces = null; });
    dbProces.on('exit', kod => { console.log('[db] skoncila, kod', kod); dbProces = null; });
    return true;
}

async function zastavDatabazi() {
    if (!dbProces) return;
    const es = ctiEnvFile(SERVER_ENV_PATH);
    const mysqladmin = process.platform === 'win32'
        ? path.join(DB_DIR, 'bin', 'mysqladmin.exe')
        : dbBinarka(['mariadb-admin', 'mysqladmin']);
    try {
        await spustPrikaz(mysqladmin, [
            '-u', es.DB_USER || 'root',
            '--password=' + (es.DB_PASSWORD || ''),
            '--host=127.0.0.1',
            '--port=' + (Number(es.DB_PORT) || 3306),
            'shutdown'
        ]);
    } catch (e) {
        try { dbProces.kill(); } catch (er) {}
    }
    dbProces = null;
}

function spustJakoRoot(skript) {
    if (typeof process.getuid === 'function' && process.getuid() === 0) return spustPrikaz('sh', ['-c', skript]);
    return spustPrikaz('sudo', ['-n', 'sh', '-c', skript])
        .catch(() => spustPrikaz('pkexec', ['sh', '-c', skript]));
}

async function instalujSystemovouDb(hlas) {
    const heslo = crypto.randomBytes(12).toString('base64url');

    hlas('Kontroluji, jestli je MariaDB v systému…', null);
    let jeNainstalovana = true;
    try { await spustPrikaz('sh', ['-c', 'command -v mariadbd mysqld >/dev/null 2>&1 || ls /usr/sbin/mariadbd /usr/sbin/mysqld >/dev/null 2>&1']); }
    catch (er) { jeNainstalovana = false; }

    try {
        if (!jeNainstalovana) {
            hlas('Instaluji MariaDB ze systémových balíčků (na slabším stroji to pár minut potrvá)…', null);
            await spustJakoRoot(
                'command -v apt-get >/dev/null 2>&1 || { echo "Tenhle systém nepouziva apt."; exit 1; }; ' +
                'export DEBIAN_FRONTEND=noninteractive; apt-get update -qq; apt-get install -y -qq mariadb-server'
            );
        }

        hlas('Zapínám databázovou službu…', null);
        await spustJakoRoot('systemctl enable --now mariadb 2>/dev/null || systemctl enable --now mysql 2>/dev/null || true');
        if (!(await pockejNaPort(3306))) {
            throw new Error('Služba mariadb se nerozběhla – zkontrolujte ji příkazem: sudo systemctl status mariadb');
        }

        hlas('Zakládám účet pro aplikaci…', null);
        const sql = [
            "CREATE USER IF NOT EXISTS 'guestbook'@'localhost' IDENTIFIED BY '" + heslo + "'",
            "CREATE USER IF NOT EXISTS 'guestbook'@'127.0.0.1' IDENTIFIED BY '" + heslo + "'",
            "SET PASSWORD FOR 'guestbook'@'localhost' = PASSWORD('" + heslo + "')",
            "SET PASSWORD FOR 'guestbook'@'127.0.0.1' = PASSWORD('" + heslo + "')",
            "GRANT ALL PRIVILEGES ON *.* TO 'guestbook'@'localhost'",
            "GRANT ALL PRIVILEGES ON *.* TO 'guestbook'@'127.0.0.1'",
            'FLUSH PRIVILEGES'
        ].join('; ');
        await spustJakoRoot('mariadb -e "' + sql + '" 2>/dev/null || mysql -e "' + sql + '"');
    } catch (er) {
        if (/sudo|pkexec|password is required|Not authorized|polkit/i.test(er.message)) {
            throw new Error('Nepodařilo se získat práva správce. Nainstalujte databázi v terminálu příkazem: sudo apt install mariadb-server – a pak průvodce spusťte znovu.');
        }
        throw er;
    }

    zapisEnvFile(SERVER_ENV_PATH, { DB_HOST: '127.0.0.1', DB_PORT: 3306, DB_USER: 'guestbook', DB_PASSWORD: heslo, DB_NAME: 'evidence_navstev' });
    zapisEnvFile(APP_ENV_PATH, { SPUSTIT_DB: 0 });

    hlas('Databáze běží jako systémová služba.', 100);
    return { host: '127.0.0.1', port: 3306, user: 'guestbook', password: heslo, database: 'evidence_navstev' };
}

ipcMain.handle('db-instaluj', async (e) => {
    if (process.platform === 'darwin') throw new Error('Na macOS MariaDB automaticky neinstalujeme. Zvolte Vestavěnou databázi, nebo připojte existující MariaDB či MySQL server.');
    const hlas = (text, procenta) => { try { e.sender.send('db-instalace-stav', { text, procenta }); } catch (er) {}; console.log('[db-instalace]', text); };
    if (process.platform !== 'win32' && process.arch !== 'x64') return instalujSystemovouDb(hlas);

    const port = await volnyPort(3306);
    const heslo = crypto.randomBytes(12).toString('base64url');

    if (!dbNainstalovana()) {
        const archiv = path.join(KONFIG_DIR, process.platform === 'win32' ? 'mariadb.zip' : 'mariadb.tar.gz');
        hlas('Stahuji MariaDB ' + MARIADB_VERZE + ' (' + MARIADB_VELIKOST + ')…', 0);
        await stahniSoubor(MARIADB_URL, archiv, p => hlas('Stahuji MariaDB… ' + p + ' %', p));

        hlas('Rozbaluji…', null);
        const rozbaleno = path.join(KONFIG_DIR, 'mariadb-rozbaleni');
        fs.rmSync(rozbaleno, { recursive: true, force: true });
        fs.mkdirSync(rozbaleno, { recursive: true });
        if (process.platform === 'win32') {
            await spustPrikaz('powershell', ['-NoProfile', '-Command',
                `Expand-Archive -LiteralPath '${archiv}' -DestinationPath '${rozbaleno}' -Force`]);
        } else {
            await spustPrikaz('tar', ['-xzf', archiv, '-C', rozbaleno]);
        }
        const vnitrek = fs.readdirSync(rozbaleno).find(s => s.startsWith('mariadb'));
        if (!vnitrek) throw new Error('Rozbalený archiv nemá očekávaný obsah.');
        fs.rmSync(DB_DIR, { recursive: true, force: true });
        fs.renameSync(path.join(rozbaleno, vnitrek), DB_DIR);
        fs.rmSync(rozbaleno, { recursive: true, force: true });
        fs.rmSync(archiv, { force: true });
    } else {
        hlas('MariaDB už je stažená, přeskakuji stahování.', null);
    }

    let prvniInicializace = false;
    if (!fs.existsSync(path.join(DB_DATA_DIR, 'mysql'))) {
        prvniInicializace = true;
        hlas('Připravuji datové soubory a účet…', null);
        fs.mkdirSync(DB_DATA_DIR, { recursive: true });
        if (process.platform === 'win32') {
            await spustPrikaz(path.join(DB_DIR, 'bin', 'mysql_install_db.exe'), [
                '--datadir=' + DB_DATA_DIR,
                '--password=' + heslo
            ]);
        } else {
            const skript = ['mariadb-install-db', 'mysql_install_db']
                .map(n => path.join(DB_DIR, 'scripts', n))
                .find(fs.existsSync);
            if (!skript) throw new Error('V balíčku chybí inicializační skript databáze.');
            await spustPrikaz(skript, [
                '--basedir=' + DB_DIR,
                '--datadir=' + DB_DATA_DIR,
                '--auth-root-authentication-method=normal',
                '--skip-test-db'
            ], { cwd: DB_DIR });
        }
        zapisEnvFile(SERVER_ENV_PATH, { DB_HOST: '127.0.0.1', DB_PORT: port, DB_USER: 'root', DB_PASSWORD: heslo, DB_NAME: 'evidence_navstev' });
    } else {
        hlas('Datové soubory už existují, použije se dřívější účet.', null);
    }
    zapisEnvFile(APP_ENV_PATH, { SPUSTIT_DB: 1 });

    hlas('Spouštím databázi…', null);
    spustDatabazi();
    if (!(await pockejNaPort(Number(ctiEnvFile(SERVER_ENV_PATH).DB_PORT) || port))) {
        throw new Error(process.platform === 'win32'
            ? 'Databáze se nepodařilo nastartovat – zkuste to znovu, případně restartujte počítač.'
            : 'Databáze se nepodařilo nastartovat. Zkuste to znovu; pokud se to opakuje, doinstalujte systémové knihovny příkazem: sudo apt install libaio1 libncurses6');
    }

    if (prvniInicializace && process.platform !== 'win32') {
        hlas('Nastavuji heslo účtu…', null);
        const mysql = require('mysql2/promise');
        const skutecnyPort = Number(ctiEnvFile(SERVER_ENV_PATH).DB_PORT) || port;
        const conn = await mysql.createConnection({ host: '127.0.0.1', port: skutecnyPort, user: 'root', password: '', connectTimeout: 8000 });
        const [ucty] = await conn.query("SELECT Host FROM mysql.user WHERE User = 'root'");
        for (const u of ucty) {
            await conn.query("SET PASSWORD FOR 'root'@" + conn.escape(u.Host) + " = PASSWORD(" + conn.escape(heslo) + ")");
        }
        await conn.query('FLUSH PRIVILEGES');
        await conn.end();
    }

    const es = ctiEnvFile(SERVER_ENV_PATH);
    hlas('Databáze běží.', 100);
    return { host: '127.0.0.1', port: Number(es.DB_PORT) || port, user: es.DB_USER || 'root', password: es.DB_PASSWORD || heslo, database: es.DB_NAME || 'evidence_navstev' };
});

ipcMain.handle('db-stav', async () => {
    const es = ctiEnvFile(SERVER_ENV_PATH);
    const typ = String(es.DB_TYP || '').toLowerCase() || (es.DB_HOST ? 'mysql' : 'sqlite');
    const vysledek = { typ, nainstalovana: dbNainstalovana(), bezi: !!dbProces, port: Number(es.DB_PORT) || 3306 };
    if (typ === 'sqlite') {
        const soubor = sqliteSoubor();
        vysledek.soubor = soubor;
        vysledek.vychozi = soubor === SQLITE_VYCHOZI;
        vysledek.existuje = fs.existsSync(soubor);
        if (vysledek.existuje) {
            const st = fs.statSync(soubor);
            let velikost = st.size;
            for (const pripona of ['-wal', '-shm']) { try { velikost += fs.statSync(soubor + pripona).size; } catch (er) {} }
            vysledek.velikost = velikost;
            vysledek.zmeneno = st.mtimeMs;
            try {
                const db = otevriSqlite(soubor, true);
                try {
                    const tab = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map(r => r.name));
                    if (tab.has('navstevnici')) vysledek.navstevniku = Number(db.prepare('SELECT COUNT(*) AS n FROM navstevnici').get().n);
                    if (tab.has('dochazka')) vysledek.navstev = Number(db.prepare('SELECT COUNT(*) AS n FROM dochazka').get().n);
                } finally { db.close(); }
            } catch (er) { vysledek.chyba = 'Databázi se nepodařilo přečíst.'; }
        }
    } else if (typ === 'mssql') {
        vysledek.server = 'připojovací řetězec';
    } else {
        vysledek.server = (es.DB_HOST || '127.0.0.1') + ':' + (Number(es.DB_PORT) || 3306);
        vysledek.databaze = es.DB_NAME || 'evidence_navstev';
    }
    return vysledek;
});

async function dataSpojeni() {
    const es = ctiEnvFile(SERVER_ENV_PATH);
    if (jeSqlite(es)) {
        const soubor = sqliteSoubor();
        if (!fs.existsSync(soubor)) throw new Error('Databáze zatím neexistuje – vznikne po prvním spuštění serveru.');
        return sqliteSpojeni(otevriSqlite(soubor));
    }
    const mysql = require('mysql2/promise');
    return mysql.createConnection({
        host: es.DB_HOST || '127.0.0.1',
        port: Number(es.DB_PORT) || 3306,
        user: es.DB_USER || 'root',
        password: es.DB_PASSWORD || '',
        database: es.DB_NAME || 'evidence_navstev',
        connectTimeout: 6000
    });
}

const SQLITE_DLOUHE_SLOUPCE = /podpis|fss|base64|obsah|data$/i;

function sqliteSpojeni(db) {
    const uvozuj = jmeno => '"' + String(jmeno).replace(/"/g, '""') + '"';
    const nazvy = () => db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all().map(r => r.name);
    return {
        sqlite: true,
        nazvy,
        popis(tabulka) {
            return db.prepare('PRAGMA table_info(' + uvozuj(tabulka) + ')').all().map(s => ({
                Field: s.name,
                Type: String(s.type || '').toLowerCase() || 'text',
                Key: s.pk ? 'PRI' : '',
                dlouhy: /blob/i.test(s.type || '') || SQLITE_DLOUHE_SLOUPCE.test(s.name)
            }));
        },
        pocet(tabulka, where, params) {
            return Number(db.prepare('SELECT COUNT(*) AS n FROM ' + uvozuj(tabulka) + (where || '')).get(...(params || [])).n);
        },
        radky(tabulka, where, params, pk, limit, offset) {
            const sql = 'SELECT * FROM ' + uvozuj(tabulka) + (where || '') + (pk ? ' ORDER BY ' + uvozuj(pk) + ' DESC' : '') + ' LIMIT ? OFFSET ?';
            return db.prepare(sql).all(...(params || []), limit, offset);
        },
        uprav(tabulka, sloupec, hodnota, pk, pkHodnota) {
            db.prepare('UPDATE ' + uvozuj(tabulka) + ' SET ' + uvozuj(sloupec) + ' = ? WHERE ' + uvozuj(pk) + ' = ?').run(hodnota, pkHodnota);
        },
        smaz(tabulka, pk, pkHodnota) {
            db.prepare('DELETE FROM ' + uvozuj(tabulka) + ' WHERE ' + uvozuj(pk) + ' = ?').run(pkHodnota);
        },
        uvozuj,
        async end() { try { db.close(); } catch (er) {} }
    };
}

async function overTabulku(conn, tabulka) {
    if (conn.sqlite) {
        const nazvy = conn.nazvy();
        if (!nazvy.includes(tabulka)) throw new Error('Neznámá tabulka.');
        return nazvy;
    }
    const [rows] = await conn.query('SHOW TABLES');
    const nazvy = rows.map(r => Object.values(r)[0]);
    if (!nazvy.includes(tabulka)) throw new Error('Neznámá tabulka.');
    return nazvy;
}

async function popisTabulky(conn, tabulka) {
    if (conn.sqlite) return conn.popis(tabulka);
    const [popis] = await conn.query('DESCRIBE ??', [tabulka]);
    return popis.map(s => ({ ...s, dlouhy: DLOUHE_TYPY.test(s.Type) }));
}

const DLOUHE_TYPY = /text|blob|json/i;

ipcMain.handle('data-tabulky', async () => {
    const conn = await dataSpojeni();
    try {
        if (conn.sqlite) return conn.nazvy().map(nazev => ({ nazev, pocet: conn.pocet(nazev) }));
        const [rows] = await conn.query('SHOW TABLES');
        const tabulky = [];
        for (const r of rows) {
            const nazev = Object.values(r)[0];
            const [[pocet]] = await conn.query('SELECT COUNT(*) AS n FROM ??', [nazev]);
            tabulky.push({ nazev, pocet: pocet.n });
        }
        return tabulky;
    } finally { await conn.end(); }
});

ipcMain.handle('data-radky', async (e, { tabulka, strana = 0, naStranu = 20, hledat = '' }) => {
    const conn = await dataSpojeni();
    try {
        await overTabulku(conn, tabulka);
        const popis = await popisTabulky(conn, tabulka);
        const sloupce = popis.map(s => ({
            nazev: s.Field,
            typ: s.Type,
            pk: s.Key === 'PRI',
            dlouhy: s.dlouhy
        }));
        const pk = (sloupce.find(s => s.pk) || {}).nazev || null;
        const limit = Math.max(1, Math.min(200, Number(naStranu) || 20));
        const offset = Math.max(0, Number(strana) || 0) * limit;
        hledat = String(hledat || '').trim();
        const hledatelne = hledat ? sloupce.filter(s => !s.dlouhy).map(s => s.nazev) : [];

        let celkem, radkyRaw;
        if (conn.sqlite) {
            const where = hledatelne.length ? ' WHERE ' + hledatelne.map(s => 'CAST(' + conn.uvozuj(s) + ' AS TEXT) LIKE ?').join(' OR ') : '';
            const params = hledatelne.map(() => '%' + hledat + '%');
            celkem = conn.pocet(tabulka, where, params);
            radkyRaw = conn.radky(tabulka, where, params, pk, limit, offset);
        } else {
            let where = '', params = [tabulka];
            if (hledatelne.length) {
                where = ' WHERE ' + hledatelne.map(() => '?? LIKE ?').join(' OR ');
                for (const sl of hledatelne) params.push(sl, '%' + hledat + '%');
            }
            const [[pocet]] = await conn.query('SELECT COUNT(*) AS n FROM ??' + where, params);
            celkem = pocet.n;
            [radkyRaw] = await conn.query(
                'SELECT * FROM ??' + where + (pk ? ' ORDER BY ?? DESC' : '') + ' LIMIT ? OFFSET ?',
                pk ? [...params, pk, limit, offset] : [...params, limit, offset]
            );
        }
        const radky = radkyRaw.map(r => {
            const out = {};
            for (const s of sloupce) {
                let v = r[s.nazev];
                if (v instanceof Date) v = v.toISOString().slice(0, 19).replace('T', ' ');
                if (v instanceof Uint8Array) v = '[' + v.length + ' B]';
                if (s.dlouhy && v) out[s.nazev] = { dlouhy: true, nahled: String(v).slice(0, 40) + '…' };
                else out[s.nazev] = v === null || v === undefined ? null : String(v);
            }
            return out;
        });
        return { sloupce, radky, celkem, pk };
    } finally { await conn.end(); }
});

ipcMain.handle('data-uprav', async (e, { tabulka, pk, pkHodnota, sloupec, hodnota }) => {
    const conn = await dataSpojeni();
    try {
        await overTabulku(conn, tabulka);
        const popis = await popisTabulky(conn, tabulka);
        const cil = popis.find(s => s.Field === sloupec);
        const klic = popis.find(s => s.Field === pk && s.Key === 'PRI');
        if (!cil || !klic) throw new Error('Neplatný sloupec.');
        if (cil.dlouhy) throw new Error('Dlouhá data (podpisy) se tady upravovat nedají.');
        const nova = hodnota === '' ? null : hodnota;
        if (conn.sqlite) conn.uprav(tabulka, sloupec, nova, pk, pkHodnota);
        else await conn.query('UPDATE ?? SET ?? = ? WHERE ?? = ?', [tabulka, sloupec, nova, pk, pkHodnota]);
        return true;
    } finally { await conn.end(); }
});

ipcMain.handle('data-smaz', async (e, { tabulka, pk, pkHodnota }) => {
    const conn = await dataSpojeni();
    try {
        await overTabulku(conn, tabulka);
        const popis = await popisTabulky(conn, tabulka);
        if (!popis.find(s => s.Field === pk && s.Key === 'PRI')) throw new Error('Tabulka nemá primární klíč.');
        if (conn.sqlite) conn.smaz(tabulka, pk, pkHodnota);
        else await conn.query('DELETE FROM ?? WHERE ?? = ?', [tabulka, pk, pkHodnota]);
        return true;
    } finally { await conn.end(); }
});

function logoDataUrl(cesta) {
    try {
        if (!cesta || !fs.existsSync(cesta)) return null;
        const buf = fs.readFileSync(cesta);
        if (buf.length > 4 * 1024 * 1024) return null;
        const ext = path.extname(cesta).toLowerCase();
        const mime = ext === '.svg' ? 'image/svg+xml'
            : (ext === '.jpg' || ext === '.jpeg') ? 'image/jpeg'
            : ext === '.webp' ? 'image/webp'
            : ext === '.ico' ? 'image/x-icon'
            : 'image/png';
        return 'data:' + mime + ';base64,' + buf.toString('base64');
    } catch (e) { return null; }
}

ipcMain.handle('logo-data', (e, cesta) => logoDataUrl(cesta));

ipcMain.handle('logo-vyber-soubor', async () => {
    const r = await dialog.showOpenDialog({
        title: 'Vyberte logo firmy',
        filters: [{ name: 'Obrázky', extensions: ['png', 'jpg', 'jpeg', 'svg', 'webp'] }],
        properties: ['openFile']
    });
    if (r.canceled || !r.filePaths[0]) return null;
    const src = r.filePaths[0];
    const cil = ulozKopiiLoga({ cesta: src });
    return { cesta: cil, nazev: path.basename(src), dataUrl: logoDataUrl(cil) };
});

ipcMain.handle('vzhled-z-loga', async (e, vstup) => {
    const v = vstup || {};
    let dataUrl = null, cesta = null;
    if (typeof v.dataUrl === 'string' && /^data:image\/[\w.+-]+;base64,/.test(v.dataUrl)) dataUrl = v.dataUrl;
    else if (typeof v.cesta === 'string' && v.cesta) {
        cesta = v.cesta;
        if (!fs.existsSync(cesta)) throw new Error('Soubor s logem nebyl nalezen.');
        if (fs.statSync(cesta).size > 4 * 1024 * 1024) throw new Error('Logo je větší než 4 MB. Použijte menší soubor.');
        dataUrl = logoDataUrl(cesta);
    }
    if (!dataUrl) throw new Error('Logo se nepodařilo načíst. Použijte PNG, JPG, SVG nebo WebP do 4 MB.');
    const vysledek = await paletaZLoga(dataUrl);
    if (!vysledek) throw new Error('Z obrázku se nepodařilo přečíst barvy. Zkuste PNG nebo SVG verzi loga.');
    vysledek.logoNahled = dataUrl;
    vysledek.zdrojBarev = 'logo';
    if (v.prevzit) {
        vysledek.logo = ulozKopiiLoga(cesta ? { cesta } : { dataUrl });
        vysledek.nazev = cesta ? path.basename(cesta) : String(v.nazev || path.basename(vysledek.logo));
    } else if (cesta) {
        vysledek.logo = cesta;
    }
    return vysledek;
});

ipcMain.handle('vzhled-z-webu', async (e, cfg) => {
    let url = String((cfg && cfg.url) || '').trim();
    if (!url) throw new Error('Zadejte adresu webu firmy.');
    if (!/^https?:\/\//i.test(url)) url = 'https://' + url;
    try { url = new URL(url).href; } catch (er) { throw new Error('Tohle nevypadá jako adresa webu. Zkuste třeba www.firma.cz.'); }

    const html = await stahniText(url);
    const companyName = najdiNazevFirmy(html);

    let css = '';
    const cssOdkazy = [...html.matchAll(/<link[^>]*rel=["']stylesheet["'][^>]*href=["']([^"']+)["']/gi)].map(m => m[1])
        .concat([...html.matchAll(/<link[^>]*href=["']([^"']+)["'][^>]*rel=["']stylesheet["']/gi)].map(m => m[1]))
        .filter(o => !/fonts\.googleapis|font-awesome|fontawesome/i.test(o))
        .slice(0, 3);
    const inlineCss = [...html.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/gi)].map(m => m[1]).join('\n');
    const [cssSoubory, snimek] = await Promise.all([
        Promise.all(cssOdkazy.map(o => stahniText(new URL(o.replace(/&amp;/g, '&'), url).href, 250000).catch(() => ''))),
        screenshotWebu(url)
    ]);
    css = inlineCss + '\n' + cssSoubory.join('\n');

    let logoCesta = null, logoNahled = null, logoVysledek = null;
    for (const k of najdiLoga(html, url)) {
        try {
            let buffer, pripona;
            if (k.typ === 'svg') {
                let svg = k.hodnota;
                if (!/xmlns=/.test(svg)) svg = svg.replace(/<svg\b/i, '<svg xmlns="http://www.w3.org/2000/svg"');
                buffer = Buffer.from(svg, 'utf-8');
                pripona = 'svg';
            } else if (/^data:image\//i.test(k.hodnota)) {
                const m = k.hodnota.match(/^data:image\/([\w.+-]+);base64,(.+)$/);
                if (!m) continue;
                buffer = Buffer.from(m[2], 'base64');
                pripona = m[1] === 'svg+xml' ? 'svg' : m[1] === 'jpeg' ? 'jpg' : m[1];
            } else {
                const r = await stahniBuffer(k.hodnota);
                if (/text\/html/i.test(r.contentType)) continue;
                buffer = r.buffer;
                pripona = priponaObrazku(r.contentType, k.hodnota, buffer);
            }
            if (!buffer || buffer.length < 120 || buffer.length > 4 * 1024 * 1024) continue;
            const dataUrl = 'data:' + mimeObrazku(pripona) + ';base64,' + buffer.toString('base64');
            const an = await analyzaLoga(dataUrl);
            if (!an || an.obsahPodil < 0.01) continue;
            logoVysledek = { an, dataUrl };
            logoCesta = ulozKopiiLoga({ dataUrl });
            logoNahled = dataUrl;
            break;
        } catch (er) {}
    }

    const kandidati = [];
    const svetleLogo = logoVysledek && TEMA.vysledekZAnalyzy(logoVysledek.an).upozorneni.some(u => u.kod === 'svetle-logo');
    if (logoVysledek && !svetleLogo) {
        const barevneLogo = logoVysledek.an.barvy.some(b => b.C >= 14 && b.podil >= 0.02);
        for (const p of TEMA.navrhniPalety(logoVysledek.an)) kandidati.push({ ...p, zdroj: 'logo', skore: p.skore + (barevneLogo ? 0.45 : -0.25) });
    }

    const zCss = barvyZCss(html, css);
    const snimekPx = snimek ? pixelyZNativeImage(snimek, 320) : null;
    const anSnimek = snimekPx ? TEMA.analyzujPixely(snimekPx.data, snimekPx.sirka, snimekPx.vyska) : null;
    const barvaSnimku = anSnimek && anSnimek.barvy.length ? anSnimek.barvy[0].hex : null;
    const logoBarva = logoVysledek && logoVysledek.an.barvy.length ? logoVysledek.an.barvy[0].hex : null;

    const promennaPrim = zCss.promenne.find(p => /primary|brand|main/.test(p.nazev));
    const promennaAkc = zCss.promenne.find(p => /accent|secondary|highlight/.test(p.nazev) && (!promennaPrim || p.hex !== promennaPrim.hex));
    const webPrimarni = zCss.themeColor && TEMA.hexNaLch(zCss.themeColor)[1] >= 14 ? zCss.themeColor
        : promennaPrim ? promennaPrim.hex
        : zCss.caste[0] ? zCss.caste[0].hex : null;
    if (webPrimarni) {
        const akc = (promennaAkc && promennaAkc.hex)
            || (logoBarva && TEMA.deltaEHex(logoBarva, webPrimarni) > 20 ? logoBarva : null)
            || (zCss.caste.find(c => TEMA.deltaEHex(c.hex, webPrimarni) > 25) || {}).hex
            || TEMA.generovanyAkcent(webPrimarni);
        const prim = TEMA.zajistiKontrast(webPrimarni, '#ffffff', TEMA.MIN_KONTRAST_PRIMARNI);
        const ak = TEMA.zajistiKontrast(akc, '#ffffff', TEMA.MIN_KONTRAST_AKCENT);
        kandidati.push({
            nazev: zCss.themeColor ? 'Barva webu' : 'Barvy ze stylů webu',
            popis: 'Hlavní barva, kterou web sám deklaruje',
            primarni: prim, akcent: ak, pozadi: TEMA.papirZ(prim), text: TEMA.inkoustZ(prim),
            upraveno: { primarni: TEMA.deltaEHex(prim, webPrimarni) > 1.5, akcent: TEMA.deltaEHex(ak, akc) > 1.5 },
            zdroj: 'web',
            skore: (zCss.themeColor || promennaPrim ? 1.2 : 0.8) - TEMA.deltaEHex(prim, webPrimarni) / 32
        });
    }
    if (anSnimek && anSnimek.barvy.length) {
        for (const p of TEMA.navrhniPalety(anSnimek).slice(0, 2)) {
            kandidati.push({ ...p, nazev: p.nazev === 'Podle loga' ? 'Podle vzhledu webu' : p.nazev, popis: 'Barvy, které na webu převažují', zdroj: 'snimek', skore: p.skore - 0.1 });
        }
    }
    if (logoVysledek && svetleLogo && !kandidati.length) {
        for (const p of TEMA.navrhniPalety(logoVysledek.an)) kandidati.push({ ...p, zdroj: 'logo' });
    }
    if (!kandidati.length) {
        throw new Error('Na webu jsme nenašli logo ani firemní barvy. Nahrajte prosím logo ručně.');
    }

    const palety = [];
    for (const p of kandidati.sort((a, b) => b.skore - a.skore)) {
        if (palety.some(u => TEMA.deltaEHex(u.primarni, p.primarni) < 7 && TEMA.deltaEHex(u.akcent, p.akcent) < 7)) continue;
        const { skore, ...cista } = p;
        palety.push(cista);
        if (palety.length >= 6) break;
    }
    const prvni = palety[0];
    const font = najdiFontZCss(html, css);
    const vysledek = {
        primarni: prvni.primarni, akcent: prvni.akcent, pozadi: prvni.pozadi, text: prvni.text,
        palety,
        font: font || null,
        logo: logoCesta,
        logoNahled,
        companyName,
        zdroj: url,
        zdrojBarev: prvni.zdroj,
        barvaSnimku,
        upozorneni: logoVysledek ? TEMA.vysledekZAnalyzy(logoVysledek.an).upozorneni : [{ kod: 'bez-loga', text: 'Logo se na webu nepodařilo najít – nahrajte ho prosím ručně.' }]
    };
    vysledek.kontrast = TEMA.kontrastPalety(vysledek);
    vysledek.paleta = TEMA.paletaProUlozeni(vysledek);
    return vysledek;
});

ipcMain.handle('tablet-obrazek-vyber', async () => {
    const r = await dialog.showOpenDialog({
        title: 'Vyberte obrázek na displej tabletu',
        filters: [{ name: 'Obrázky', extensions: ['png', 'jpg', 'jpeg', 'webp'] }],
        properties: ['openFile']
    });
    if (r.canceled || !r.filePaths[0]) return null;
    const src = r.filePaths[0];
    const ext = (path.extname(src) || '.png').toLowerCase();
    const cil = path.join(KONFIG_DIR, 'tablet-obrazek' + ext);
    fs.copyFileSync(src, cil);
    return { cesta: cil, nazev: path.basename(src), dataUrl: logoDataUrl(cil) };
});

function cilProVzhled() {
    const vzdaleny = vzdalenyServer();
    if (vzdaleny && vzdaleny.klic) return vzdaleny;
    const ea = ctiEnvFile(APP_ENV_PATH);
    const es = ctiEnvFile(SERVER_ENV_PATH);
    if ((serverProces || ea.SPUSTIT_SERVER === '1' || jeJenServer()) && es.API_KEY) {
        return { host: '127.0.0.1', port: Number(es.PORT || ea.PORT) || 3000, klic: es.API_KEY };
    }
    return null;
}

let posledniVzhledVerze = 0;

function posliVzhledNaServer() {
    const cil = cilProVzhled();
    if (!cil || !cil.klic) return;
    let t;
    try { t = JSON.parse(fs.readFileSync(THEME_PATH, 'utf-8')); } catch (e) { return; }
    const telo = {
        verze: Number(t.verze) || 0,
        primarni: t.primarni, akcent: t.akcent, pozadi: t.pozadi, text: t.text,
        companyName: t.companyName, font: t.font || null,
        zaobleni: t.zaobleni, automatickeBarvy: t.automatickeBarvy, zdrojBarev: t.zdrojBarev, slogan: t.slogan || '',
        tabletText1: t.tabletText1, tabletText2: t.tabletText2
    };
    try {
        if (t.logo && fs.existsSync(t.logo) && fs.statSync(t.logo).size < 3 * 1024 * 1024) {
            telo.logoData = logoDataUrl(t.logo);
        }
    } catch (e) {}
    try {
        if (t.tabletObrazek && fs.existsSync(t.tabletObrazek) && fs.statSync(t.tabletObrazek).size < 3 * 1024 * 1024) {
            telo.tabletObrazekData = logoDataUrl(t.tabletObrazek);
        }
    } catch (e) {}
    const data = JSON.stringify(telo);
    const req = http.request({
        method: 'POST', hostname: cil.host, port: cil.port, path: '/api/kiosek-vzhled',
        headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data), 'x-api-key': cil.klic },
        timeout: 6000
    }, res => {
        if (res.statusCode >= 400) console.warn('vzhled se serveru nepodarilo predat (HTTP ' + res.statusCode + ')');
        res.resume();
    });
    req.on('timeout', () => { req.destroy(); console.warn('vzhled se serveru nepodarilo predat (timeout)'); });
    req.on('error', (er) => console.warn('vzhled se serveru nepodarilo predat:', er.message));
    req.write(data);
    req.end();
}

function prevezmiVzhled(data) {
    try {
        const t = ctiTheme();
        const hex = v => /^#[0-9a-fA-F]{6}$/.test(String(v || ''));
        for (const k of ['primarni', 'akcent', 'pozadi', 'text']) if (hex(data[k])) t[k] = data[k];
        if (typeof data.companyName === 'string') t.companyName = data.companyName.slice(0, 120);
        if (typeof data.font === 'string' && data.font.length < 40) t.font = data.font;
        if (data.font === null && 'font' in data) t.font = null;
        if (Number.isFinite(Number(data.zaobleni)) && data.zaobleni !== null && data.zaobleni !== '') t.zaobleni = Math.max(0, Math.min(28, Math.round(Number(data.zaobleni))));
        if (typeof data.automatickeBarvy === 'boolean') t.automatickeBarvy = data.automatickeBarvy;
        if (typeof data.zdrojBarev === 'string') t.zdrojBarev = data.zdrojBarev.slice(0, 20);
        if (typeof data.slogan === 'string') t.slogan = data.slogan.slice(0, 60);
        if (TEMA.maBarvy(t)) t.paleta = TEMA.paletaProUlozeni(t);
        if (typeof data.tabletText1 === 'string') t.tabletText1 = data.tabletText1.slice(0, 80);
        if (typeof data.tabletText2 === 'string') t.tabletText2 = data.tabletText2.slice(0, 80);
        const ulozObrazek = (dataUrl, zaklad) => {
            const m = String(dataUrl || '').match(/^data:image\/(png|jpeg|svg\+xml|webp|x-icon|vnd\.microsoft\.icon);base64,([A-Za-z0-9+/=]+)$/);
            if (!m) return null;
            const pripona = m[1] === 'svg+xml' ? '.svg' : m[1] === 'jpeg' ? '.jpg' : (m[1] === 'x-icon' || m[1] === 'vnd.microsoft.icon') ? '.ico' : '.' + m[1];
            const cil = path.join(KONFIG_DIR, zaklad + pripona);
            fs.writeFileSync(cil, Buffer.from(m[2], 'base64'));
            return cil;
        };
        if (typeof data.logoData === 'string' && data.logoData.length < 4 * 1024 * 1024) {
            const cesta = ulozObrazek(data.logoData, 'logo-ze-serveru');
            if (cesta) t.logo = cesta;
        }
        if (typeof data.tabletObrazekData === 'string' && data.tabletObrazekData.length < 4 * 1024 * 1024) {
            const cesta = ulozObrazek(data.tabletObrazekData, 'tablet-ze-serveru');
            if (cesta) t.tabletObrazek = cesta;
        }
        t.verze = Number(data.verze) || Date.now();
        posledniVzhledVerze = t.verze;
        fs.writeFileSync(THEME_PATH, JSON.stringify(t, null, 2), 'utf-8');
        if (hlavniOkno && !hlavniOkno.isDestroyed()) hlavniOkno.reload();
        if (oknoNastaveni && !oknoNastaveni.isDestroyed()) oknoNastaveni.reload();
        console.log('vzhled prevzat' + (t.companyName ? ' (' + t.companyName + ')' : ''));
    } catch (e) { console.warn('vzhled se nepodarilo prevzit:', e.message); }
}

function stahniVzhledZeServeru() {
    const cil = vzdalenyServer();
    if (!cil || !cil.klic) return;
    const req = http.request({
        method: 'GET', hostname: cil.host, port: cil.port, path: '/api/vzhled',
        headers: { 'x-api-key': cil.klic }, timeout: 5000
    }, res => {
        let data = '';
        res.on('data', d => data += d);
        res.on('end', () => {
            try {
                const v = JSON.parse(data);
                const mistni = Number(ctiTheme().verze) || 0;
                if (Number(v.verze) > mistni) prevezmiVzhled(v);
            } catch (e) {}
        });
    });
    req.on('timeout', () => req.destroy());
    req.on('error', () => {});
    req.end();
}

fs.watchFile(THEME_PATH, { interval: 2000 }, () => {
    try {
        const verze = Number(ctiTheme().verze) || 0;
        if (!verze || verze === posledniVzhledVerze) return;
        posledniVzhledVerze = verze;
        if (hlavniOkno && !hlavniOkno.isDestroyed()) hlavniOkno.reload();
        if (oknoNastaveni && !oknoNastaveni.isDestroyed()) oknoNastaveni.reload();
    } catch (e) {}
});

function pripravTemaKUlozeni(vstup) {
    const t = { ...(vstup || {}) };
    for (const k of ['primarni', 'akcent', 'pozadi', 'text']) {
        if (t[k] === undefined) continue;
        const hex = TEMA.normalizujHex(t[k]);
        if (hex) t[k] = hex; else delete t[k];
    }
    if (t.zaobleni !== undefined && t.zaobleni !== null) {
        const z = Number(t.zaobleni);
        if (Number.isFinite(z)) t.zaobleni = Math.max(0, Math.min(28, Math.round(z))); else delete t.zaobleni;
    }
    if (t.font !== undefined && t.font !== null && !TEMA.jePlatnyNazevPisma(t.font)) t.font = null;
    if (typeof t.companyName === 'string') t.companyName = t.companyName.trim().slice(0, 120);
    if (typeof t.slogan === 'string') t.slogan = t.slogan.trim().slice(0, 60);
    if (TEMA.maBarvy(t)) t.paleta = TEMA.paletaProUlozeni(t); else delete t.paleta;
    return t;
}

ipcMain.handle('vzhled-uloz', (e, vzhled) => {
    const t = pripravTemaKUlozeni(vzhled);
    t.verze = Date.now();
    posledniVzhledVerze = t.verze;
    fs.writeFileSync(THEME_PATH + '.tmp', JSON.stringify(t, null, 2), 'utf-8');
    fs.renameSync(THEME_PATH + '.tmp', THEME_PATH);
    uklidStaraLoga(t);
    if (t.font) pripravPismo(t.font);
    posliVzhledNaServer();
    obnovTrayIkonu();
    return THEME_PATH;
});

ipcMain.handle('vzhled-vychozi', () => ({ ...TEMA.VYCHOZI, paleta: TEMA.paletaProUlozeni({}) }));

ipcMain.handle('vzhled-pisma', () => TEMA.KURATOROVANA_PISMA.map(p => ({
    ...p, offline: p.lokalni || fs.existsSync(path.join(KONFIG_DIR, 'pisma', TEMA.slugPisma(p.nazev), 'pismo.css'))
})));

ipcMain.handle('vzhled-cti', () => ctiTheme());

ipcMain.handle('parovani-vytvor', () => {
    const es = ctiEnvFile(SERVER_ENV_PATH);
    if (!es.API_KEY) return null;
    const os = require('os');
    let ip = '127.0.0.1';
    for (const sit of Object.values(os.networkInterfaces())) {
        for (const r of sit || []) {
            if (r.family === 'IPv4' && !r.internal) { ip = r.address; break; }
        }
    }
    return Buffer.from(JSON.stringify({ host: ip, port: Number(es.PORT || 3000), apiKey: es.API_KEY })).toString('base64');
});

ipcMain.handle('parovani-pouzij', (e, kod) => {
    const data = JSON.parse(Buffer.from(String(kod).trim(), 'base64').toString('utf-8'));
    if (!data.host || !data.apiKey) throw new Error('Neplatný párovací kód.');
    zapisEnvFile(APP_ENV_PATH, { API_HOST: data.host, PORT: data.port || 3000, API_KEY: data.apiKey });
    return data.host;
});

ipcMain.handle('server-start', async () => {
    if (ctiEnvFile(APP_ENV_PATH).SPUSTIT_DB === '1' && !dbProces) {
        spustDatabazi();
        await pockejNaPort(Number(ctiEnvFile(SERVER_ENV_PATH).DB_PORT) || 3306, 15000);
    }
    spustServer();
    return pockejNaServer();
});

ipcMain.handle('server-stav', async () => {
    const port = serverPort();
    if (await zkusZdravi(port)) return { ok: true, port };
    return { ok: false, port, chyba: serverPosledniChyba, log: serverLog.slice(-15) };
});

ipcMain.handle('mssql-test', async (e, data) => {
    const conn = String((data && data.conn) || '').trim();
    const tabulky = ((data && data.tabulky) || []).map(t => String(t || '').trim().replace(/[\[\]]/g, '')).filter(Boolean);
    if (!conn) throw new Error('Vložte connection string.');
    if (tabulky.length !== 3) throw new Error('Vyplňte názvy všech tří tabulek.');
    let sql;
    try { sql = require('mssql'); } catch (er) { throw new Error('Chybí balíček mssql – spusťte npm install ve složce aplikace.'); }
    let pool = null;
    try {
        pool = await new sql.ConnectionPool(conn).connect();
        const req = pool.request();
        tabulky.forEach((t, i) => req.input('t' + i, sql.NVarChar, t));
        const nalezene = (await req.query("SELECT TABLE_NAME FROM INFORMATION_SCHEMA.TABLES WHERE TABLE_TYPE = 'BASE TABLE' AND TABLE_NAME IN (@t0, @t1, @t2)")).recordset.map(r => String(r.TABLE_NAME));
        const chybi = tabulky.filter(t => !nalezene.some(n => n.toLowerCase() === t.toLowerCase()));
        if (chybi.length) throw new Error('Připojení funguje, ale v databázi chybí tabulky: ' + chybi.join(', ') + '. Zkontrolujte názvy.');
        const pocty = [];
        for (const t of tabulky) {
            const r = await pool.request().query('SELECT COUNT(*) AS n FROM [dbo].[' + t + ']');
            pocty.push(t + ': ' + r.recordset[0].n + ' záznamů');
        }
        return { zprava: 'Připojeno k SQL Serveru. ' + pocty.join(', ') + '. Do databáze se nebude nijak zasahovat.' };
    } finally {
        if (pool) { try { await pool.close(); } catch (er) {} }
    }
});

ipcMain.handle('teams-test', async (e, url) => {
    url = String(url || '').trim();
    if (!/^https:\/\//i.test(url)) {
        throw new Error('Vložte adresu webhooku z Teams (Workflows).');
    }
    return new Promise((resolve, reject) => {
        const telo = JSON.stringify({
            type: 'message',
            attachments: [{
                contentType: 'application/vnd.microsoft.card.adaptive',
                content: {
                    $schema: 'http://adaptivecards.io/schemas/adaptive-card.json',
                    type: 'AdaptiveCard',
                    version: '1.4',
                    body: [
                        { type: 'TextBlock', text: 'GuestBook', weight: 'Bolder', size: 'Medium' },
                        { type: 'TextBlock', text: 'Zkušební zpráva z průvodce nastavením. Hlášení o provozu budou chodit sem.', wrap: true }
                    ]
                }
            }]
        });
        const u = new URL(url);
        const req = https.request({
            method: 'POST',
            hostname: u.hostname,
            path: u.pathname + u.search,
            headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(telo) },
            timeout: 8000
        }, res => {
            res.resume();
            if (res.statusCode >= 200 && res.statusCode < 300) resolve(true);
            else reject(new Error('Teams vrátil HTTP ' + res.statusCode + ' – zkontrolujte adresu webhooku a že workflow je zapnutý.'));
        });
        req.on('timeout', () => { req.destroy(); reject(new Error('Teams neodpovídá (timeout).')); });
        req.on('error', reject);
        req.write(telo);
        req.end();
    });
});
function emailModul() {
    const cesta = path.join(SLOZKA_SERVERU, 'email');
    try {
        return require(cesta);
    } catch (er) {
        if (er && er.code === 'MODULE_NOT_FOUND') {
            if (String(er.message).includes(cesta)) throw new Error('Odesílání e-mailů není v této instalaci k dispozici. Aktualizujte GuestBook na novější verzi.');
            throw new Error('Instalaci chybí součást pro odesílání e-mailů. Přeinstalujte prosím GuestBook.');
        }
        throw new Error('Modul pro e-maily se nepodařilo načíst: ' + ((er && er.message) || er));
    }
}

function emailKonfigurace(cfg) {
    const c = cfg || {};
    const zabezpeceni = ['ssl', 'starttls', 'zadne'].includes(c.zabezpeceni) ? c.zabezpeceni : 'starttls';
    const port = Number(c.port);
    const host = String(c.host || '').trim();
    if (!host) throw new Error('Vyplňte adresu SMTP serveru.');
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Port SMTP serveru musí být číslo 1–65535.');
    const odesilatel = String(c.odesilatel || c.uzivatel || '').trim();
    if (!odesilatel) throw new Error('Vyplňte adresu odesílatele.');
    return { host, port, zabezpeceni, uzivatel: String(c.uzivatel || '').trim(), heslo: String(c.heslo || ''), odesilatel };
}

function emailVysledek(r) {
    if (r && typeof r === 'object') return { ok: !!r.ok, zprava: String(r.zprava || (r.ok ? 'Hotovo.' : 'Nepodařilo se.')) };
    return { ok: !!r, zprava: r ? 'Hotovo.' : 'Nepodařilo se.' };
}

ipcMain.handle('email-test', async (e, cfg) => {
    const modul = emailModul();
    if (typeof modul.otestujSmtp !== 'function') throw new Error('Tato verze serveru neumí ověřit spojení s e-mailovým serverem.');
    return emailVysledek(await modul.otestujSmtp(emailKonfigurace(cfg)));
});

ipcMain.handle('email-zkusebni', async (e, cfg, komu) => {
    const adresa = String(komu || '').trim();
    if (!/^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]{2,}$/.test(adresa)) throw new Error('Zadejte platnou e-mailovou adresu, kam zkušební e-mail poslat.');
    const modul = emailModul();
    if (typeof modul.posliTestovaciEmail !== 'function') throw new Error('Tato verze serveru neumí poslat zkušební e-mail.');
    return emailVysledek(await modul.posliTestovaciEmail(emailKonfigurace(cfg), adresa));
});

ipcMain.handle('email-dostupny', () => fs.existsSync(path.join(SLOZKA_SERVERU, 'email', 'index.js')));

const GDPR_SOUBOR = path.join(path.dirname(SERVER_ENV_PATH), 'gdpr.txt');

const GDPR_VYCHOZI_ZALOHA = `Správcem vašich osobních údajů je {firma}. Vaše jméno, kontaktní údaje, podpis a čas návštěvy zpracováváme kvůli evidenci návštěv a ochraně osob a majetku v areálu.

Údaje uchováváme {lhuta} od vaší poslední návštěvy, potom je automaticky smažeme. Máte právo na přístup ke svým údajům, jejich opravu nebo výmaz – obraťte se prosím na recepci.`;

ipcMain.handle('gdpr-vychozi', () => {
    try {
        const modul = require(path.join(SLOZKA_SERVERU, 'gdpr'));
        if (modul && typeof modul.VYCHOZI_TEXT === 'string' && modul.VYCHOZI_TEXT.trim()) return modul.VYCHOZI_TEXT;
    } catch (er) {}
    return GDPR_VYCHOZI_ZALOHA;
});

ipcMain.handle('gdpr-cti', () => {
    try { return fs.readFileSync(GDPR_SOUBOR, 'utf-8'); }
    catch (er) { return ''; }
});

ipcMain.handle('gdpr-zapis', (e, text) => {
    const obsah = String(text || '').replace(/\r\n/g, '\n').trim().slice(0, 4000);
    const docasny = GDPR_SOUBOR + '.tmp';
    fs.mkdirSync(path.dirname(GDPR_SOUBOR), { recursive: true });
    fs.writeFileSync(docasny, obsah ? obsah + '\n' : '', 'utf-8');
    fs.renameSync(docasny, GDPR_SOUBOR);
    return true;
});

ipcMain.handle('autostart', (e, zapnout) => {
    app.setLoginItemSettings({ openAtLogin: !!zapnout });
    return app.getLoginItemSettings().openAtLogin;
});
ipcMain.handle('autostart-stav', () => app.getLoginItemSettings().openAtLogin);
ipcMain.handle('dokoncit-pruvodce', (e, spustitKiosek) => {
    zapisEnvFile(APP_ENV_PATH, { NAKONFIGUROVANO: 1 });
    const oknoPruvodce = BrowserWindow.fromWebContents(e.sender);
    if (!spustitKiosek && oknoPruvodce && !oknoPruvodce.kiosekPoZavreni && !jeJenServer()) {
        oknoPruvodce.kiosekPoZavreni = true;
        oknoPruvodce.once('closed', () => { if (!hlavniOkno) vytvorKiosek(); });
    }
    const eaDok = ctiEnvFile(APP_ENV_PATH);
    if (eaDok.SPUSTIT_DB === '1') spustDatabazi();
    if (eaDok.SPUSTIT_SERVER === '1') spustServer();
    if (!tray) { try { vytvorTray(); } catch (er) {} }
    obnovTrayMenu();
    setTimeout(posliVzhledNaServer, 3000);
    if (spustitKiosek) {
        if (!hlavniOkno) vytvorKiosek();
        BrowserWindow.getAllWindows().forEach(w => { if (w !== hlavniOkno) w.close(); });
    }
    return true;
});
ipcMain.handle('otevri-spravu', () => { otevriSpravu(); return true; });

ipcMain.handle('otevri-nastaveni', () => { vytvorNastaveni(); return true; });
ipcMain.handle('otevri-pruvodce', () => { vytvorPruvodce(); return true; });
function restartujAplikaci() {
    if (process.platform === 'linux') {
        const cesta = process.env.APPIMAGE || process.execPath;
        const argumenty = process.argv.slice(1);
        try {
            spawn('/bin/sh', ['-c', 'sleep 2; exec "$0" "$@"', cesta, ...argumenty],
                { detached: true, stdio: 'ignore' }).unref();
        } catch (e) { app.relaunch(); }
        app.exit(0);
        return;
    }
    if (process.env.APPIMAGE) app.relaunch({ execPath: process.env.APPIMAGE, args: process.argv.slice(1) });
    else app.relaunch();
    app.exit(0);
}
async function restartujAplikaciBezpecne() {
    try { await zastavServerAPockej(); } catch (e) {}
    restartujAplikaci();
}
ipcMain.handle('restart-aplikace', () => { restartujAplikaciBezpecne(); });
ipcMain.handle('otevri-odkaz', (e, url) => {
    url = String(url || '');
    if (/^https:\/\//i.test(url)) require('electron').shell.openExternal(url);
    return true;
});

const SSH_DIR = path.join(KONFIG_DIR, 'ssh');
const SSH_KLIC = path.join(SSH_DIR, 'guestbook_key');
const SSH_KLIC_VEREJNY = SSH_KLIC + '.pub';

function rozdelSshCil(cil) {
    const s = String(cil || '').trim();
    if (!s) return null;
    const m = s.match(/^([^@\s]+)@([^:\s]+)(?::(\d+))?$/);
    if (!m) return null;
    return { ucet: m[1] + '@' + m[2], uzivatel: m[1], host: m[2], port: m[3] || '' };
}

function sshDostupny() {
    try {
        require('child_process').execSync(process.platform === 'win32' ? 'where ssh' : 'which ssh', { stdio: 'ignore' });
        return true;
    } catch (e) { return false; }
}

function otevriCmdOkno(nazev, radky) {
    const skript = path.join(KONFIG_DIR, nazev);
    fs.writeFileSync(skript, '@echo off\r\n' + radky.join('\r\n') + '\r\n', 'utf-8');
    spawn('cmd', ['/c', 'start', '', skript], { detached: true });
}

function otevriTerminal() {
    const ea = ctiEnvFile(APP_ENV_PATH);
    const cil = rozdelSshCil(ea.SSH_CIL);
    const slozka = KONFIG_DIR;
    let sshCmd = null;
    if (cil) {
        const casti = ['ssh'];
        if (fs.existsSync(SSH_KLIC)) casti.push('-i', '"' + SSH_KLIC + '"');
        if (cil.port) casti.push('-p', cil.port);
        casti.push(cil.ucet);
        sshCmd = casti.join(' ');
    }
    try {
        if (process.platform === 'win32') {
            if (sshCmd) otevriCmdOkno('guestbook-terminal.cmd', [
                'echo Pripojuji se na ' + cil.ucet + '...',
                sshCmd,
                'cmd /k'
            ]);
            else otevriCmdOkno('guestbook-terminal.cmd', ['cd /d "' + slozka + '"', 'cmd /k']);
        } else if (process.platform === 'darwin') {
            const prikaz = sshCmd || 'cd "' + slozka + '"';
            spawn('osascript', ['-e', `tell application "Terminal" to do script "${prikaz}"`,
                '-e', 'tell application "Terminal" to activate'], { detached: true });
        } else {
            const emulator = ['x-terminal-emulator', 'gnome-terminal', 'konsole', 'xterm'].find(t => {
                try { require('child_process').execSync('which ' + t, { stdio: 'ignore' }); return true; } catch (e) { return false; }
            });
            if (!emulator) return;
            if (sshCmd) spawn(emulator, ['-e', 'bash', '-c', sshCmd + '; exec bash'], { detached: true });
            else spawn(emulator, [], { cwd: slozka, detached: true });
        }
    } catch (e) { console.warn('terminal se nepodarilo otevrit:', e.message); }
}
ipcMain.handle('otevri-terminal', () => { otevriTerminal(); return true; });

ipcMain.handle('ssh-stav', () => {
    const ea = ctiEnvFile(APP_ENV_PATH);
    return {
        klient: sshDostupny(),
        klic: fs.existsSync(SSH_KLIC),
        cil: ea.SSH_CIL || '',
        klicNaServeru: ea.SSH_KLIC_NAHRAN === '1'
    };
});

ipcMain.handle('ssh-instaluj', async () => {
    if (sshDostupny()) return { klient: true };
    if (process.platform !== 'win32') throw new Error('Na tomhle systému bývá ssh součástí instalace – doinstalujte balíček openssh-client.');
    const psSkript = "$p = Start-Process powershell -ArgumentList '-NoProfile','-WindowStyle','Hidden','-Command','Add-WindowsCapability -Online -Name OpenSSH.Client~~~~0.0.1.0' -Verb RunAs -Wait -PassThru; exit $p.ExitCode";
    await new Promise((resolve, reject) => {
        const p = spawn('powershell', ['-NoProfile', '-Command', psSkript], { windowsHide: true });
        let out = '';
        const limit = setTimeout(() => {
            try { p.kill(); } catch (er) {}
            reject(new Error('Instalace trvá déle než 4 minuty – služba Windows Update je nejspíš zaneprázdněná. Nechte počítač chvíli běžet a zkuste to znovu.'));
        }, 4 * 60 * 1000);
        p.stdout.on('data', d => out += d);
        p.stderr.on('data', d => out += d);
        p.on('exit', kod => {
            clearTimeout(limit);
            if (kod === 0) return resolve();
            if (kod === 1223 || /canceled by the user|operaci zrušil/i.test(out)) {
                return reject(new Error('Povolení správce bylo odmítnuto. Klikněte na 1. znovu a v okně Windows potvrďte „Ano" – bez toho systém OpenSSH nezapne.'));
            }
            reject(new Error('Instalace se nepovedla (kód ' + kod + '). ' + out.slice(-160)));
        });
        p.on('error', e => { clearTimeout(limit); reject(e); });
    });
    if (!sshDostupny()) throw new Error('SSH se nainstaloval, ale systém ho ještě nevidí – restartujte počítač.');
    return { klient: true };
});

ipcMain.handle('ssh-klic-vytvor', async () => {
    if (!sshDostupny()) throw new Error('Nejdřív nainstalujte SSH klienta.');
    fs.mkdirSync(SSH_DIR, { recursive: true });
    if (fs.existsSync(SSH_KLIC)) return { klic: true, verejny: fs.readFileSync(SSH_KLIC_VEREJNY, 'utf-8').trim() };
    await spustPrikaz('ssh-keygen', ['-t', 'ed25519', '-N', '', '-C', 'guestbook', '-f', SSH_KLIC]);
    return { klic: true, verejny: fs.readFileSync(SSH_KLIC_VEREJNY, 'utf-8').trim() };
});

ipcMain.handle('ssh-klic-nahraj', async (e, cilText) => {
    const cil = rozdelSshCil(cilText);
    if (!cil) throw new Error('Adresa musí být ve tvaru uzivatel@server, např. pi@192.168.0.50.');
    if (!fs.existsSync(SSH_KLIC_VEREJNY)) throw new Error('Nejdřív vytvořte přihlašovací klíč.');
    zapisEnvFile(APP_ENV_PATH, { SSH_CIL: cilText.trim() });

    const portArg = cil.port ? ' -p ' + cil.port : '';
    const unixPrikaz = 'mkdir -p ~/.ssh && chmod 700 ~/.ssh && cat >> ~/.ssh/authorized_keys && chmod 600 ~/.ssh/authorized_keys';
    const psSkript = [
        "$k=[Console]::In.ReadToEnd().Trim()",
        "$d=Join-Path $env:USERPROFILE '.ssh'",
        "New-Item -Force -ItemType Directory $d | Out-Null",
        "Add-Content -Path (Join-Path $d 'authorized_keys') -Value $k",
        "try {",
        "  $ad='C:\\ProgramData\\ssh'",
        "  if (Test-Path $ad) {",
        "    $f=Join-Path $ad 'administrators_authorized_keys'",
        "    Add-Content -Path $f -Value $k",
        "    icacls $f /inheritance:r /grant '*S-1-5-32-544:F' /grant '*S-1-5-18:F' | Out-Null",
        "  }",
        "} catch {}",
        "Write-Output 'GUESTBOOK-KLIC-OK'"
    ].join('\n');
    const winPrikaz = 'powershell -NoProfile -EncodedCommand ' + Buffer.from(psSkript, 'utf16le').toString('base64');

    if (process.platform === 'win32') {
        otevriCmdOkno('guestbook-nahraj-klic.cmd', [
            'echo Nahravam pristupovy klic na server ' + cil.ucet + '.',
            'echo Az se server zepta, zadejte heslo uctu na serveru (pri psani se nezobrazuje).',
            'echo.',
            'type "' + SSH_KLIC_VEREJNY + '" | ssh -o StrictHostKeyChecking=accept-new' + portArg + ' ' + cil.ucet + ' "' + unixPrikaz + '"',
            'if not errorlevel 1 goto ok',
            'echo.',
            'echo Server nerozumi linuxovym prikazum - vypada to na Windows server.',
            'echo Zadejte heslo jeste jednou, klic se zapise jejich zpusobem.',
            'echo.',
            'type "' + SSH_KLIC_VEREJNY + '" | ssh -o StrictHostKeyChecking=accept-new' + portArg + ' ' + cil.ucet + ' ' + winPrikaz,
            'if not errorlevel 1 goto ok',
            'echo.',
            'echo Nahrani se NEPOVEDLO - zkontrolujte adresu serveru a heslo a zkuste to znovu.',
            'goto konec',
            ':ok',
            'echo.',
            'echo Klic nahran, okno muzete zavrit a pokracovat krokem 4.',
            ':konec',
            'pause'
        ]);
        return true;
    }

    const portSsh = cil.port ? ' -p ' + cil.port : '';
    const radky = [
        '#!/bin/sh',
        'PUB="' + SSH_KLIC_VEREJNY + '"',
        'CIL="' + cil.ucet + '"',
        'CTL="/tmp/guestbook-ssh-ctl.$$"',
        'echo "Nahravam pristupovy klic na server $CIL."',
        'echo "Zadejte heslo uctu na serveru (pri psani se nezobrazuje)."',
        'echo',
        'ssh -o ControlMaster=yes -o ControlPath="$CTL" -o ControlPersist=120 -o StrictHostKeyChecking=accept-new' + portSsh + ' -fN "$CIL"',
        'if [ $? -ne 0 ]; then',
        '  echo; echo "Pripojeni se nepovedlo - zkontrolujte adresu a heslo a zkuste to znovu."',
        '  echo "Okno zavrete klavesou Enter."; read x; exit 1',
        'fi',
        'OS=$(ssh -o ControlPath="$CTL"' + portSsh + ' "$CIL" ver 2>/dev/null)',
        'case "$OS" in',
        '  *Windows*|*windows*) TYP=windows ;;',
        '  *) TYP=unix ;;',
        'esac',
        'if [ "$TYP" = "windows" ]; then',
        '  echo "Server bezi na Windows - klic zapisuji jejich zpusobem."',
        '  cat "$PUB" | ssh -o ControlPath="$CTL"' + portSsh + ' "$CIL" "' + winPrikaz + '"',
        '  V=$?',
        'else',
        '  cat "$PUB" | ssh -o ControlPath="$CTL"' + portSsh + ' "$CIL" \'' + unixPrikaz + '\'',
        '  V=$?',
        '  if [ $V -ne 0 ]; then',
        '    echo "Server nerozumi linuxovym prikazum - zkousim zapis pro Windows server."',
        '    cat "$PUB" | ssh -o ControlPath="$CTL"' + portSsh + ' "$CIL" "' + winPrikaz + '"',
        '    V=$?',
        '  fi',
        'fi',
        'ssh -O exit -o ControlPath="$CTL"' + portSsh + ' "$CIL" 2>/dev/null',
        'echo',
        'if [ $V -eq 0 ]; then',
        '  echo "Klic nahran, okno muzete zavrit a pokracovat krokem 4."',
        'else',
        '  echo "Nahrani se NEPOVEDLO - zkontrolujte adresu serveru a heslo a zkuste to znovu."',
        'fi',
        'echo "Okno zavrete klavesou Enter."',
        'read x'
    ];
    const skript = path.join(KONFIG_DIR, 'guestbook-nahraj-klic.sh');
    fs.writeFileSync(skript, radky.join('\n') + '\n', { encoding: 'utf-8', mode: 0o755 });

    if (process.platform === 'darwin') {
        spawn('osascript', ['-e', `tell application "Terminal" to do script "bash '${skript}'"`,
            '-e', 'tell application "Terminal" to activate'], { detached: true });
    } else {
        const emulator = ['x-terminal-emulator', 'gnome-terminal', 'konsole', 'xterm', 'lxterminal'].find(t => {
            try { require('child_process').execSync('which ' + t, { stdio: 'ignore' }); return true; } catch (er) { return false; }
        });
        if (!emulator) throw new Error('Nenašel jsem žádný terminál (gnome-terminal, xterm…). Doinstalujte ho a zkuste to znovu.');
        spawn(emulator, ['-e', 'bash', '-c', "bash '" + skript + "'"], { detached: true });
    }
    return true;
});

ipcMain.handle('ssh-test', async (e, cilText) => {
    const cil = rozdelSshCil(cilText);
    if (!cil) throw new Error('Adresa musí být ve tvaru uzivatel@server, např. pi@192.168.0.50.');
    if (!sshDostupny()) throw new Error('Nejdřív nainstalujte SSH klienta.');

    const args = ['-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=accept-new', '-o', 'ConnectTimeout=8'];
    if (fs.existsSync(SSH_KLIC)) args.push('-i', SSH_KLIC);
    if (cil.port) args.push('-p', cil.port);
    args.push(cil.ucet, 'echo guestbook-ok');

    const vysledek = await new Promise(resolve => {
        const p = spawn('ssh', args, { windowsHide: true });
        let out = '';
        p.stdout.on('data', d => out += d);
        p.stderr.on('data', d => out += d);
        p.on('error', () => resolve({ ok: false, vystup: 'ssh se nepodařilo spustit' }));
        p.on('exit', kod => resolve({ ok: kod === 0 && /guestbook-ok/.test(out), vystup: out }));
        setTimeout(() => { try { p.kill(); } catch (er) {} }, 15000);
    });

    if (vysledek.ok) {
        zapisEnvFile(APP_ENV_PATH, { SSH_CIL: cilText.trim(), SSH_KLIC_NAHRAN: 1 });
        return { ok: true, zprava: 'Připojení funguje – terminál se na server přihlásí sám, bez hesla.' };
    }
    const v = vysledek.vystup;
    let rada;
    if (/Permission denied|publickey/i.test(v)) rada = 'Server odmítl klíč – klikněte na „Nahrát klíč na server" a v okně zadejte heslo serverového účtu.';
    else if (/could not resolve|name or service not known|nodename/i.test(v)) rada = 'Adresu serveru se nepodařilo najít – zkontrolujte ji (např. pi@192.168.0.50).';
    else if (/connection refused/i.test(v)) rada = 'Server na téhle adrese SSH nepřijímá – ověřte, že na něm SSH běží a sedí port.';
    else if (/timed out|timeout/i.test(v)) rada = 'Server neodpovídá – zkontrolujte, že je zapnutý a ve stejné síti.';
    else rada = 'Připojení se nepovedlo: ' + v.trim().split('\n').pop();
    return { ok: false, zprava: rada };
});

ipcMain.handle('ssh-uloz', (e, cil) => {
    zapisEnvFile(APP_ENV_PATH, { SSH_CIL: String(cil || '').trim() });
    return true;
});

ipcMain.handle('ssh-zrus', () => {
    zapisEnvFile(APP_ENV_PATH, { SSH_CIL: '', SSH_KLIC_NAHRAN: 0 });
    return true;
});

function mistniIpAdresa() {
    const os = require('os');
    for (const sit of Object.values(os.networkInterfaces())) {
        for (const r of sit || []) {
            if (r.family === 'IPv4' && !r.internal) return r.address;
        }
    }
    return '127.0.0.1';
}

ipcMain.handle('ssh-server-stav', async () => {
    const os = require('os');
    const vysledek = {
        podporovano: process.platform === 'win32',
        nainstalovan: false,
        bezi: false,
        adresa: os.userInfo().username + '@' + mistniIpAdresa()
    };
    if (process.platform !== 'win32') {
        try {
            const out = require('child_process').execSync('systemctl is-active ssh sshd 2>/dev/null || true', { encoding: 'utf-8' });
            vysledek.podporovano = true;
            vysledek.bezi = /\bactive\b/.test(out);
            vysledek.nainstalovan = vysledek.bezi || /inactive|failed/.test(out);
        } catch (e) {}
        return vysledek;
    }
    try {
        const out = require('child_process').execSync('sc query sshd', { encoding: 'utf-8', windowsHide: true });
        vysledek.nainstalovan = true;
        vysledek.bezi = /RUNNING/.test(out);
    } catch (e) {}
    return vysledek;
});

ipcMain.handle('ssh-server-zapni', async () => {
    if (process.platform !== 'win32') {
        throw new Error('Na tomhle systému zapněte SSH server ručně: sudo apt install openssh-server');
    }
    const skript = [
        "$c = Get-WindowsCapability -Online -Name 'OpenSSH.Server~~~~0.0.1.0'",
        "if ($c.State -ne 'Installed') { Add-WindowsCapability -Online -Name 'OpenSSH.Server~~~~0.0.1.0' | Out-Null }",
        "Set-Service -Name sshd -StartupType Automatic",
        "Start-Service sshd",
        "if (-not (Get-NetFirewallRule -Name 'GuestBook-SSH' -ErrorAction SilentlyContinue)) {",
        "  New-NetFirewallRule -Name 'GuestBook-SSH' -DisplayName 'GuestBook SSH server' -Enabled True -Direction Inbound -Protocol TCP -Action Allow -LocalPort 22 | Out-Null",
        "}"
    ].join('; ');
    await new Promise((resolve, reject) => {
        const p = spawn('powershell', ['-NoProfile', '-Command', skript], { windowsHide: true });
        let out = '';
        p.stdout.on('data', d => out += d);
        p.stderr.on('data', d => out += d);
        p.on('exit', kod => kod === 0 ? resolve()
            : reject(new Error('Zapnutí se nepovedlo. Spusťte GuestBook jako správce a zkuste to znovu. ' + out.trim().slice(-200))));
        p.on('error', reject);
    });
    return true;
});

ipcMain.handle('existuje-heslo-spravy', async () => {
    if (ctiEnvFile(SERVER_ENV_PATH).ADMIN_HESLO) return true;
    const cil = vzdalenyServer();
    if (!cil || !cil.klic) return false;
    try { return !!(await dotazNaApi(cil, '/api/heslo-existuje', 'GET')).existuje; }
    catch (e) { return true; } 
});
ipcMain.handle('over-heslo-spravy', async (e, heslo) => {
    const ulozene = ctiEnvFile(SERVER_ENV_PATH).ADMIN_HESLO || '';
    if (ulozene) {
        const a = Buffer.from(String(heslo || ''));
        const b = Buffer.from(ulozene);
        return a.length === b.length && require('crypto').timingSafeEqual(a, b);
    }
    const cil = vzdalenyServer();
    if (!cil || !cil.klic) return true; 
    try { return !!(await dotazNaApi(cil, '/api/over-heslo', 'POST', { heslo: String(heslo || '') })).ok; }
    catch (er) { throw new Error('Server je teď nedostupný, heslo nejde ověřit. Zkuste to za chvíli.'); }
});

const PRUVODCE_POSTUP = path.join(KONFIG_DIR, 'pruvodce-postup.json');
ipcMain.handle('pruvodce-postup-cti', () => {
    try { return JSON.parse(fs.readFileSync(PRUVODCE_POSTUP, 'utf-8')); }
    catch (e) { return null; }
});
ipcMain.handle('pruvodce-postup-zapis', (e, data) => {
    const tmp = PRUVODCE_POSTUP + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(data || {}), { encoding: 'utf-8', mode: 0o600 });
    fs.renameSync(tmp, PRUVODCE_POSTUP);
    return true;
});
ipcMain.handle('pruvodce-postup-smaz', () => {
    try { fs.rmSync(PRUVODCE_POSTUP, { force: true }); } catch (e) {}
    return true;
});
ipcMain.handle('pruvodce-logo-prevezmi', (e, data) => {
    const POVOLENE = { '.png': 'png', '.jpg': 'jpg', '.jpeg': 'jpg', '.svg': 'svg', '.webp': 'webp' };
    const MAX = 4 * 1024 * 1024;
    let buffer, ext, nazev;
    if (data && data.cesta) {
        const src = String(data.cesta);
        ext = POVOLENE[path.extname(src).toLowerCase()];
        if (!ext) throw new Error('Tento soubor není podporovaný obrázek. Použijte PNG, JPG, SVG nebo WebP.');
        if (fs.statSync(src).size > MAX) throw new Error('Logo je větší než 4 MB. Použijte menší soubor.');
        buffer = fs.readFileSync(src);
        nazev = path.basename(src);
    } else if (data && typeof data.dataUrl === 'string') {
        const m = data.dataUrl.match(/^data:image\/(png|jpeg|svg\+xml|webp);base64,(.+)$/);
        if (!m) throw new Error('Tento soubor není podporovaný obrázek. Použijte PNG, JPG, SVG nebo WebP.');
        ext = { png: 'png', jpeg: 'jpg', 'svg+xml': 'svg', webp: 'webp' }[m[1]];
        buffer = Buffer.from(m[2], 'base64');
        if (buffer.length > MAX) throw new Error('Logo je větší než 4 MB. Použijte menší soubor.');
        nazev = String(data.nazev || ('logo.' + ext));
    } else {
        throw new Error('Nebyl předán žádný soubor.');
    }
    const cil = path.join(KONFIG_DIR, 'logo-vlastni.' + ext);
    fs.writeFileSync(cil, buffer);
    return { cesta: cil, nazev, dataUrl: logoDataUrl(cil) };
});

function provedPovel(povel) {
    if (!povel || Date.now() - (povel.cas || 0) > 60000) return;
    console.log('povel ze spravy:', povel.akce);
    if (povel.akce === 'restart') restartujAplikaci();
    else if (povel.akce === 'nastaveni') vytvorNastaveni();
    else if (povel.akce === 'terminal') otevriTerminal();
    else if (povel.akce === 'vzhled') prevezmiVzhled(povel.data || {});
}

const POVEL_SOUBOR = path.join(KONFIG_DIR, 'guestbook-povel.json');
setInterval(() => {
    try {
        if (!fs.existsSync(POVEL_SOUBOR)) return;
        const povel = JSON.parse(fs.readFileSync(POVEL_SOUBOR, 'utf-8'));
        fs.unlinkSync(POVEL_SOUBOR);
        if (jeJenServer()) return;
        provedPovel(povel);
    } catch (e) {}
}, 2500);

setInterval(() => {
    stahniVzhledZeServeru();
    const cil = vzdalenyServer();
    if (!cil || !cil.klic) return;
    const req = http.request({
        method: 'GET', hostname: cil.host, port: cil.port, path: '/api/kiosek-povel',
        headers: { 'x-api-key': cil.klic }, timeout: 4000
    }, res => {
        let data = '';
        res.on('data', d => data += d);
        res.on('end', () => { try { provedPovel(JSON.parse(data).povel); } catch (e) {} });
    });
    req.on('timeout', () => req.destroy());
    req.on('error', () => {});
    req.end();
}, 5000);

ipcMain.handle('server-restart', async () => {
    if (serverProces) {
        zastavServer();
        await new Promise(r => setTimeout(r, 800));
    }
    spustServer();
    return pockejNaServer();
});

ipcMain.handle('obnov-kiosek', () => {
    if (hlavniOkno && !hlavniOkno.isDestroyed()) { hlavniOkno.reload(); return true; }
    return false;
});

function servisniPozadavek(argv) {
    const prepinace = {
        '--kiosek': 'kiosek', '--nastaveni': 'nastaveni', '--sprava': 'sprava', '--pruvodce': 'pruvodce',
        '--diagnostika': 'diagnostika', '--konzole': 'debug', '--server': 'server'
    };
    const seznam = Array.isArray(argv) ? argv : [];
    const nalezeny = seznam.find(a => prepinace[a]);
    return { cil: nalezeny ? prepinace[nalezeny] : null, devtools: seznam.includes('--devtools') };
}

function spustSluzby() {
    const ea = ctiEnvFile(APP_ENV_PATH);
    if (ea.SPUSTIT_DB === '1' && !dbProces) spustDatabazi();
    if (ea.SPUSTIT_SERVER === '1' || jeJenServer()) spustServer();
}

async function zastavServerAPockej() {
    const stary = serverProces;
    if (!stary) return;
    let skoncil = false;
    const konec = new Promise(r => stary.once('exit', () => { skoncil = true; r(); }));
    zastavServer();
    await Promise.race([konec, new Promise(r => setTimeout(r, 7000))]);
    if (!skoncil) {
        try { stary.kill('SIGKILL'); } catch (e) {}
        await Promise.race([konec, new Promise(r => setTimeout(r, 1500))]);
    }
}

async function restartujServer() {
    await zastavServerAPockej();
    spustServer();
    obnovTrayMenu();
    return pockejNaServer();
}

function zobrazDiagnostikuKiosku() {
    if (!hlavniOkno || hlavniOkno.isDestroyed()) vytvorKiosek();
    const wc = hlavniOkno.webContents;
    const posli = () => { try { wc.send('servis-zobraz', 'diagnostika'); } catch (e) {} };
    if (wc.isLoading() || !wc.getURL()) wc.once('did-finish-load', posli);
    else posli();
    return hlavniOkno;
}

function otevrenyPruvodce() {
    return ladeni.vsechnaOkna().find(o => /pruvodce\.html/i.test(o.webContents.getURL())) || null;
}

async function otevriServisniCil(cil, sDevtools) {
    let okno = null;
    if (cil === 'kiosek') {
        if (!hlavniOkno || hlavniOkno.isDestroyed()) vytvorKiosek();
        okno = hlavniOkno;
    } else if (cil === 'nastaveni') okno = vytvorNastaveni();
    else if (cil === 'pruvodce') okno = otevrenyPruvodce() || vytvorPruvodce();
    else if (cil === 'diagnostika') okno = zobrazDiagnostikuKiosku();
    else if (cil === 'debug') okno = ladeni.otevriLadeni();
    else if (cil === 'sprava') {
        if (serverProces && !(await zkusZdravi(serverPort()))) await pockejNaServer();
        await otevriSpravu();
        okno = oknoSpravy;
    } else if (cil === 'server') {
        spustServer();
        obnovTrayMenu();
        return null;
    } else return null;
    if (okno && !okno.isDestroyed()) {
        if (okno.isMinimized()) okno.restore();
        okno.show();
        okno.focus();
        if (sDevtools && !okno.webContents.isDevToolsOpened()) okno.webContents.openDevTools({ mode: 'detach' });
    }
    return okno;
}

function prevezmiPozadavekDruheInstance(argv) {
    const { cil, devtools } = servisniPozadavek(argv);
    if (!cil) return false;
    console.log('Další spuštění s požadavkem „' + cil + '“ – vyřizuje ho běžící aplikace.');
    otevriServisniCil(cil, devtools).catch(e => console.error('Požadavek „' + cil + '“ se nepodařilo vyřídit:', e));
    return true;
}

ladeni.nastav({
    KONFIG_DIR, APP_ENV_PATH, SERVER_ENV_PATH, THEME_PATH, SLOZKA_APLIKACE, SLOZKA_SERVERU,
    ctiEnvFile, dotazNaApi, adresaSpravy, serverPort, vzdalenyServer, jeJenServer, restartujServer, restartujAplikaci, zastavServerAPockej,
    hlavniOkno: () => hlavniOkno,
    serverProces: () => serverProces,
    serverPosledniChyba: () => serverPosledniChyba,
    dbProces: () => dbProces,
    maPin: () => !!ctiEnvFile(APP_ENV_PATH).ADMIN_PIN,
    otevri: (cil) => { otevriServisniCil(cil).catch(e => console.error('Okno „' + cil + '“ se nepodařilo otevřít:', e)); }
});
if (zamekInstance) ladeni.zacni(KONFIG_DIR);

app.whenReady().then(() => {
    if (!zamekInstance) return;
    migrujStareEnv();
    srovnejApiKlice();

    session.defaultSession.setDevicePermissionHandler((details) => {
        if (details.deviceType === 'hid' && details.device.vendorId === 0x056A) return true;
        return false;
    });
    session.defaultSession.setPermissionCheckHandler((webContents, permission) => permission === 'hid');
    session.defaultSession.on('select-hid-device', (event, details, callback) => {
        event.preventDefault();
        const pad = details.deviceList.find(d => d.vendorId === 0x056A);
        callback(pad ? pad.deviceId : null);
    });

    vytvorTray();

    const pozadavek = servisniPozadavek(process.argv).cil;
    if (pozadavek === 'pruvodce') { vytvorPruvodce(); return; }
    if (['sprava', 'server', 'nastaveni'].includes(pozadavek)) { spustSluzby(); otevriServisniCil(pozadavek); return; }

    if (!jeNakonfigurovano()) { vytvorPruvodce(); if (pozadavek === 'debug') ladeni.otevriLadeni(); return; }

    const eaStart = ctiEnvFile(APP_ENV_PATH);
    if (eaStart.SPUSTIT_DB === '1') spustDatabazi();
    if (eaStart.SPUSTIT_SERVER === '1') spustServer();
    if (!jeJenServer()) vytvorKiosek();
    setTimeout(posliVzhledNaServer, 8000);
    if (pozadavek) otevriServisniCil(pozadavek);
});

function ohlasVypnuti() {
    return new Promise((resolve) => {
        try {
            const ea = ctiEnvFile(APP_ENV_PATH);
            const es = ctiEnvFile(SERVER_ENV_PATH);
            const host = (!ea.API_HOST || ea.SPUSTIT_SERVER === '1') ? '127.0.0.1' : ea.API_HOST;
            const port = Number(es.PORT || ea.PORT) || 3000;
            const klic = String(ea.API_KEY || es.API_KEY || '');
            if (!klic) return resolve();
            const telo = JSON.stringify({ vypnuto: true });
            const req = http.request({
                method: 'POST', hostname: host, port, path: '/api/stav-kiosku',
                headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(telo), 'x-api-key': klic },
                timeout: 800
            }, res => { res.resume(); res.on('end', resolve); });
            req.on('timeout', () => { req.destroy(); resolve(); });
            req.on('error', () => resolve());
            req.write(telo);
            req.end();
        } catch (e) { resolve(); }
    });
}

let ukoncovani = false;
app.on('before-quit', (udalost) => {
    if (ukoncovani || !zamekInstance) return;
    ukoncovani = true;
    udalost.preventDefault();
    ohlasVypnuti().then(() => {
        zastavServer();
        return dbProces ? zastavDatabazi() : null;
    }).catch(() => {}).finally(() => app.exit(0));
});
app.on('window-all-closed', () => { if (!tray) app.quit(); });

if (process.platform === 'darwin') {
    app.setAboutPanelOptions({
        applicationName: 'GuestBook',
        applicationVersion: app.getVersion(),
        version: '',
        copyright: '© LINTECH, spol. s r.o.',
        credits: 'Kniha návštěv pro recepci'
    });
    app.whenReady().then(() => {
        if (!zamekInstance) return;
        Menu.setApplicationMenu(Menu.buildFromTemplate([
            {
                label: 'GuestBook',
                submenu: [
                    { role: 'about', label: 'O aplikaci GuestBook' },
                    { type: 'separator' },
                    { role: 'hide', label: 'Skrýt GuestBook' },
                    { role: 'hideOthers', label: 'Skrýt ostatní' },
                    { role: 'unhide', label: 'Zobrazit vše' },
                    { type: 'separator' },
                    { role: 'quit', label: 'Ukončit GuestBook' }
                ]
            },
            {
                label: 'Úpravy',
                submenu: [
                    { role: 'undo', label: 'Zpět' },
                    { role: 'redo', label: 'Znovu' },
                    { type: 'separator' },
                    { role: 'cut', label: 'Vyjmout' },
                    { role: 'copy', label: 'Kopírovat' },
                    { role: 'paste', label: 'Vložit' },
                    { role: 'selectAll', label: 'Vybrat vše' }
                ]
            },
            {
                label: 'Okno',
                submenu: [
                    { role: 'minimize', label: 'Minimalizovat' },
                    { role: 'zoom', label: 'Zvětšit' },
                    { role: 'togglefullscreen', label: 'Celá obrazovka' },
                    { type: 'separator' },
                    { role: 'close', label: 'Zavřít okno' },
                    { role: 'front', label: 'Vše do popředí' }
                ]
            }
        ]));
    });
    app.on('activate', (udalost, viditelnaOkna) => {
        if (!zamekInstance || viditelnaOkna) return;
        const okna = BrowserWindow.getAllWindows();
        if (okna.length) { okna[0].show(); okna[0].focus(); return; }
        if (!jeNakonfigurovano()) vytvorPruvodce();
        else if (jeJenServer()) otevriSpravu();
        else vytvorKiosek();
    });
}
