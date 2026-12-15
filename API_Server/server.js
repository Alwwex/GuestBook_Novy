const express = require('express');
const mysql = require('mysql2/promise');
const cors = require('cors');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');

const ENV_PATH = process.env.SERVER_ENV_PATH || path.join(__dirname, '.env');

function loadEnv() {
    const envPath = ENV_PATH;
    const out = {};
    if (!fs.existsSync(envPath)) return out;
    for (const line of fs.readFileSync(envPath, 'utf-8').split(/\r?\n/)) {
        const t = line.trim();
        if (!t || t.startsWith('#')) continue;
        const i = t.indexOf('=');
        if (i === -1) continue;
        let v = t.slice(i + 1).trim();
        if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
        out[t.slice(0, i).trim()] = v;
    }
    return out;
}
const ENV = loadEnv();

const CONFIG = {
    PORT: Number(ENV.PORT) || 3000,
    HOST: process.env.SERVER_HOST_OVERRIDE || ENV.HOST || '127.0.0.1',
    ADMIN_PATH: (ENV.ADMIN_PATH || '/sprava').replace(/\/+$/, ''),
    ADMIN_PORT: Number(ENV.ADMIN_PORT) || 8889,
    ADMIN_HESLO: ENV.ADMIN_HESLO || '',
    OZNAMENI: {
        kanal: ((k => ['none', 'teams', 'webhook', 'email'].includes(k) ? k : 'none')((ENV.OZNAMENI_KANAL || 'none').toLowerCase())),
        teamsUrl: ENV.OZNAMENI_TEAMS_URL || '',
        webhookUrl: ENV.OZNAMENI_WEBHOOK_URL || '',
        webhookTajemstvi: ENV.OZNAMENI_WEBHOOK_TAJEMSTVI || ''
    },
    API_KEY: ENV.API_KEY || '',
    FSS_KEY: ENV.FSS_ENCRYPTION_KEY || '',
    DB: {
        host: ENV.DB_HOST || '127.0.0.1',
        port: Number(ENV.DB_PORT) || 3306,
        user: ENV.DB_USER || 'root',
        password: ENV.DB_PASSWORD || '',
        database: ENV.DB_NAME || 'evidence_navstev',
        waitForConnections: true,
        connectionLimit: 10,
        charset: 'utf8mb4'
    },
    SIGNATURES_DIR: process.env.SIGNATURES_DIR || path.join(__dirname, 'signatures'),
    RATE_LIMIT_WINDOW_MS: 60 * 1000,
    RATE_LIMIT_MAX: 120,
    RATE_LIMIT_MAX_STRICT: 10,
};

if (!CONFIG.API_KEY || CONFIG.API_KEY.length < 16) {
    console.error('Chybí nebo je příliš krátký API_KEY v .env (min. 16 znaků).');
    console.error('   Zkopírujte .env.example jako .env vedle server.js a vyplňte hodnoty.');
    process.exit(1);
}
if (!/^[0-9a-fA-F]{64}$/.test(CONFIG.FSS_KEY)) {
    console.error('Chybí platný FSS_ENCRYPTION_KEY v .env (64 hex znaků = 32 bajtů).');
    console.error('   Vygenerujte: node -e "console.log(require(\'crypto\').randomBytes(32).toString(\'hex\'))"');
    process.exit(1);
}
let FSS_KEY_BUF = Buffer.from(CONFIG.FSS_KEY, 'hex');

let hesloPraveVygenerovano = false;
if (!CONFIG.ADMIN_HESLO) {
    CONFIG.ADMIN_HESLO = crypto.randomBytes(9).toString('base64url');
    hesloPraveVygenerovano = true;
    try {
        fs.appendFileSync(ENV_PATH, `\nADMIN_HESLO=${CONFIG.ADMIN_HESLO}\n`);
        console.log('vygenerovano nove heslo do spravy a ulozeno do .env');
    } catch (e) {
        console.warn('heslo do spravy se nepodarilo zapsat do .env, plati jen do restartu');
    }
}

const app = express();

function jeCestaSpravyPouze(p) {
    return /^\/sprava(_[a-z0-9]+|\d*)(\/|$)/i.test(p) || p.startsWith('/api/admin/');
}
function escHtml(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
const SDILENE_API_CESTY = new Set([
    '/api/export-db',
    '/api/nacti-aktivni', '/api/nacti-dochazku', '/api/nacti-pravidla', '/api/nacti-vsechny-cleny',
    '/api/smaz-osobu', '/api/smaz-pravidla', '/api/smaz-stranku',
    '/api/uloz-pravidla-davka', '/api/uloz-pravidlo', '/api/uprav-pravidlo',
    '/api/zaznamenej-odchod'
]);
app.use((req, res, next) => {
    const naPortuSpravy = req.socket.localPort === CONFIG.ADMIN_PORT;
    const pouzeSprava = jeCestaSpravyPouze(req.path);
    const sdilena = req.path === '/api/health' || req.path === '/health' || SDILENE_API_CESTY.has(req.path);
    if (naPortuSpravy && !pouzeSprava && !sdilena) return res.status(404).send('Nenalezeno.');
    if (!naPortuSpravy && pouzeSprava) return res.status(404).send('Nenalezeno.');
    next();
});

if (!fs.existsSync(CONFIG.SIGNATURES_DIR)) {
    fs.mkdirSync(CONFIG.SIGNATURES_DIR, { recursive: true });
}

function encryptFss(plaintext) {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', FSS_KEY_BUF, iv);
    const enc = Buffer.concat([cipher.update(Buffer.from(plaintext, 'utf-8')), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), enc]).toString('base64');
}
function decryptFss(payloadB64) {
    const buf = Buffer.from(payloadB64, 'base64');
    const iv = buf.subarray(0, 12), tag = buf.subarray(12, 28), data = buf.subarray(28);
    const d = crypto.createDecipheriv('aes-256-gcm', FSS_KEY_BUF, iv);
    d.setAuthTag(tag);
    return Buffer.concat([d.update(data), d.final()]).toString('utf-8');
}

function urciTypDatabaze(env) {
    const t = String(env.DB_TYP || '').trim().toLowerCase();
    if (t === 'sqlite' || t === 'mysql' || t === 'mssql') return t;
    if (t === 'mariadb') return 'mysql';
    if (!t && (env.DB_PASSWORD || env.DB_CONNECTION_STRING)) return env.DB_CONNECTION_STRING ? 'mssql' : 'mysql';
    return 'sqlite';
}
const DB_TYP = urciTypDatabaze(ENV);
const DB_SOUBOR = (ENV.DB_SOUBOR || '').trim()
    ? path.resolve(path.dirname(ENV_PATH), ENV.DB_SOUBOR.trim())
    : path.join(path.dirname(ENV_PATH), 'guestbook.db');
let vestavena = null;
let rozsireneSchema = DB_TYP === 'sqlite';
const MSSQL_TABULKY = {
    navstevnici: ENV.DB_TABULKA_NAVSTEVNICI || 'TabEnNavstevnici',
    dochazka: ENV.DB_TABULKA_DOCHAZKA || 'TabEnDochazka',
    pravidla: ENV.DB_TABULKA_PRAVIDLA || 'TabEnPravidla'
};

let pool, mssqlLib = null, mssqlPool = null, mssqlPripojovani = null;
if (DB_TYP === 'mssql') {
    mssqlLib = require('mssql');
    pool = {
        end() { const p = mssqlPool; mssqlPool = null; return p ? p.close() : Promise.resolve(); },
        getConnection() { return Promise.reject(new Error('Přímý pool je dostupný jen pro MariaDB/MySQL.')); }
    };
} else if (DB_TYP === 'sqlite') {
    const { VestavenaDatabaze } = require('./db/sqlite');
    vestavena = new VestavenaDatabaze(DB_SOUBOR);
    pool = {
        end() { vestavena.zavri(); return Promise.resolve(); },
        getConnection() { return Promise.reject(new Error('Přímý pool je dostupný jen pro MariaDB/MySQL.')); }
    };
} else {
    pool = mysql.createPool(CONFIG.DB);
}

async function mssqlSpojeni() {
    if (mssqlPool && mssqlPool.connected) return mssqlPool;
    if (!mssqlPripojovani) {
        const cfg = ENV.DB_CONNECTION_STRING || {
            server: CONFIG.DB.host,
            port: CONFIG.DB.port,
            database: CONFIG.DB.database,
            user: CONFIG.DB.user,
            password: CONFIG.DB.password,
            options: { encrypt: true, trustServerCertificate: true }
        };
        mssqlPripojovani = new mssqlLib.ConnectionPool(cfg).connect()
            .then(p => { mssqlPool = p; mssqlPripojovani = null; return p; })
            .catch(e => { mssqlPripojovani = null; throw e; });
    }
    return mssqlPripojovani;
}

function prelozTabulky(sql) {
    return sql
        .replace(/\bnavstevnici\b/g, '[dbo].[' + MSSQL_TABULKY.navstevnici + ']')
        .replace(/\bdochazka\b/g, '[dbo].[' + MSSQL_TABULKY.dochazka + ']')
        .replace(/\bpravidla\b/g, '[dbo].[' + MSSQL_TABULKY.pravidla + ']');
}

function prelozSql(sql) {
    let s = prelozTabulky(sql);
    s = s.replace(/\bNOW\(\)/gi, 'GETDATE()');
    s = s.replace(/\bIFNULL\(/gi, 'ISNULL(');
    s = s.replace(/DATE_FORMAT\(([^,]+),\s*'%d\.%m\.%Y %H:%i'\)/gi, "FORMAT($1, 'dd.MM.yyyy HH:mm')");
    s = s.replace(/ORDER BY ([^()]+?)\s+LIMIT\s+(\d+)/gi, 'ORDER BY $1 OFFSET 0 ROWS FETCH NEXT $2 ROWS ONLY');
    s = s.replace(/\sLIMIT\s+(\d+)/gi, ' ORDER BY (SELECT NULL) OFFSET 0 ROWS FETCH NEXT $1 ROWS ONLY');
    let i = 0;
    s = s.replace(/\?/g, () => '@p' + (i++));
    return s;
}

function mssqlVstup(req2, params) {
    params.forEach((v, idx) => {
        if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(v)) v = v.replace(' ', 'T');
        if (v === null || v === undefined) req2.input('p' + idx, mssqlLib.NVarChar(mssqlLib.MAX), null);
        else if (typeof v === 'string') req2.input('p' + idx, mssqlLib.NVarChar(mssqlLib.MAX), v);
        else if (typeof v === 'number' && Number.isInteger(v)) req2.input('p' + idx, mssqlLib.Int, v);
        else if (typeof v === 'number') req2.input('p' + idx, mssqlLib.Float, v);
        else req2.input('p' + idx, v);
    });
}

async function dbQuery(sql, params = []) {
    if (DB_TYP === 'sqlite') return vestavena.dotaz(sql, params);
    if (DB_TYP !== 'mssql') {
        const conn = await pool.getConnection();
        try { const [rows] = await conn.execute(sql, params); return rows; }
        finally { conn.release(); }
    }
    const p = await mssqlSpojeni();
    const jeInsert = /^\s*INSERT\b/i.test(sql);
    let s = prelozSql(sql);
    if (jeInsert) s += '; SELECT SCOPE_IDENTITY() AS insertId;';
    const req2 = p.request();
    mssqlVstup(req2, params);
    const v = await req2.query(s);
    if (jeInsert) return { insertId: Number(((v.recordset || [])[0] || {}).insertId) };
    return v.recordset || { affectedRows: (v.rowsAffected || [])[0] || 0 };
}

const MSSQL_POPIS_TABULKY = `SELECT c.COLUMN_NAME AS Field,
       c.DATA_TYPE + CASE WHEN c.CHARACTER_MAXIMUM_LENGTH = -1 THEN '(max)' ELSE '' END AS Type,
       CASE WHEN k.COLUMN_NAME IS NULL THEN '' ELSE 'PRI' END AS [Key]
FROM INFORMATION_SCHEMA.COLUMNS c
LEFT JOIN (
    SELECT kcu.TABLE_NAME, kcu.COLUMN_NAME
    FROM INFORMATION_SCHEMA.TABLE_CONSTRAINTS tc
    JOIN INFORMATION_SCHEMA.KEY_COLUMN_USAGE kcu ON tc.CONSTRAINT_NAME = kcu.CONSTRAINT_NAME
    WHERE tc.CONSTRAINT_TYPE = 'PRIMARY KEY'
) k ON k.TABLE_NAME = c.TABLE_NAME AND k.COLUMN_NAME = c.COLUMN_NAME
WHERE c.TABLE_NAME = @p0
ORDER BY c.ORDINAL_POSITION`;

async function dbQueryId(sql, params = []) {
    if (DB_TYP === 'sqlite') return vestavena.dotazId(sql, params);
    if (DB_TYP !== 'mssql') {
        const conn = await pool.getConnection();
        try { const [rows] = await conn.query(sql, params); return rows; }
        finally { conn.release(); }
    }
    const p = await mssqlSpojeni();
    if (sql === 'SHOW TABLES') {
        const v = await p.request().query("SELECT TABLE_NAME FROM INFORMATION_SCHEMA.TABLES WHERE TABLE_TYPE = 'BASE TABLE' ORDER BY TABLE_NAME");
        return v.recordset;
    }
    if (sql === 'DESCRIBE ??') {
        const req2 = p.request();
        req2.input('p0', mssqlLib.NVarChar(mssqlLib.MAX), String(params[0]));
        return (await req2.query(MSSQL_POPIS_TABULKY)).recordset;
    }
    const hodnoty = [];
    const kopie = params.slice();
    let s = sql.replace(/\?\?|\?/g, m => {
        const v = kopie.shift();
        if (m === '??') return '[' + String(v).replace(/[\[\]]/g, '') + ']';
        hodnoty.push(v);
        return '?';
    });
    if (/ LIMIT \? OFFSET \?$/.test(s)) {
        s = s.replace(/ LIMIT \? OFFSET \?$/, (/ ORDER BY /.test(s) ? '' : ' ORDER BY (SELECT NULL)') + ' OFFSET ? ROWS FETCH NEXT ? ROWS ONLY');
        const off = hodnoty.pop(), lim = hodnoty.pop();
        hodnoty.push(off, lim);
    }
    s = s.replace(/\[([^\]]+)\] LIKE \?/g, 'CAST([$1] AS NVARCHAR(MAX)) LIKE ?');
    let i = 0;
    s = s.replace(/\?/g, () => '@p' + (i++));
    const req2 = p.request();
    mssqlVstup(req2, hodnoty);
    const v = await req2.query(s);
    return v.recordset || { affectedRows: (v.rowsAffected || [])[0] || 0 };
}

let databazePripravena = false;
let pripravaDatabaze = null;
function pripravDatabazi() {
    if (databazePripravena) return Promise.resolve();
    if (!pripravaDatabaze) {
        pripravaDatabaze = (async () => {
            if (DB_TYP === 'sqlite') {
                vestavena.otevri();
                const i = vestavena.informace();
                console.log('vestavena databaze pripravena: ' + i.soubor + ' (schema v' + i.verze + ')');
                rozsireneSchema = true;
            } else {
                await dbQuery('SELECT 1');
                console.log('databaze pripojena (' + (DB_TYP === 'mssql' ? 'Microsoft SQL Server' : 'MySQL/MariaDB') + ')');
                if (DB_TYP === 'mysql') {
                    const { migrujMysql, maRozsireneSchema } = require('./db/mysql');
                    await migrujMysql(dbQuery);
                    rozsireneSchema = await maRozsireneSchema(dbQuery);
                    if (!rozsireneSchema) console.warn('databaze nema sloupce pro hostitele (chybi opravneni ALTER?) – hostitele a ucel navstevy jsou vypnute');
                }
            }
            databazePripravena = true;
        })().finally(() => { pripravaDatabaze = null; });
    }
    return pripravaDatabaze;
}

const rateLimitMap = new Map();
function rateLimit(maxRequests, windowMs = 60000) {
    return (req, res, next) => {
        const key = req.ip + ':' + req.path;
        const now = Date.now();
        const windowStart = now - windowMs;
        if (!rateLimitMap.has(key)) rateLimitMap.set(key, []);
        const timestamps = rateLimitMap.get(key).filter(t => t > windowStart);
        if (timestamps.length >= maxRequests) {
            return res.status(429).json({ error: 'Příliš mnoho požadavků. Zkuste to znovu za chvíli.' });
        }
        timestamps.push(now);
        rateLimitMap.set(key, timestamps);
        if (timestamps.length === 1) setTimeout(() => rateLimitMap.delete(key), windowMs * 5);
        next();
    };
}

function jePrivatniIP(addr) {
    const ip = String(addr).replace(/^::ffff:/, '');
    if (ip === '127.0.0.1' || ip === '::1') return true;
    if (/^10\./.test(ip)) return true;
    if (/^192\.168\./.test(ip)) return true;
    if (/^172\.(1[6-9]|2\d|3[01])\./.test(ip)) return true;
    if (/^169\.254\./.test(ip)) return true;
    return false;
}
const LAN_ONLY = ENV.LAN_ONLY === '1' || ENV.LAN_ONLY === 'true';
app.set('trust proxy', true);
app.use((req, res, next) => {
    const remoteAddr = req.socket.remoteAddress || '';
    if (CONFIG.HOST === '127.0.0.1') {
        const isLocalhost = ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(remoteAddr);
        if (!isLocalhost) {
            console.warn(`odmitnut pristup z ${remoteAddr} na ${req.path}`);
            return res.status(403).json({ error: 'Přístup odmítnut.' });
        }
    } else if (LAN_ONLY && !jePrivatniIP(remoteAddr)) {
        console.warn(`odmitnut pristup z verejne IP ${remoteAddr} na ${req.path}`);
        return res.status(403).json({ error: 'Přístup odmítnut.' });
    }
    next();
});

app.use(cors({
    origin: CONFIG.HOST === '127.0.0.1'
        ? ['http://localhost:' + CONFIG.PORT, 'http://127.0.0.1:' + CONFIG.PORT, 'null']
        : true,
    methods: ['GET', 'POST'],
    allowedHeaders: ['Content-Type', 'X-API-Key', 'X-Admin-Token'],
    credentials: false
}));

app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('X-XSS-Protection', '1; mode=block');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Cache-Control', 'no-store');
    next();
});

app.use((req, res, next) => {
    if (req.method === 'GET' || req.method === 'HEAD') return next();
    express.json({ limit: '40mb' })(req, res, next);
});
app.use((err, req, res, next) => {
    if (err && err.type === 'entity.parse.failed') {
        console.warn(`neplatne JSON telo od ${req.ip} na ${req.method} ${req.path}`);
        return res.status(400).json({ error: 'Neplatná data požadavku (poškozené JSON tělo).' });
    }
    next(err);
});
app.use('/api/', rateLimit(CONFIG.RATE_LIMIT_MAX));

const adminTokeny = new Map();
function overAdminToken(t) {
    if (!t) return false;
    const z = adminTokeny.get(t);
    if (!z) return false;
    if (Date.now() - z > 30 * 60 * 1000) { adminTokeny.delete(t); return false; }
    adminTokeny.set(t, Date.now());
    return true;
}

const PRIJIMANE_KLICE = [CONFIG.API_KEY];
try {
    const legacyEnv = path.join(__dirname, '.env');
    if (fs.existsSync(legacyEnv) && path.resolve(legacyEnv) !== path.resolve(ENV_PATH)) {
        for (const line of fs.readFileSync(legacyEnv, 'utf-8').split(/\r?\n/)) {
            const m = line.match(/^\s*API_KEY\s*=\s*(.+)\s*$/);
            if (!m) continue;
            const k = m[1].trim().replace(/^["']|["']$/g, '');
            if (k && k.length >= 16 && k !== CONFIG.API_KEY) {
                PRIJIMANE_KLICE.push(k);
                console.log('prijimam i starsi API klic z API_Server/.env (zacina ' + k.slice(0, 6) + '…)');
            }
            break;
        }
    }
} catch (e) {}

function overApiKlic(poslany) {
    const a = Buffer.from(String(poslany || ''));
    for (const klic of PRIJIMANE_KLICE) {
        const b = Buffer.from(klic);
        if (a.length === b.length && crypto.timingSafeEqual(a, b)) return true;
    }
    return false;
}

app.use('/api/', (req, res, next) => {
    if (overApiKlic(req.headers['x-api-key']) || overAdminToken(req.headers['x-admin-token'])) return next();
    const poslany = String(req.headers['x-api-key'] || '');
    console.warn(`neplatna autorizace od ${req.ip} na ${req.path}`
        + (poslany ? ` (poslany klic zacina ${poslany.slice(0, 6)}…, ocekavam ${CONFIG.API_KEY.slice(0, 6)}…)` : ' (klic chybi)'));
    return res.status(401).json({ error: 'Neautorizovaný přístup.' });
});

app.use('/api/', (req, res, next) => {
    console.log(`[${new Date().toISOString()}] ${req.method} ${req.path} ← ${req.ip}`);
    next();
});

function sanitizeString(str, maxLen = 255) {
    if (str === null || str === undefined) return null;
    return String(str).trim().substring(0, maxLen);
}
function isValidEmail(email) {
    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}
function platnyCas(v) {
    return (typeof v === 'string' && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(v)) ? v : null;
}

async function ulozWacomSouborNaDisk(base64Data, navstevnikId, typ) {
    try {
        const matches = base64Data.match(/^data:([A-Za-z-+/]+);base64,(.+)$/);
        if (!matches || matches.length !== 3) throw new Error('Neplatný base64 formát');
        const buffer = Buffer.from(matches[2], 'base64');
        const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
        const hash = crypto.createHash('sha256').update(buffer).digest('hex').substring(0, 8);
        const filename = `podpis_${typ}_nav${navstevnikId || 'neznamy'}_${timestamp}_${hash}.png`;
        fs.writeFileSync(path.join(CONFIG.SIGNATURES_DIR, filename), buffer);
        console.log(`Podpis (PNG) uložen: ${filename}`);
        return filename;
    } catch (e) {
        console.error('Chyba ukládání PNG podpisu:', e.message);
        return null;
    }
}

function ulozFss(fssText, navstevnikId, typ) {
    if (!fssText || typeof fssText !== 'string' || fssText.length < 32) return { encB64: null, filename: null };
    if (fssText.length > 4 * 1024 * 1024) { console.warn('FSS příliš velký, ignoruji.'); return { encB64: null, filename: null }; }
    try {
        const encB64 = encryptFss(fssText);
        const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
        const hash = crypto.createHash('sha256').update(fssText).digest('hex').substring(0, 8);
        const filename = `fss_${typ}_nav${navstevnikId || 'neznamy'}_${timestamp}_${hash}.fss.enc`;
        fs.writeFileSync(path.join(CONFIG.SIGNATURES_DIR, filename), encB64, 'utf-8');
        console.log(`FSS (šifrovaný) uložen: ${filename}`);
        return { encB64, filename };
    } catch (e) {
        console.error('Chyba ukládání FSS:', e.message);
        return { encB64: null, filename: null };
    }
}

app.get('/api/hledej/:jmeno', rateLimit(30), async (req, res) => {
    try {
        const jmeno = sanitizeString(req.params.jmeno, 100);
        if (!jmeno || jmeno.length < 2) return res.json([]);
        const rows = await dbQuery(
            `SELECT n.id, n.jmeno, n.email, n.spolecnost, n.telefon,
                    (SELECT d2.stav FROM dochazka d2 WHERE d2.navstevnik_id = n.id ORDER BY d2.cas_prichodu DESC LIMIT 1) AS posledni_stavy
             FROM navstevnici n WHERE n.jmeno LIKE ? LIMIT 10`,
            [`%${jmeno}%`]
        );
        res.json(rows);
    } catch (e) { console.error(e); res.status(500).json({ error: 'Chyba databáze' }); }
});

app.post('/api/zkontroluj-duplicitu', rateLimit(30), async (req, res) => {
    try {
        const email = sanitizeString(req.body.email) || '';
        const cistyTelefon = req.body.telefon ? String(req.body.telefon).replace(/\s+/g, '') : '';
        if (!email && !cistyTelefon) return res.json({ duplicitni: false });

        const rows = await dbQuery(
            `SELECT id, email, REPLACE(IFNULL(telefon,''), ' ', '') AS tel FROM navstevnici
             WHERE (? <> '' AND LOWER(email) = LOWER(?)) OR (? <> '' AND REPLACE(IFNULL(telefon,''), ' ', '') = ?)
             LIMIT 1`,
            [email, email, cistyTelefon, cistyTelefon]
        );
        if (!rows.length) return res.json({ duplicitni: false });
        const shodaEmail = email && rows[0].email.toLowerCase() === email.toLowerCase();
        res.json({ duplicitni: true, pole: shodaEmail ? 'email' : 'telefon' });
    } catch (e) { console.error(e); res.status(500).json({ error: 'Chyba databáze' }); }
});

app.post('/api/smaz-osobu', rateLimit(20), async (req, res) => {
    try {
        const id = Number(req.body.id);
        if (!id || isNaN(id)) return res.status(400).json({ error: 'Neplatné ID osoby.' });

        const navst = await dbQuery('SELECT id, jmeno FROM navstevnici WHERE id = ?', [id]);
        if (!navst.length) return res.status(404).json({ error: 'Osoba nenalezena.' });

        await dbQuery('DELETE FROM dochazka WHERE navstevnik_id = ?', [id]);
        await dbQuery('DELETE FROM navstevnici WHERE id = ?', [id]);
        const souboru = gdpr.smazSouboryOsoby(CONFIG.SIGNATURES_DIR, id);

        console.log(`osoba #${id} smazana vcetne dochazky a ${souboru} souboru podpisu`);
        res.json({ success: true, souboru });
    } catch (e) { console.error(e); res.status(500).json({ error: 'Chyba databáze' }); }
});

const hostiteleModul = require('./hostitele');
const gdpr = require('./gdpr');

function hostiteleZapnuti() { return DB_TYP !== 'mssql' && rozsireneSchema; }
function duvodVypnutiHostitelu() {
    if (DB_TYP === 'mssql') return 'Hostitelé nejsou u připojení na Microsoft SQL Server k dispozici – schéma této databáze se nemění.';
    if (!databazePripravena) return 'Databáze zatím není dostupná.';
    return 'Databáze nemá potřebné sloupce pro hostitele. Uživatel databáze potřebuje oprávnění CREATE a ALTER.';
}
function rezimKiosku(klic) {
    const v = String(ENV[klic] || '').trim().toLowerCase();
    return hostiteleModul.REZIMY.includes(v) ? v : 'vypnuto';
}
function nazevFirmy() {
    try {
        const t = JSON.parse(fs.readFileSync(path.join(path.dirname(ENV_PATH), 'theme.json'), 'utf-8'));
        return typeof t.companyName === 'string' && t.companyName.trim() ? t.companyName.trim().slice(0, 120) : '';
    } catch (e) { return ''; }
}
function nastaveniKiosku() {
    const zap = hostiteleZapnuti();
    return {
        hostitel: zap ? rezimKiosku('KIOSEK_HOSTITEL') : 'vypnuto',
        ucel: zap ? rezimKiosku('KIOSEK_UCEL') : 'vypnuto',
        stitek: ENV.KIOSEK_STITEK === '1',
        gdprText: gdpr.textSouhlasu(ENV_PATH, ENV, nazevFirmy()),
        uchovavatDni: gdpr.uchovavatDni(ENV)
    };
}
function vstupHostitele(b) {
    const id = Number(b && b.hostitelId);
    return Number.isInteger(id) && id > 0 && id < 2147483647 ? id : null;
}
function vstupUcelu(b) {
    if (!b || b.ucel === undefined || b.ucel === null) return null;
    const u = String(b.ucel).replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120);
    return u || null;
}
const cekajiciNavstevy = new Map();
function zapamatujNavstevu(navstevnikId, hostitelId, ucel) {
    const ted = Date.now();
    for (const [k, v] of cekajiciNavstevy) if (ted - v.cas > 2 * 3600 * 1000) cekajiciNavstevy.delete(k);
    if (cekajiciNavstevy.size > 5000) cekajiciNavstevy.clear();
    if (hostitelId || ucel) cekajiciNavstevy.set(Number(navstevnikId), { hostitelId, ucel, cas: ted });
}
async function platnyHostitel(id) {
    if (!id || !hostiteleZapnuti()) return null;
    try { const h = await hostiteleModul.najdiHostitele(dbQuery, id); return h && h.aktivni ? h : null; }
    catch (e) { return null; }
}
const emaily = require('./email/sprava').vytvor({
    ENV, ENV_PATH, dbQuery, sqlHostitel, hostiteleZapnuti, mistniCasText, casNaText, gdpr, nazevFirmy
});
const poPrichoduNavstevnika = info => emaily.poPrichodu(info);

hostiteleModul.zaregistruj(app, {
    dbQuery, jeAdmin, rateLimit, express, ENV, casNaText, rezimKiosku, nastaveniKiosku,
    zapnuto: hostiteleZapnuti, duvodVypnuti: duvodVypnutiHostitelu
});

app.post('/api/uloz-navstevnika', rateLimit(CONFIG.RATE_LIMIT_MAX_STRICT), async (req, res) => {
    try {
        const { jmeno, email, telefon, spolecnost, podpis, fss } = req.body;

        if (!jmeno || !email) return res.status(400).json({ error: 'Jméno a email jsou povinné.' });
        if (!isValidEmail(email)) return res.status(400).json({ error: 'Neplatná e-mailová adresa.' });
        if (!podpis || !podpis.startsWith('data:image/')) return res.status(400).json({ error: 'Chybí podpis.' });

        const cistyTelefon = telefon ? String(telefon).replace(/\s+/g, '') : '';
        const konflikt = await dbQuery(
            `SELECT id, email, REPLACE(IFNULL(telefon,''), ' ', '') AS tel FROM navstevnici
             WHERE LOWER(email) = LOWER(?) OR (? <> '' AND REPLACE(IFNULL(telefon,''), ' ', '') = ?)
             LIMIT 1`,
            [String(email).trim(), cistyTelefon, cistyTelefon]
        );
        if (konflikt.length) {
            const shodaEmail = konflikt[0].email.toLowerCase() === String(email).trim().toLowerCase();
            return res.status(409).json({
                error: shodaEmail
                    ? 'Tento e-mail už je v systému registrovaný. Použijte prosím volbu „Už jsem u vás byl(a)".'
                    : 'Toto telefonní číslo už je v systému registrované. Použijte prosím volbu „Už jsem u vás byl(a)".'
            });
        }

        const result = await dbQuery(
            'INSERT INTO navstevnici (jmeno, email, telefon, spolecnost, podpis_base64, vytvoreno) VALUES (?, ?, ?, ?, ?, COALESCE(?, NOW()))',
            [sanitizeString(jmeno), sanitizeString(email), sanitizeString(telefon, 20), sanitizeString(spolecnost), podpis, platnyCas(req.body.cas)]
        );

        await ulozWacomSouborNaDisk(podpis, result.insertId, 'registrace');

        if (fss) {
            const { encB64 } = ulozFss(fss, result.insertId, 'registrace');
            if (encB64) {
                await dbQuery('UPDATE navstevnici SET fss_encrypted = ? WHERE id = ?', [encB64, result.insertId]);
            }
        }

        zapamatujNavstevu(result.insertId, vstupHostitele(req.body), vstupUcelu(req.body));
        res.json({ success: true, id: result.insertId, fssUlozen: !!fss });
    } catch (e) { console.error(e); res.status(500).json({ error: 'Chyba databáze' }); }
});

app.post('/api/zaznamenej-prichod', rateLimit(CONFIG.RATE_LIMIT_MAX_STRICT), async (req, res) => {
    try {
        const { navstevnikId, podpisVstup, fss } = req.body;

        if (!navstevnikId || isNaN(Number(navstevnikId))) return res.status(400).json({ error: 'Neplatné ID návštěvníka.' });
        if (!podpisVstup || !podpisVstup.startsWith('data:image/')) return res.status(400).json({ error: 'Chybí podpis.' });

        const navst = await dbQuery('SELECT id, jmeno, email, telefon, spolecnost FROM navstevnici WHERE id = ?', [Number(navstevnikId)]);
        if (!navst.length) return res.status(404).json({ error: 'Návštěvník nenalezen.' });

        const cekajici = cekajiciNavstevy.get(Number(navstevnikId));
        cekajiciNavstevy.delete(Number(navstevnikId));
        const hostitel = await platnyHostitel(vstupHostitele(req.body) || (cekajici && cekajici.hostitelId));
        const ucel = hostiteleZapnuti() ? (vstupUcelu(req.body) || (cekajici && cekajici.ucel) || null) : null;
        const cas = platnyCas(req.body.cas);
        const ins = hostiteleZapnuti()
            ? await dbQuery(
                "INSERT INTO dochazka (navstevnik_id, stav, cas_prichodu, podpis_vstup_base64, hostitel_id, ucel) VALUES (?, 'Uvnitr', COALESCE(?, NOW()), ?, ?, ?)",
                [Number(navstevnikId), cas, podpisVstup, hostitel ? hostitel.id : null, ucel])
            : await dbQuery(
                "INSERT INTO dochazka (navstevnik_id, stav, cas_prichodu, podpis_vstup_base64) VALUES (?, 'Uvnitr', COALESCE(?, NOW()), ?)",
                [Number(navstevnikId), cas, podpisVstup]);

        await ulozWacomSouborNaDisk(podpisVstup, navstevnikId, 'vstup');

        if (fss) {
            const { encB64 } = ulozFss(fss, navstevnikId, 'vstup');
            if (encB64) {
                await dbQuery('UPDATE dochazka SET fss_encrypted = ? WHERE id = ?', [encB64, ins.insertId]);
            }
        }

        res.json({ success: true, dochazkaId: ins.insertId, fssUlozen: !!fss });
        Promise.resolve(poPrichoduNavstevnika({ navstevnik: navst[0], hostitel, ucel, cas: cas || mistniCasText(new Date()), dochazkaId: ins.insertId, zpetne: !!cas }))
            .catch(e => console.warn('oznameni o prichodu selhalo: ' + e.message));
    } catch (e) { console.error(e); res.status(500).json({ error: 'Chyba databáze' }); }
});

app.get('/api/nacti-aktivni', async (req, res) => {
    try {
        const rows = await dbQuery(
            `SELECT d.id AS dochazka_id, n.jmeno, n.spolecnost, n.telefon,
                    DATE_FORMAT(d.cas_prichodu, '%d.%m.%Y %H:%i') AS cas
             FROM dochazka d
             JOIN navstevnici n ON d.navstevnik_id = n.id
             WHERE d.stav = 'Uvnitr'
             ORDER BY d.cas_prichodu DESC`
        );
        res.json(rows);
    } catch (e) { console.error(e); res.status(500).json({ error: 'Chyba databáze' }); }
});

app.post('/api/zaznamenej-odchod', async (req, res) => {
    try {
        const dochazkaId = Number(req.body.dochazkaId);
        if (!dochazkaId || isNaN(dochazkaId)) return res.status(400).json({ error: 'Neplatné ID.' });
        await dbQuery(
            "UPDATE dochazka SET stav = 'Odesel', cas_odchodu = COALESCE(?, NOW()) WHERE id = ? AND stav = 'Uvnitr'",
            [platnyCas(req.body.cas), dochazkaId]
        );
        res.json({ success: true });
    } catch (e) { console.error(e); res.status(500).json({ error: 'Chyba databáze' }); }
});

app.get('/api/nacti-vsechny-cleny', async (req, res) => {
    try {
        const rows = await dbQuery(
            `SELECT n.id, n.jmeno, n.email, n.spolecnost, n.telefon, n.podpis_base64,
                    CASE WHEN n.fss_encrypted IS NOT NULL THEN 1 ELSE 0 END AS ma_fss,
                    (SELECT d.podpis_vstup_base64 FROM dochazka d WHERE d.navstevnik_id = n.id ORDER BY d.cas_prichodu DESC LIMIT 1) AS posledni_podpis
             FROM navstevnici n ORDER BY n.id DESC`
        );
        res.json(rows);
    } catch (e) { console.error(e); res.status(500).json({ error: 'Chyba databáze' }); }
});

app.get('/api/nacti-dochazku', async (req, res) => {
    try {
        const rows = await dbQuery(
            `SELECT d.id, n.jmeno, n.email, n.spolecnost, d.stav, d.cas_prichodu, d.cas_odchodu,
                    d.podpis_vstup_base64, CASE WHEN d.fss_encrypted IS NOT NULL THEN 1 ELSE 0 END AS ma_fss
             FROM dochazka d
             JOIN navstevnici n ON d.navstevnik_id = n.id
             ORDER BY d.cas_prichodu DESC
             LIMIT 500`
        );
        res.json(rows);
    } catch (e) { console.error(e); res.status(500).json({ error: 'Chyba databáze' }); }
});

app.get('/api/nacti-pravidla', async (req, res) => {
    try {
        const rows = await dbQuery('SELECT id, obsah, poradi FROM pravidla ORDER BY poradi ASC');
        res.json(rows);
    } catch (e) { console.error(e); res.status(500).json({ error: 'Chyba databáze' }); }
});

app.post('/api/uloz-pravidlo', rateLimit(20), async (req, res) => {
    try {
        const { obsah, poradi } = req.body;
        if (!obsah) return res.status(400).json({ error: 'Obsah chybí.' });
        await dbQuery('INSERT INTO pravidla (obsah, poradi) VALUES (?, ?)', [obsah, Number(poradi) || 1]);
        res.json({ success: true });
    } catch (e) { console.error(e); res.status(500).json({ error: 'Chyba databáze' }); }
});

app.post('/api/uprav-pravidlo', rateLimit(30), async (req, res) => {
    try {
        const id = Number(req.body.id);
        if (!id) return res.status(400).json({ error: 'Chybí ID stránky.' });
        const { obsah, poradi } = req.body;
        if (obsah !== undefined && obsah !== null) {
            await dbQuery('UPDATE pravidla SET obsah = ? WHERE id = ?', [String(obsah), id]);
        }
        if (poradi !== undefined && poradi !== null && !isNaN(Number(poradi))) {
            await dbQuery('UPDATE pravidla SET poradi = ? WHERE id = ?', [Number(poradi), id]);
        }
        res.json({ success: true });
    } catch (e) { console.error(e); res.status(500).json({ error: 'Chyba databáze' }); }
});

app.post('/api/smaz-pravidla', async (req, res) => {
    try { await dbQuery('DELETE FROM pravidla'); res.json({ success: true }); }
    catch (e) { console.error(e); res.status(500).json({ error: 'Chyba databáze' }); }
});

app.post('/api/smaz-stranku', async (req, res) => {
    try {
        const id = Number(req.body.id);
        if (!id) return res.status(400).json({ error: 'Chybí ID.' });
        await dbQuery('DELETE FROM pravidla WHERE id = ?', [id]);
        res.json({ success: true });
    } catch (e) { console.error(e); res.status(500).json({ error: 'Chyba databáze' }); }
});

app.post('/api/uloz-wacom-podpis', rateLimit(20), async (req, res) => {
    try {
        const { imageBase64, navstevnikId, typ } = req.body;
        if (!imageBase64 || !imageBase64.startsWith('data:image/')) {
            return res.status(400).json({ error: 'Neplatná data podpisu.' });
        }
        const filename = await ulozWacomSouborNaDisk(imageBase64, navstevnikId, typ || 'wacom');
        if (filename) res.json({ success: true, filename });
        else res.status(500).json({ error: 'Nepodařilo se uložit soubor.' });
    } catch (e) { console.error(e); res.status(500).json({ error: 'Chyba serveru' }); }
});

let stavKiosku = { cas: 0, tablet: null };
app.get('/api/health', async (req, res) => {
    const out = { server: true, db: false, fssSifrovani: /^[0-9a-fA-F]{64}$/.test(CONFIG.FSS_KEY), cas: new Date().toISOString() };
    try {
        await dbQuery('SELECT 1');
        out.db = true;
        const [{ c: cleni }] = await dbQuery('SELECT COUNT(*) c FROM navstevnici');
        const [{ c: uvnitr }] = await dbQuery("SELECT COUNT(*) c FROM dochazka WHERE stav = 'Uvnitr'");
        const [{ c: fssPocet }] = await dbQuery('SELECT (SELECT COUNT(*) FROM navstevnici WHERE fss_encrypted IS NOT NULL) + (SELECT COUNT(*) FROM dochazka WHERE fss_encrypted IS NOT NULL) c');
        out.statistiky = { cleni, uvnitr, fssPocet };
    } catch (e) { out.dbChyba = e.message; }
    out.kiosek = stavKiosku;
    res.json(out);
});


app.post('/api/uloz-pravidla-davka', rateLimit(10), async (req, res) => {
    try {
        const strany = req.body.strany;
        if (!Array.isArray(strany) || !strany.length) return res.status(400).json({ error: 'Prázdná dávka.' });
        if (strany.length > 60) return res.status(400).json({ error: 'Dokument je moc dlouhý (max 60 stran).' });
        const stavajici = await dbQuery('SELECT COUNT(*) c FROM pravidla');
        let poradi = Number(stavajici[0].c) + 1;
        for (const obsah of strany) {
            if (typeof obsah !== 'string' || !obsah.trim()) continue;
            await dbQuery('INSERT INTO pravidla (obsah, poradi) VALUES (?, ?)', [obsah, poradi++]);
        }
        res.json({ success: true, ulozeno: strany.length });
    } catch (e) { console.error(e); res.status(500).json({ error: 'Chyba databáze' }); }
});

app.post('/api/stav-kiosku', rateLimit(30), (req, res) => {
    if (req.body && req.body.vypnuto) {
        if (stavKiosku.cas) {
            console.log('kiosek ohlasil radne vypnuti');
            posliOznameni('GuestBook: kiosek byl vypnut (řádné ukončení aplikace).');
        }
        stavKiosku = { cas: 0, tablet: null, vypnuto: Date.now() };
        stavHlidace.kiosek = true;
        return res.json({ success: true });
    }
    if (!stavKiosku || !stavKiosku.cas) console.log('kiosek se zacal hlasit (tablet: ' + (req.body.tablet ? 'ano' : 'ne') + ')');
    stavKiosku = { cas: Date.now(), tablet: !!req.body.tablet };
    res.json({ success: true });
});

let povelProKiosek = null;
app.get('/api/kiosek-povel', rateLimit(60), (req, res) => {
    if (!povelProKiosek || Date.now() - povelProKiosek.cas > 60000) {
        povelProKiosek = null;
        return res.json({ povel: null });
    }
    const p = povelProKiosek;
    povelProKiosek = null;
    res.json({ povel: p });
});

function ulozVzhledNaServeru(b) {
    const hex = v => /^#[0-9a-fA-F]{6}$/.test(String(v || ''));
    const slozka = path.dirname(ENV_PATH);
    let t = {};
    try { t = JSON.parse(fs.readFileSync(path.join(slozka, 'theme.json'), 'utf-8')); } catch (e) {}
    const prichozi = Number(b.verze) || 0;
    if (prichozi && Number(t.verze) && prichozi < Number(t.verze)) return t;
    for (const k of ['primarni', 'akcent', 'pozadi', 'text']) if (hex(b[k])) t[k] = b[k];
    if (b.companyName !== undefined) t.companyName = sanitizeString(b.companyName, 120) || '';
    if (typeof b.font === 'string' && b.font.length < 40) t.font = b.font;
    if (typeof b.tabletText1 === 'string') t.tabletText1 = b.tabletText1.slice(0, 80);
    if (typeof b.tabletText2 === 'string') t.tabletText2 = b.tabletText2.slice(0, 80);
    if (typeof b.slogan === 'string') t.slogan = b.slogan.slice(0, 80);
    if (Number.isFinite(Number(b.zaobleni)) && b.zaobleni !== null && b.zaobleni !== '') t.zaobleni = Math.max(0, Math.min(28, Math.round(Number(b.zaobleni))));
    if (typeof b.automatickeBarvy === 'boolean') t.automatickeBarvy = b.automatickeBarvy;
    if (typeof b.zdrojBarev === 'string' && /^[a-z]{2,20}$/.test(b.zdrojBarev)) t.zdrojBarev = b.zdrojBarev;
    const ulozObrazek = (dataUrl, zaklad, klicSoubor, klicData) => {
        if (typeof dataUrl !== 'string' || dataUrl.length >= 4 * 1024 * 1024) return;
        const m = dataUrl.match(/^data:image\/(png|jpeg|svg\+xml|webp|x-icon|vnd\.microsoft\.icon);base64,([A-Za-z0-9+/=]+)$/);
        if (!m) return;
        t[klicData] = dataUrl;
        const pripona = m[1] === 'svg+xml' ? '.svg' : m[1] === 'jpeg' ? '.jpg' : (m[1] === 'x-icon' || m[1] === 'vnd.microsoft.icon') ? '.ico' : '.' + m[1];
        const cil = path.join(slozka, zaklad + pripona);
        try {
            fs.writeFileSync(cil, Buffer.from(m[2], 'base64'));
            t[klicSoubor] = cil;
        } catch (e) {
            console.warn(zaklad + ' se nepodarilo zapsat do ' + slozka + ': ' + e.message + ' (pouziva se kopie z theme.json)');
        }
    };
    ulozObrazek(b.logoData, 'kiosek-logo', 'logo', 'logoData');
    ulozObrazek(b.tabletObrazekData, 'kiosek-tablet', 'tabletObrazek', 'tabletObrazekData');
    t.verze = prichozi || Date.now();
    try {
        fs.writeFileSync(path.join(slozka, 'theme.json'), JSON.stringify(t, null, 2), 'utf-8');
    } catch (e) {
        console.warn('theme.json se nepodarilo zapsat do ' + slozka + ': ' + e.message);
    }
    pripravAdminPanel();
    return t;
}

function ctiVzhledZeServeru() {
    const slozka = path.dirname(ENV_PATH);
    let t = {};
    try { t = JSON.parse(fs.readFileSync(path.join(slozka, 'theme.json'), 'utf-8')); } catch (e) {}
    const zSouboru = (cesta) => {
        try {
            if (cesta && fs.existsSync(cesta)) {
                const pripona = path.extname(cesta).toLowerCase();
                const mime = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.svg': 'image/svg+xml', '.webp': 'image/webp', '.ico': 'image/x-icon' }[pripona];
                if (mime) return 'data:' + mime + ';base64,' + fs.readFileSync(cesta).toString('base64');
            }
        } catch (e) {}
        return null;
    };
    return {
        verze: Number(t.verze) || 0,
        primarni: t.primarni || '', akcent: t.akcent || '', pozadi: t.pozadi || '', text: t.text || '',
        companyName: t.companyName || '', font: t.font || null,
        tabletText1: t.tabletText1, tabletText2: t.tabletText2,
        slogan: typeof t.slogan === 'string' ? t.slogan : '',
        zaobleni: Number.isFinite(Number(t.zaobleni)) ? Number(t.zaobleni) : null,
        automatickeBarvy: t.automatickeBarvy !== false,
        zdrojBarev: t.zdrojBarev || null,
        logoData: t.logoData || zSouboru(t.logo),
        tabletObrazekData: t.tabletObrazekData || zSouboru(t.tabletObrazek)
    };
}

app.post('/api/kiosek-vzhled', rateLimit(10), (req, res) => {
    try {
        const t = ulozVzhledNaServeru(req.body || {});
        console.log('vzhled prevzat' + (t.companyName ? ' (' + t.companyName + ')' : ''));
        res.json({ success: true, verze: Number(t.verze) || 0 });
    } catch (e) { res.status(500).json({ error: 'Vzhled se nepodařilo převzít: ' + e.message }); }
});

app.get('/api/vzhled', rateLimit(60), (req, res) => {
    res.json(ctiVzhledZeServeru());
});

app.get('/api/sprava-adresa', rateLimit(30), (req, res) => {
    res.json({ cesta: aktualniAdminPath, port: CONFIG.ADMIN_PORT });
});

app.get('/api/heslo-existuje', rateLimit(30), (req, res) => {
    res.json({ existuje: !!CONFIG.ADMIN_HESLO });
});
app.post('/api/over-heslo', rateLimit(10), (req, res) => {
    const a = Buffer.from(String((req.body || {}).heslo || ''));
    const b = Buffer.from(CONFIG.ADMIN_HESLO || '');
    res.json({ ok: a.length === b.length && crypto.timingSafeEqual(a, b) });
});

function jeIpPovolena(surovaIp) {
    const ip = String(surovaIp || '').replace(/^::ffff:/, '');
    if (ip === '127.0.0.1' || ip === '::1') return true;
    const seznam = String(ENV.ADMIN_POVOLENE_IP || '').split(',').map(s => s.trim()).filter(Boolean);
    if (!seznam.length) return true;
    return seznam.some(vzor => {
        if (vzor === ip) return true;
        if (vzor.includes('*')) {
            const re = new RegExp('^' + vzor.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '\\d{1,3}') + '$');
            return re.test(ip);
        }
        return false;
    });
}
function jeSpravaPovolena(req) {
    return jeIpPovolena(req.ip);
}

async function posliTeams(text) {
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
                    { type: 'TextBlock', text: String(text), wrap: true }
                ]
            }
        }]
    });
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 8000);
    return await fetch(CONFIG.OZNAMENI.teamsUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: telo,
        signal: ctrl.signal
    }).finally(() => clearTimeout(t));
}

async function posliPodepsanyWebhook(text) {
    const telo = JSON.stringify({ zdroj: 'guestbook', text: String(text), cas: new Date().toISOString() });
    const headers = { 'Content-Type': 'application/json' };
    if (CONFIG.OZNAMENI.webhookTajemstvi) {
        const timestamp = String(Math.floor(Date.now() / 1000));
        const podpis = crypto.createHmac('sha256', CONFIG.OZNAMENI.webhookTajemstvi)
            .update(timestamp + '.' + telo).digest('hex');
        headers['X-Guestbook-Timestamp'] = timestamp;
        headers['X-Guestbook-Signature'] = 'sha256=' + podpis;
    }
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 8000);
    return await fetch(CONFIG.OZNAMENI.webhookUrl, { method: 'POST', headers, body: telo, signal: ctrl.signal })
        .finally(() => clearTimeout(t));
}

async function posliOznameni(text, druh = 'system') {
    console.log('[hlaseni] ' + String(text).split('\n').join('\n[hlaseni] '));
    const kanal = CONFIG.OZNAMENI.kanal;
    try {
        if (kanal === 'teams' && CONFIG.OZNAMENI.teamsUrl) await posliTeams(text);
        else if (kanal === 'webhook' && CONFIG.OZNAMENI.webhookUrl) await posliPodepsanyWebhook(text);
        else if (kanal === 'email' && druh === 'system') emaily.hlaseni(text);
    } catch (e) { console.warn('oznameni (' + kanal + ') selhalo:', e.message); }
}
const stavHlidace = { db: true, kiosek: true, tablet: true };
async function hlidac() {
    let dbOk = true;
    try { await dbQuery('SELECT 1'); if (!databazePripravena) await pripravDatabazi(); } catch (e) { dbOk = false; }
    if (dbOk !== stavHlidace.db) {
        stavHlidace.db = dbOk;
        posliOznameni(dbOk ? 'GuestBook: databáze je opět dostupná.' : 'GuestBook: databáze je nedostupná – nové registrace a podpisy se neukládají.');
    }
    const kiosekOk = stavKiosku.cas === 0 || (Date.now() - stavKiosku.cas) < 90 * 1000;
    if (kiosekOk !== stavHlidace.kiosek) {
        stavHlidace.kiosek = kiosekOk;
        posliOznameni(kiosekOk ? 'GuestBook: kiosek se opět hlásí.' : 'GuestBook: kiosek se přestal hlásit (aplikace neběží nebo je bez připojení k síti).');
    }
    if (stavKiosku.cas > 0 && stavKiosku.tablet !== null) {
        const tabletOk = stavKiosku.tablet;
        if (tabletOk !== stavHlidace.tablet) {
            stavHlidace.tablet = tabletOk;
            posliOznameni(tabletOk ? 'GuestBook: podpisový tablet je připojen.' : 'GuestBook: podpisový tablet je odpojený.');
        }
    }
}
setInterval(hlidac, 30000);
setInterval(() => { emaily.kontrolaPrehledu().catch(() => {}); }, 30000);

const ADMIN_SRC = path.join(__dirname, 'admin_panel.html');

function nactiBranding() {
    const out = { company: null, logo: null, primarni: null, akcent: null, pozadi: null };
    try {
        const themePath = path.join(path.dirname(ENV_PATH), 'theme.json');
        if (!fs.existsSync(themePath)) return out;
        const t = JSON.parse(fs.readFileSync(themePath, 'utf-8'));
        const hex = v => /^#[0-9a-f]{6}$/i.test(v || '') ? v : null;
        out.primarni = hex(t.primarni);
        out.akcent = hex(t.akcent);
        out.pozadi = hex(t.pozadi);
        out.company = (typeof t.companyName === 'string' && t.companyName.trim()) ? t.companyName.trim().slice(0, 120) : null;
        let logoData = (typeof t.logoData === 'string' && t.logoData.startsWith('data:image/') && t.logoData.length < 4 * 1024 * 1024) ? t.logoData : null;
        if (!logoData && t.logo && fs.existsSync(t.logo) && fs.statSync(t.logo).size < 3 * 1024 * 1024) {
            const pripona = path.extname(t.logo).toLowerCase();
            const mime = pripona === '.svg' ? 'image/svg+xml' : (pripona === '.jpg' || pripona === '.jpeg') ? 'image/jpeg' : pripona === '.webp' ? 'image/webp' : pripona === '.ico' ? 'image/x-icon' : 'image/png';
            logoData = 'data:' + mime + ';base64,' + fs.readFileSync(t.logo).toString('base64');
        }
        out.logo = logoData;
    } catch (e) {}
    return out;
}

function brandingVlozka(b) {
    const css = [];
    if (b.primarni) css.push('--blue:' + b.primarni, '--blue-2:color-mix(in srgb,' + b.primarni + ' 86%,#ffffff)');
    if (b.akcent) css.push('--red:' + b.akcent);
    if (b.pozadi) css.push('--paper:' + b.pozadi);
    let vlozka = css.length ? '<style>:root{' + css.join(';') + '}</style>' : '';
    vlozka += '<script>window.GB_BRAND=' + JSON.stringify({ company: b.company, logo: b.logo }).replace(/</g, '\\u003c') + '</script>';
    return vlozka;
}

function vlozBrandingDoPanelu(html) {
    try { return html.replace('</head>', brandingVlozka(nactiBranding()) + '</head>'); }
    catch (e) { return html; }
}
let adminHtml = null;

const ADMIN_ZAKLAD = (CONFIG.ADMIN_PATH || '/sprava').replace(/(_[a-z0-9]+|\d+)$/i, '') || '/sprava';
const ROTACE_CONF = path.join(__dirname, 'admin_rotace.json');
const ROTACE_MIN_MS = 15 * 1000;  
let aktualniAdminPath = ADMIN_ZAKLAD;
let rotaceZapnuta = true;
let rotaceIntervalMs = 60 * 1000; 
let rotaceTimer = null;
let dalsiZmenaCas = 0;           

function nactiRotaciZDisku() {
    try {
        if (fs.existsSync(ROTACE_CONF)) {
            const c = JSON.parse(fs.readFileSync(ROTACE_CONF, 'utf-8'));
            if (typeof c.zapnuta === 'boolean') rotaceZapnuta = c.zapnuta;
            if (Number.isFinite(c.intervalMs) && c.intervalMs >= ROTACE_MIN_MS) rotaceIntervalMs = c.intervalMs;
        }
    } catch (e) { console.warn('nacteni admin_rotace.json selhalo:', e.message); }
}
function ulozRotaciNaDisk() {
    try { fs.writeFileSync(ROTACE_CONF, JSON.stringify({ zapnuta: rotaceZapnuta, intervalMs: rotaceIntervalMs }), 'utf-8'); }
    catch (e) { console.warn('ulozeni admin_rotace.json selhalo:', e.message); }
}

function novaAdminCesta() {
    const znaky = 'abcdefghijklmnopqrstuvwxyz23456789';
    let suffix = '';
    for (let i = 0; i < 8; i++) suffix += znaky[crypto.randomInt(znaky.length)];
    return ADMIN_ZAKLAD + '_' + suffix;
}
function serverIP() {
    if (CONFIG.HOST && CONFIG.HOST !== '0.0.0.0' && CONFIG.HOST !== '127.0.0.1') return CONFIG.HOST;
    try {
        const nety = require('os').networkInterfaces();
        for (const jmeno of Object.keys(nety)) {
            for (const ni of nety[jmeno]) {
                if (ni.family === 'IPv4' && !ni.internal && jePrivatniIP(ni.address)) return ni.address;
            }
        }
    } catch (e) {}
    return CONFIG.HOST === '127.0.0.1' ? '127.0.0.1' : '<ip-serveru>';
}
function oznamAdminCestu(duvod) {
    const url = `http://${serverIP()}:${CONFIG.ADMIN_PORT}${aktualniAdminPath}`;
    console.log(`sprava (${duvod}): ${url}`);
    if (hesloPraveVygenerovano) {
        console.log('heslo do spravy: ' + CONFIG.ADMIN_HESLO + ' (najdete ho i v Nastaveni -> Sprava a pristup)');
        posliOznameni(`GuestBook – přístup do správy\nAdresa: ${url}\nHeslo: ${CONFIG.ADMIN_HESLO}\n\nAdresa se čas od času mění – aktuální vždy najdete tady.`, 'sprava');
        hesloPraveVygenerovano = false;
    } else {
        posliOznameni(`GuestBook – nová adresa správy: ${url}\n(Heslo zůstává stejné jako dřív.)`, 'sprava');
    }
}
let predchoziAdminPath = null;
function rotujAdminCestu() {
    predchoziAdminPath = { cesta: aktualniAdminPath, platiDo: Date.now() + 2 * 60 * 1000 };
    aktualniAdminPath = novaAdminCesta();
    oznamAdminCestu('nova adresa');
}
function spustRotaci() {
    if (rotaceTimer) clearInterval(rotaceTimer);
    if (!rotaceZapnuta) { dalsiZmenaCas = 0; return; }
    dalsiZmenaCas = Date.now() + rotaceIntervalMs;
    rotaceTimer = setInterval(() => {
        if (!rotaceZapnuta) return;
        rotujAdminCestu();
        dalsiZmenaCas = Date.now() + rotaceIntervalMs;
    }, rotaceIntervalMs);
}

function pripravAdminPanel() {
    if (!fs.existsSync(ADMIN_SRC)) {
        adminHtml = null;
        console.warn('admin_panel.html nenalezen (' + ADMIN_SRC + '), webova sprava nepobezi');
        return;
    }
    try {
        adminHtml = vlozBrandingDoPanelu(fs.readFileSync(ADMIN_SRC, 'utf-8'));
        console.log('admin panel nacten z ' + ADMIN_SRC);
    } catch (e) {
        adminHtml = null;
        console.warn('admin_panel.html se nepodarilo nacist: ' + e.message);
    }
}

function jePod(req, suffix) {
    return req.path === aktualniAdminPath + suffix;
}

const FONTY_DIR = path.join(__dirname, 'fonts');
const FONTY_SOUBORY = new Set(['fonts.css', 'FunnelDisplay-latin.woff2', 'FunnelDisplay-latin-ext.woff2', 'FunnelSans-latin.woff2', 'FunnelSans-latin-ext.woff2']);
app.get(/^\/sprava\/fonts\/([A-Za-z0-9.-]+)$/, (req, res) => {
    if (!jeSpravaPovolena(req)) return res.status(404).send('Nenalezeno.');
    const soubor = req.params[0];
    if (!FONTY_SOUBORY.has(soubor) || !fs.existsSync(path.join(FONTY_DIR, soubor))) return res.status(404).send('Nenalezeno.');
    res.setHeader('Cache-Control', 'public, max-age=604800');
    res.type(soubor.endsWith('.css') ? 'text/css' : 'font/woff2');
    res.sendFile(path.join(FONTY_DIR, soubor));
});

function stranaPrihlaseni() {
    const b = nactiBranding();
    const nazev = b.company || 'GuestBook';
    const inicialy = b.company ? escHtml(b.company.split(/\s+/).filter(Boolean).slice(0, 2).map(w => w[0]).join('').toUpperCase()) : 'GB';
    const logo = b.logo
        ? `<span class="logo-dlazdice"><img src="${escHtml(b.logo)}" alt=""></span>`
        : `<span class="logo-dlazdice monogram">${inicialy}</span>`;
    return `<!doctype html><html lang="cs"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<title>Přihlášení · ${escHtml(nazev)} – Správa návštěv</title>
<link rel="stylesheet" href="/sprava/fonts/fonts.css">
<style>
:root{--blue:#00205B;--blue-2:#002a75;--red:#EE2737;--cyan:#67D2DF;--ink:#454142;--muted:#6b7482;--paper:#F4F6F9;--line:#E3E8EF;--ok:#1f9d55}
*{box-sizing:border-box}
html,body{height:100%}
body{margin:0;font-family:'Funnel Display','Segoe UI',sans-serif;background:var(--paper);color:var(--ink);display:flex;flex-direction:column;min-height:100vh;-webkit-font-smoothing:antialiased}
.obal{flex:1;display:flex;align-items:center;justify-content:center;padding:32px 20px}
.karta{display:grid;grid-template-columns:1.05fr 1fr;width:min(100%,940px);min-height:540px;background:#fff;border:1px solid var(--line);border-radius:14px;box-shadow:0 18px 50px rgba(0,32,91,.10);overflow:hidden}
.znacka{position:relative;background:var(--blue);color:#fff;padding:44px 44px 40px;display:flex;flex-direction:column;overflow:hidden}
.znacka::before{content:"";position:absolute;inset:0;background-image:linear-gradient(rgba(255,255,255,.05) 1px,transparent 1px),linear-gradient(90deg,rgba(255,255,255,.05) 1px,transparent 1px);background-size:44px 44px;mask-image:linear-gradient(160deg,#000 10%,transparent 75%);-webkit-mask-image:linear-gradient(160deg,#000 10%,transparent 75%)}
.znacka>*{position:relative}
.logo-dlazdice{display:inline-flex;align-items:center;justify-content:center;width:64px;height:64px;border-radius:14px;background:#fff;padding:9px;box-shadow:0 10px 30px rgba(0,0,0,.18)}
.logo-dlazdice img{max-width:100%;max-height:100%;object-fit:contain;display:block}
.logo-dlazdice.monogram{color:var(--blue);font-weight:800;font-size:22px;letter-spacing:.5px}
.znacka h2{margin:34px 0 10px;font-size:34px;line-height:1.1;font-weight:700;letter-spacing:-.2px}
.znacka p{margin:0;max-width:330px;font-family:'Funnel Sans','Segoe UI',sans-serif;font-size:15.5px;line-height:1.6;color:rgba(255,255,255,.78)}
.znacka ul{list-style:none;margin:auto 0 0;padding:28px 0 0;display:grid;gap:12px;font-size:14.5px;color:rgba(255,255,255,.86)}
.znacka li{display:flex;align-items:center;gap:12px}
.znacka li i{width:8px;height:8px;border-radius:2px;background:var(--cyan);flex-shrink:0}
.krizek{position:absolute;width:72px;height:72px;right:40px;top:40px}
.krizek::before,.krizek::after{content:"";position:absolute;background:var(--red)}
.krizek::before{left:calc(50% - 1.5px);top:0;width:3px;height:100%;background:linear-gradient(to bottom,var(--red) 0 40%,transparent 40% 60%,var(--red) 60% 100%)}
.krizek::after{top:calc(50% - 1.5px);left:0;height:3px;width:100%;background:linear-gradient(to right,var(--red) 0 40%,transparent 40% 60%,var(--red) 60% 100%)}
.formular{padding:56px 52px 44px;display:flex;flex-direction:column;justify-content:center}
.formular h1{margin:0 0 8px;color:var(--blue);font-size:28px;font-weight:700;letter-spacing:-.2px}
.formular .popis{margin:0 0 30px;color:var(--muted);font-family:'Funnel Sans','Segoe UI',sans-serif;font-size:15px;line-height:1.55}
label{display:block;font-size:13.5px;font-weight:600;color:var(--ink);margin-bottom:8px}
.pole{position:relative}
input{width:100%;height:52px;padding:0 52px 0 16px;border:1.5px solid var(--line);border-radius:10px;font-family:inherit;font-size:17px;color:var(--ink);background:#fff;transition:border-color .15s,box-shadow .15s}
input:hover{border-color:#cfd7e2}
input:focus{outline:none;border-color:var(--blue);box-shadow:0 0 0 4px color-mix(in srgb,var(--blue) 12%,transparent)}
input.chybne{border-color:var(--red);box-shadow:0 0 0 4px color-mix(in srgb,var(--red) 12%,transparent)}
.ukaz{position:absolute;right:6px;top:6px;width:40px;height:40px;border:none;background:none;border-radius:8px;color:var(--muted);cursor:pointer;display:flex;align-items:center;justify-content:center}
.ukaz:hover{background:var(--paper);color:var(--blue)}
.ukaz:focus-visible{outline:2px solid var(--blue);outline-offset:1px}
.capslock{display:none;margin-top:8px;font-size:13px;color:#8a5a00}
.capslock.ano{display:block}
.zprava{display:none;align-items:flex-start;gap:10px;margin-top:16px;padding:12px 14px;border-radius:10px;font-size:14px;line-height:1.45;font-family:'Funnel Sans','Segoe UI',sans-serif}
.zprava.ano{display:flex}
.zprava svg{flex-shrink:0;margin-top:1px}
.zprava.chyba{background:#fdecee;color:#a11624;border:1px solid #f7c9ce}
.zprava.info{background:color-mix(in srgb,var(--blue) 6%,#fff);color:var(--blue);border:1px solid color-mix(in srgb,var(--blue) 16%,#fff)}
button.hlavni{margin-top:22px;width:100%;height:52px;border:none;border-radius:10px;background:var(--blue);color:#fff;font-family:inherit;font-size:16px;font-weight:600;cursor:pointer;display:flex;align-items:center;justify-content:center;gap:10px;transition:background .15s,transform .1s}
button.hlavni:hover{background:var(--blue-2)}
button.hlavni:active{transform:translateY(1px)}
button.hlavni:focus-visible{outline:3px solid color-mix(in srgb,var(--blue) 35%,transparent);outline-offset:2px}
button.hlavni:disabled{opacity:.7;cursor:progress}
.tocka{width:18px;height:18px;border-radius:50%;border:2.5px solid rgba(255,255,255,.35);border-top-color:#fff;animation:toc .8s linear infinite;display:none}
button.nacita .tocka{display:block}
@keyframes toc{to{transform:rotate(360deg)}}
.napoveda{margin-top:26px;padding-top:20px;border-top:1px solid var(--line);font-size:13.5px;color:var(--muted);line-height:1.55;font-family:'Funnel Sans','Segoe UI',sans-serif}
.napoveda b{color:var(--ink);font-weight:600}
footer{text-align:center;padding:0 20px 22px;font-size:12.5px;color:#8a929e}
footer b{color:var(--blue);font-weight:600}
@media (max-width:820px){
.karta{grid-template-columns:1fr;min-height:0}
.znacka{padding:28px 28px 26px}
.znacka h2{margin:20px 0 6px;font-size:26px}
.znacka ul{display:none}
.krizek{width:44px;height:44px;right:26px;top:26px}
.formular{padding:34px 28px 30px}
}
</style>${brandingVlozka(b)}</head><body>
<div class="obal"><div class="karta">
<div class="znacka">
${logo}
<h2>${escHtml(nazev)}</h2>
<p>Správa návštěv – přehled o tom, kdo je v budově, docházka, osoby a bezpečnostní pokyny na jednom místě.</p>
<ul><li><i></i>Živý přehled osob v budově</li><li><i></i>Docházka s exportem a tiskem</li><li><i></i>Elektronické podpisy a šifrovaný záznam FSS</li></ul>
<span class="krizek" aria-hidden="true"></span>
</div>
<form class="formular" id="formular" novalidate>
<h1>Přihlášení do správy</h1>
<p class="popis">Pro pokračování zadejte heslo správce.</p>
<label for="h">Heslo</label>
<div class="pole">
<input type="password" id="h" name="heslo" autocomplete="current-password" autofocus required>
<button type="button" class="ukaz" id="ukaz" aria-label="Zobrazit heslo" title="Zobrazit heslo"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/></svg></button>
</div>
<div class="capslock" id="caps">Je zapnutý Caps Lock.</div>
<div class="zprava" id="zprava" role="alert"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><path d="M12 8v5"/><path d="M12 16.5v.01"/></svg><span id="zprava-text"></span></div>
<button type="submit" class="hlavni" id="tlacitko"><span class="tocka"></span><span id="tlacitko-text">Přihlásit se</span></button>
<div class="napoveda">Heslo nastavíte v aplikaci GuestBook v části <b>Nastavení → Správa a přístup</b>.</div>
</form>
</div></div>
<footer><b>GuestBook</b> · LINTECH, spol. s r.o.</footer>
<script>
const vstup = document.getElementById('h');
const zprava = document.getElementById('zprava');
const tlacitko = document.getElementById('tlacitko');
function ukazZpravu(text, typ) {
    document.getElementById('zprava-text').textContent = text;
    zprava.className = 'zprava ano ' + (typ || 'chyba');
    vstup.classList.toggle('chybne', (typ || 'chyba') === 'chyba');
}
function skryjZpravu() { zprava.className = 'zprava'; vstup.classList.remove('chybne'); }
const parametry = new URLSearchParams(location.search);
if (parametry.has('odhlaseno')) ukazZpravu('Byli jste bezpečně odhlášeni.', 'info');
if (parametry.has('vyprselo')) ukazZpravu('Platnost přihlášení vypršela. Přihlaste se prosím znovu.', 'info');
if (location.search) history.replaceState(null, '', location.pathname + location.hash);
(async function () {
    const t = sessionStorage.getItem('t');
    if (!t) return;
    try {
        const r = await fetch('/api/admin/rotace-stav', { headers: { 'X-Admin-Token': t } });
        if (r.ok) {
            const d = await r.json();
            location.replace(d.aktualniAdminPath + '/panel?t=' + encodeURIComponent(t) + location.hash);
            return;
        }
    } catch (e) {}
    sessionStorage.removeItem('t');
})();
document.getElementById('ukaz').addEventListener('click', () => {
    const skryte = vstup.type === 'password';
    vstup.type = skryte ? 'text' : 'password';
    const b = document.getElementById('ukaz');
    b.title = skryte ? 'Skrýt heslo' : 'Zobrazit heslo';
    b.setAttribute('aria-label', b.title);
    vstup.focus();
});
vstup.addEventListener('keyup', e => document.getElementById('caps').classList.toggle('ano', !!(e.getModifierState && e.getModifierState('CapsLock'))));
vstup.addEventListener('input', skryjZpravu);
document.getElementById('formular').addEventListener('submit', async e => {
    e.preventDefault();
    if (!vstup.value) { ukazZpravu('Zadejte prosím heslo.'); vstup.focus(); return; }
    tlacitko.disabled = true; tlacitko.classList.add('nacita');
    document.getElementById('tlacitko-text').textContent = 'Přihlašuji…';
    try {
        const r = await fetch(location.pathname + '/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ heslo: vstup.value }) });
        const d = await r.json().catch(() => ({}));
        if (r.ok && d.token) {
            sessionStorage.setItem('t', d.token);
            location.href = (d.cesta || location.pathname) + '/panel?t=' + encodeURIComponent(d.token) + location.hash;
            return;
        }
        if (r.status === 401) ukazZpravu('Nesprávné heslo. Zkontrolujte prosím zadání a zkuste to znovu.');
        else if (r.status === 429) ukazZpravu('Příliš mnoho neúspěšných pokusů. Zkuste to prosím znovu za několik minut.');
        else if (r.status === 404) ukazZpravu('Adresa správy se mezitím změnila. Otevřete prosím aktuální adresu z aplikace GuestBook.');
        else ukazZpravu('Přihlášení se nezdařilo. Zkuste to prosím znovu.');
        vstup.select();
    } catch (err) {
        ukazZpravu('Server neodpovídá. Zkontrolujte připojení k síti a zkuste to znovu.');
    }
    tlacitko.disabled = false; tlacitko.classList.remove('nacita');
    document.getElementById('tlacitko-text').textContent = 'Přihlásit se';
});
</script></body></html>`;
}

app.get(/^\/sprava(?:_[a-z0-9]+|\d*)$/i, (req, res, next) => {
    if (!jeSpravaPovolena(req)) return res.status(404).send('Nenalezeno.');
    if (req.path !== aktualniAdminPath) {
        const ip = String(req.ip || '');
        if (ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1') {
            const dotaz = req.originalUrl.includes('?') ? req.originalUrl.slice(req.originalUrl.indexOf('?')) : '';
            return res.redirect(aktualniAdminPath + dotaz);
        }
        return res.status(404).send('Nenalezeno.');
    }
    res.type('html').send(stranaPrihlaseni());
});

const PRIJIMANA_HESLA = [];
if (CONFIG.ADMIN_HESLO) PRIJIMANA_HESLA.push(CONFIG.ADMIN_HESLO);
try {
    const legacyEnvH = path.join(__dirname, '.env');
    if (fs.existsSync(legacyEnvH) && path.resolve(legacyEnvH) !== path.resolve(ENV_PATH)) {
        for (const line of fs.readFileSync(legacyEnvH, 'utf-8').split(/\r?\n/)) {
            const m = line.match(/^\s*ADMIN_HESLO\s*=\s*(.+)\s*$/);
            if (!m) continue;
            const h = m[1].trim().replace(/^["']|["']$/g, '');
            if (h && !PRIJIMANA_HESLA.includes(h)) {
                PRIJIMANA_HESLA.push(h);
                console.log('prijimam i starsi heslo do spravy z API_Server/.env');
            }
            break;
        }
    }
} catch (e) {}

function overAdminHeslo(poslane) {
    const a = Buffer.from(String(poslane || ''));
    for (const heslo of PRIJIMANA_HESLA) {
        const b = Buffer.from(heslo);
        if (a.length === b.length && crypto.timingSafeEqual(a, b)) return true;
    }
    return false;
}

const adminLoginPokusy = new Map();
app.post(/^\/sprava(?:_[a-z0-9]+|\d*)\/login$/i, express.json(), (req, res) => {
    if (!jeSpravaPovolena(req)) return res.status(404).json({ error: 'Nenalezeno.' });
    const predchoziPlati = predchoziAdminPath && Date.now() < predchoziAdminPath.platiDo && req.path === predchoziAdminPath.cesta + '/login';
    if (req.path !== aktualniAdminPath + '/login' && !predchoziPlati) return res.status(404).json({ error: 'Nenalezeno.' });
    const ip = req.ip;
    const pokusy = adminLoginPokusy.get(ip) || [];
    const aktualni = pokusy.filter(t => Date.now() - t < 10 * 60 * 1000);
    if (aktualni.length >= 8) return res.status(429).json({ error: 'Příliš mnoho neúspěšných pokusů. Zkuste to prosím znovu za několik minut.' });
    if (overAdminHeslo(req.body.heslo)) {
        const token = crypto.randomBytes(24).toString('hex');
        adminTokeny.set(token, Date.now());
        return res.json({ token, cesta: aktualniAdminPath });
    }
    aktualni.push(Date.now());
    adminLoginPokusy.set(ip, aktualni);
    res.status(401).json({ error: 'Nesprávné heslo.' });
});

app.get(/^\/sprava(?:_[a-z0-9]+|\d*)\/panel$/i, (req, res) => {
    if (!jeSpravaPovolena(req)) return res.status(404).send('Nenalezeno.');
    if (req.path !== aktualniAdminPath + '/panel') {
        const ip = String(req.ip || '');
        if (ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1') return res.redirect(aktualniAdminPath);
        return res.status(404).send('Nenalezeno.');
    }
    if (!overAdminToken(String(req.query.t || ''))) return res.redirect(aktualniAdminPath + (req.query.t ? '?vyprselo=1' : ''));
    if (!adminHtml) return res.status(503).type('text').send('Webová správa momentálně není k dispozici.');
    res.type('html').send(adminHtml);
});

app.post('/api/admin/guestbook-akce', express.json(), (req, res) => {
    if (!overAdminToken(req.headers['x-admin-token'])) return res.status(401).json({ error: 'Neautorizováno.' });
    const akce = String(req.body.akce || '');
    if (!['restart', 'nastaveni', 'terminal'].includes(akce)) return res.status(400).json({ error: 'Neznámý povel.' });
    povelProKiosek = { akce, cas: Date.now() };
    try {
        fs.writeFileSync(path.join(path.dirname(ENV_PATH), 'guestbook-povel.json'),
            JSON.stringify({ akce, cas: Date.now() }), 'utf-8');
    } catch (e) {}
    res.json({ success: true });
});

app.get('/api/admin/podpis/:typ/:id', async (req, res) => {
    if (!overAdminToken(req.headers['x-admin-token'])) return res.status(401).json({ error: 'Neautorizováno.' });
    try {
        const id = Number(req.params.id);
        let radek;
        if (req.params.typ === 'navstevnik') {
            [radek] = await dbQuery('SELECT jmeno, podpis_base64 AS obrazek, CASE WHEN fss_encrypted IS NOT NULL THEN 1 ELSE 0 END AS ma_fss FROM navstevnici WHERE id = ?', [id]);
        } else if (req.params.typ === 'dochazka') {
            [radek] = await dbQuery("SELECT CONCAT('Návštěva #', d.id) AS jmeno, d.podpis_vstup_base64 AS obrazek, CASE WHEN d.fss_encrypted IS NOT NULL THEN 1 ELSE 0 END AS ma_fss FROM dochazka d WHERE d.id = ?", [id]);
        } else return res.status(400).json({ error: 'Neznámý typ.' });
        if (!radek) return res.status(404).json({ error: 'Záznam nenalezen.' });
        res.json({ jmeno: radek.jmeno, obrazek: radek.obrazek || null, ma_fss: !!radek.ma_fss });
    } catch (e) { res.status(500).json({ error: 'Chyba databáze' }); }
});

function fssNaBinarku(fssText) {
    const s = String(fssText).trim();
    if (/^\d+(,\d+)*$/.test(s)) return Buffer.from(s.split(',').map(Number));
    if (/^[A-Za-z0-9+/=\r\n]+$/.test(s)) {
        const buf = Buffer.from(s, 'base64');
        if (buf.length > 2 && buf[0] === 0x46 && buf[1] === 0x53) return buf;
    }
    return Buffer.from(s, 'binary');
}

app.get('/api/admin/fss-soubor/:typ/:id', async (req, res) => {
    if (!overAdminToken(req.headers['x-admin-token'])) return res.status(401).json({ error: 'Neautorizováno.' });
    try {
        const id = Number(req.params.id);
        const tabulka = req.params.typ === 'navstevnik' ? 'navstevnici' : req.params.typ === 'dochazka' ? 'dochazka' : null;
        if (!tabulka) return res.status(400).json({ error: 'Neznámý typ.' });
        const [radek] = await dbQuery(`SELECT fss_encrypted FROM ${tabulka} WHERE id = ?`, [id]);
        if (!radek || !radek.fss_encrypted) return res.status(404).json({ error: 'FSS podpis tu není.' });
        const binarka = fssNaBinarku(decryptFss(radek.fss_encrypted));
        res.setHeader('Content-Type', 'application/octet-stream');
        res.setHeader('Content-Disposition', `attachment; filename="podpis_${req.params.typ}_${id}.fss"`);
        res.send(binarka);
    } catch (e) { res.status(500).json({ error: 'Dešifrování selhalo – zkontrolujte FSS_ENCRYPTION_KEY.' }); }
});

const DLOUHE_SLOUPCE = /text|blob|json|\(max\)|image|xml/i;

function seznamPovolenychTabulek() {
    const t = [
        { nazev: DB_TYP === 'mssql' ? MSSQL_TABULKY.navstevnici : 'navstevnici', popisek: 'Návštěvníci' },
        { nazev: DB_TYP === 'mssql' ? MSSQL_TABULKY.dochazka : 'dochazka', popisek: 'Docházka' },
        { nazev: DB_TYP === 'mssql' ? MSSQL_TABULKY.pravidla : 'pravidla', popisek: 'Pravidla' }
    ];
    if (hostiteleZapnuti()) t.push({ nazev: 'hostitele', popisek: 'Hostitelé' });
    return t;
}
function sqlHostitel() {
    return hostiteleZapnuti()
        ? { sloupce: ', d.hostitel_id, d.ucel, h.jmeno AS hostitel_jmeno', join: ' LEFT JOIN hostitele h ON h.id = d.hostitel_id' }
        : { sloupce: '', join: '' };
}
function jePovolenaTabulka(tabulka) {
    return seznamPovolenychTabulek().some(t => t.nazev.toLowerCase() === String(tabulka || '').toLowerCase());
}

async function popisTabulky(tabulka) {
    if (!jePovolenaTabulka(tabulka)) throw new Error('Neznámá nebo nepovolená tabulka.');
    const popis = await dbQueryId('DESCRIBE ??', [tabulka]);
    return popis.map(s => ({ nazev: s.Field, typ: s.Type, pk: s.Key === 'PRI', dlouhy: DLOUHE_SLOUPCE.test(s.Type) }));
}

app.get('/api/admin/db-tabulky', async (req, res) => {
    if (!overAdminToken(req.headers['x-admin-token'])) return res.status(401).json({ error: 'Neautorizováno.' });
    try {
        const tabulky = [];
        for (const t of seznamPovolenychTabulek()) {
            try {
                const [pocet] = await dbQueryId('SELECT COUNT(*) AS n FROM ??', [t.nazev]);
                tabulky.push({ nazev: t.nazev, popisek: t.popisek, pocet: pocet.n });
            } catch (e) {
                tabulky.push({ nazev: t.nazev, popisek: t.popisek, pocet: null, chyba: 'tabulka v databázi nenalezena' });
            }
        }
        res.json(tabulky);
    } catch (e) { res.status(500).json({ error: 'Chyba databáze' }); }
});

app.post('/api/admin/db-radky', express.json(), async (req, res) => {
    if (!overAdminToken(req.headers['x-admin-token'])) return res.status(401).json({ error: 'Neautorizováno.' });
    try {
        const { tabulka } = req.body;
        const strana = Math.max(0, Number(req.body.strana) || 0);
        const naStranu = Math.min(50, Math.max(5, Number(req.body.naStranu) || 20));
        const hledat = String(req.body.hledat || '').trim();
        const sloupce = await popisTabulky(tabulka);
        const pk = (sloupce.find(s => s.pk) || {}).nazev || null;
        let where = '', params = [tabulka];
        if (hledat) {
            const hledatelne = sloupce.filter(s => !s.dlouhy).map(s => s.nazev);
            where = ' WHERE ' + hledatelne.map(() => '?? LIKE ?').join(' OR ');
            for (const sl of hledatelne) params.push(sl, '%' + hledat + '%');
        }
        const [celkem] = await dbQueryId('SELECT COUNT(*) AS n FROM ??' + where, params);
        const radkyRaw = await dbQueryId(
            'SELECT * FROM ??' + where + (pk ? ' ORDER BY ?? DESC' : '') + ' LIMIT ? OFFSET ?',
            pk ? [...params, pk, naStranu, strana * naStranu] : [...params, naStranu, strana * naStranu]
        );
        const radky = radkyRaw.map(r => {
            const out = {};
            for (const s of sloupce) {
                let v = r[s.nazev];
                if (v instanceof Date) v = v.toISOString().slice(0, 19).replace('T', ' ');
                if (s.dlouhy && v) out[s.nazev] = { dlouhy: true, nahled: String(v).slice(0, 40) + '…' };
                else out[s.nazev] = v === null || v === undefined ? null : String(v);
            }
            return out;
        });
        res.json({ sloupce, radky, celkem: celkem.n, pk });
    } catch (e) { res.status(500).json({ error: e.message || 'Chyba databáze' }); }
});

app.post('/api/admin/db-uprav', express.json(), async (req, res) => {
    if (!overAdminToken(req.headers['x-admin-token'])) return res.status(401).json({ error: 'Neautorizováno.' });
    try {
        const { tabulka, pk, pkHodnota, sloupec, hodnota } = req.body;
        const sloupce = await popisTabulky(tabulka);
        const cil = sloupce.find(s => s.nazev === sloupec);
        const klic = sloupce.find(s => s.nazev === pk && s.pk);
        if (!cil || !klic) return res.status(400).json({ error: 'Neplatný sloupec.' });
        if (cil.dlouhy) return res.status(400).json({ error: 'Dlouhá data (podpisy) se tady upravovat nedají.' });
        await dbQueryId('UPDATE ?? SET ?? = ? WHERE ?? = ?', [tabulka, sloupec, hodnota === '' ? null : hodnota, pk, pkHodnota]);
        res.json({ success: true });
    } catch (e) { res.status(500).json({ error: e.message || 'Chyba databáze' }); }
});

app.post('/api/admin/db-smaz', express.json(), async (req, res) => {
    if (!overAdminToken(req.headers['x-admin-token'])) return res.status(401).json({ error: 'Neautorizováno.' });
    try {
        const { tabulka, pk, pkHodnota } = req.body;
        const sloupce = await popisTabulky(tabulka);
        if (!sloupce.find(s => s.nazev === pk && s.pk)) return res.status(400).json({ error: 'Tabulka nemá primární klíč.' });
        await dbQueryId('DELETE FROM ?? WHERE ?? = ?', [tabulka, pk, pkHodnota]);
        res.json({ success: true });
    } catch (e) { res.status(500).json({ error: e.message || 'Chyba databáze' }); }
});

app.get('/api/admin/rotace-stav', (req, res) => {
    if (!overAdminToken(req.headers['x-admin-token'])) return res.status(401).json({ error: 'Neautorizováno.' });
    res.json({
        rotaceZapnuta,
        aktualniAdminPath,
        intervalMs: rotaceIntervalMs,
        intervalSekund: Math.round(rotaceIntervalMs / 1000),
        minIntervalMs: ROTACE_MIN_MS,
        zbyvaMs: (rotaceZapnuta && dalsiZmenaCas) ? Math.max(0, dalsiZmenaCas - Date.now()) : null,
        serverCas: Date.now()
    });
});
app.post('/api/admin/rotace-prepni', express.json(), (req, res) => {
    if (!overAdminToken(req.headers['x-admin-token'])) return res.status(401).json({ error: 'Neautorizováno.' });

    if (typeof req.body.zapnuto === 'boolean') rotaceZapnuta = req.body.zapnuto;

    if (req.body.intervalSekund !== undefined) {
        const sek = Number(req.body.intervalSekund);
        if (!Number.isFinite(sek) || sek * 1000 < ROTACE_MIN_MS) {
            return res.status(400).json({ error: `Interval musí být alespoň ${ROTACE_MIN_MS / 1000} s.` });
        }
        rotaceIntervalMs = Math.round(sek) * 1000;
    }

    ulozRotaciNaDisk();
    spustRotaci();
    oznamAdminCestu(rotaceZapnuta ? `rotace zapnuta (${rotaceIntervalMs / 1000} s)` : 'rotace vypnuta (adresa se ustálila)');
    res.json({
        rotaceZapnuta,
        aktualniAdminPath,
        intervalMs: rotaceIntervalMs,
        intervalSekund: Math.round(rotaceIntervalMs / 1000),
        zbyvaMs: (rotaceZapnuta && dalsiZmenaCas) ? Math.max(0, dalsiZmenaCas - Date.now()) : null,
        serverCas: Date.now()
    });
});

const SERVER_START = Date.now();

function jeAdmin(req, res) {
    if (overAdminToken(req.headers['x-admin-token'])) return true;
    res.status(401).json({ error: 'Platnost přihlášení vypršela. Přihlaste se prosím znovu.' });
    return false;
}

function dvojmisto(n) { return String(n).padStart(2, '0'); }
function datumText(d) { return d.getFullYear() + '-' + dvojmisto(d.getMonth() + 1) + '-' + dvojmisto(d.getDate()); }
function mistniCasText(d) { return datumText(d) + ' ' + dvojmisto(d.getHours()) + ':' + dvojmisto(d.getMinutes()) + ':' + dvojmisto(d.getSeconds()); }
function casNaText(v) {
    if (v === null || v === undefined || v === '') return null;
    if (v instanceof Date) {
        if (isNaN(v.getTime())) return null;
        if (DB_TYP === 'mssql') {
            return v.getUTCFullYear() + '-' + dvojmisto(v.getUTCMonth() + 1) + '-' + dvojmisto(v.getUTCDate()) + ' '
                + dvojmisto(v.getUTCHours()) + ':' + dvojmisto(v.getUTCMinutes()) + ':' + dvojmisto(v.getUTCSeconds());
        }
        return mistniCasText(v);
    }
    const s = String(v).replace('T', ' ');
    if (!/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}/.test(s)) return null;
    return (s.length >= 19 ? s.slice(0, 19) : s.slice(0, 16) + ':00');
}
function textNaCas(s) {
    const m = String(s || '').match(/^(\d{4})-(\d{2})-(\d{2})(?: (\d{2}):(\d{2})(?::(\d{2}))?)?/);
    if (!m) return null;
    return new Date(+m[1], +m[2] - 1, +m[3], +(m[4] || 0), +(m[5] || 0), +(m[6] || 0));
}
function platneDatum(s) {
    return typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !isNaN(textNaCas(s)) ? s : null;
}

app.get('/api/admin/prehled', async (req, res) => {
    if (!jeAdmin(req, res)) return;
    try {
        const ted = new Date();
        const dnes = new Date(ted.getFullYear(), ted.getMonth(), ted.getDate());
        const od30 = new Date(dnes); od30.setDate(od30.getDate() - 29);
        const pondeli = new Date(dnes); pondeli.setDate(pondeli.getDate() - ((dnes.getDay() + 6) % 7));
        const minulePondeli = new Date(pondeli); minulePondeli.setDate(minulePondeli.getDate() - 7);
        const zacatek = minulePondeli < od30 ? minulePondeli : od30;
        const radky = await dbQuery(
            `SELECT d.id, d.navstevnik_id, d.stav, d.cas_prichodu, d.cas_odchodu, n.jmeno, n.spolecnost
             FROM dochazka d JOIN navstevnici n ON d.navstevnik_id = n.id
             WHERE d.cas_prichodu >= ?`,
            [mistniCasText(zacatek)]
        );
        const [{ c: cleni }] = await dbQuery('SELECT COUNT(*) c FROM navstevnici');
        const [{ c: uvnitr }] = await dbQuery("SELECT COUNT(*) c FROM dochazka WHERE stav = 'Uvnitr'");
        let noveOsoby = null;
        try {
            const [{ c }] = await dbQuery('SELECT COUNT(*) c FROM navstevnici WHERE vytvoreno >= ?', [mistniCasText(od30)]);
            noveOsoby = Number(c);
        } catch (e) {}

        const vcera = new Date(dnes); vcera.setDate(vcera.getDate() - 1);
        const tedMinusTyden = new Date(ted); tedMinusTyden.setDate(tedMinusTyden.getDate() - 7);
        const tedMinusDen = new Date(ted); tedMinusDen.setDate(tedMinusDen.getDate() - 1);
        const dny = new Map();
        for (let i = 0; i < 30; i++) { const d = new Date(od30); d.setDate(d.getDate() + i); dny.set(datumText(d), 0); }
        const hodiny = new Array(24).fill(0);
        const osoby30 = new Set();
        let dnesPocet = 0, vceraDoTed = 0, tyden = 0, minulyTydenDoTed = 0, mesic = 0;
        let sumaPobytu = 0, pocetPobytu = 0;
        const udalosti = [];
        for (const r of radky) {
            const prichodText = casNaText(r.cas_prichodu);
            const prichod = textNaCas(prichodText);
            if (!prichod) continue;
            const odchodText = casNaText(r.cas_odchodu);
            const odchod = textNaCas(odchodText);
            const den = prichodText.slice(0, 10);
            if (prichod >= dnes) dnesPocet++;
            if (prichod >= vcera && prichod < dnes && prichod <= tedMinusDen) vceraDoTed++;
            if (prichod >= pondeli) tyden++;
            if (prichod >= minulePondeli && prichod < pondeli && prichod <= tedMinusTyden) minulyTydenDoTed++;
            if (prichod >= od30) {
                mesic++;
                if (dny.has(den)) dny.set(den, dny.get(den) + 1);
                hodiny[prichod.getHours()]++;
                osoby30.add(r.navstevnik_id);
                if (odchod && odchod > prichod) {
                    const min = (odchod - prichod) / 60000;
                    if (min < 24 * 60) { sumaPobytu += min; pocetPobytu++; }
                }
            }
            udalosti.push({ typ: 'prichod', cas: prichodText, jmeno: r.jmeno, spolecnost: r.spolecnost, navstevnikId: r.navstevnik_id });
            if (odchodText) udalosti.push({ typ: 'odchod', cas: odchodText, jmeno: r.jmeno, spolecnost: r.spolecnost, navstevnikId: r.navstevnik_id });
        }
        udalosti.sort((a, b) => a.cas < b.cas ? 1 : a.cas > b.cas ? -1 : 0);
        res.json({
            uvnitr: Number(uvnitr), cleni: Number(cleni), noveOsoby,
            dnes: dnesPocet, vceraDoTed, tyden, minulyTydenDoTed, mesic,
            unikatnich30: osoby30.size,
            prumernyPobytMin: pocetPobytu ? Math.round(sumaPobytu / pocetPobytu) : null,
            dny: [...dny.entries()].map(([datum, pocet]) => ({ datum, pocet })),
            hodiny,
            udalosti: udalosti.slice(0, 12),
            serverCas: mistniCasText(ted),
            behMs: Date.now() - SERVER_START
        });
    } catch (e) { console.error(e); res.status(500).json({ error: 'Chyba databáze' }); }
});

app.get('/api/admin/v-budove', async (req, res) => {
    if (!jeAdmin(req, res)) return;
    try {
        const hs = sqlHostitel();
        const rows = await dbQuery(
            `SELECT d.id AS dochazka_id, n.id AS navstevnik_id, n.jmeno, n.email, n.spolecnost, n.telefon, d.cas_prichodu${hs.sloupce}
             FROM dochazka d JOIN navstevnici n ON d.navstevnik_id = n.id${hs.join}
             WHERE d.stav = 'Uvnitr'
             ORDER BY d.cas_prichodu DESC`
        );
        res.json({
            serverCas: mistniCasText(new Date()),
            hostitele: hostiteleZapnuti(),
            osoby: rows.map(r => ({
                dochazkaId: r.dochazka_id, navstevnikId: r.navstevnik_id, jmeno: r.jmeno, email: r.email,
                spolecnost: r.spolecnost, telefon: r.telefon, prichod: casNaText(r.cas_prichodu),
                hostitel: r.hostitel_jmeno || null, ucel: r.ucel || null
            }))
        });
    } catch (e) { console.error(e); res.status(500).json({ error: 'Chyba databáze' }); }
});

app.post('/api/admin/odchod-hromadne', express.json(), async (req, res) => {
    if (!jeAdmin(req, res)) return;
    try {
        const ids = (Array.isArray(req.body.ids) ? req.body.ids : [])
            .map(Number).filter(n => Number.isInteger(n) && n > 0).slice(0, 2000);
        if (!ids.length) return res.status(400).json({ error: 'Nevybrali jste nikoho.' });
        let zapsano = 0;
        for (const id of ids) {
            const r = await dbQuery("UPDATE dochazka SET stav = 'Odesel', cas_odchodu = NOW() WHERE id = ? AND stav = 'Uvnitr'", [id]);
            zapsano += Number((r && r.affectedRows) || 0);
        }
        console.log('sprava: hromadne zapsan odchod (' + zapsano + ')');
        res.json({ success: true, zapsano });
    } catch (e) { console.error(e); res.status(500).json({ error: 'Chyba databáze' }); }
});

app.get('/api/admin/osoby', async (req, res) => {
    if (!jeAdmin(req, res)) return;
    try {
        const osoby = await dbQuery(
            `SELECT n.id, n.jmeno, n.email, n.telefon, n.spolecnost, n.vytvoreno,
                    CASE WHEN n.fss_encrypted IS NOT NULL THEN 1 ELSE 0 END AS ma_fss,
                    CASE WHEN n.podpis_base64 IS NOT NULL THEN 1 ELSE 0 END AS ma_podpis
             FROM navstevnici n`
        );
        const souhrn = await dbQuery(
            `SELECT navstevnik_id, COUNT(*) AS pocet, MAX(cas_prichodu) AS posledni,
                    SUM(CASE WHEN stav = 'Uvnitr' THEN 1 ELSE 0 END) AS uvnitr
             FROM dochazka GROUP BY navstevnik_id`
        );
        const mapa = new Map(souhrn.map(s => [Number(s.navstevnik_id), s]));
        res.json(osoby.map(o => {
            const s = mapa.get(Number(o.id)) || {};
            return {
                id: o.id, jmeno: o.jmeno, email: o.email, telefon: o.telefon, spolecnost: o.spolecnost,
                vytvoreno: casNaText(o.vytvoreno), maFss: !!Number(o.ma_fss), maPodpis: !!Number(o.ma_podpis),
                pocet: Number(s.pocet || 0), posledni: casNaText(s.posledni), uvnitr: Number(s.uvnitr || 0) > 0
            };
        }));
    } catch (e) { console.error(e); res.status(500).json({ error: 'Chyba databáze' }); }
});

app.get('/api/admin/osoba/:id', async (req, res) => {
    if (!jeAdmin(req, res)) return;
    try {
        const id = Number(req.params.id);
        if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'Neplatné ID osoby.' });
        const [o] = await dbQuery(
            `SELECT id, jmeno, email, telefon, spolecnost, vytvoreno, podpis_base64,
                    CASE WHEN fss_encrypted IS NOT NULL THEN 1 ELSE 0 END AS ma_fss
             FROM navstevnici WHERE id = ?`, [id]);
        if (!o) return res.status(404).json({ error: 'Osoba nebyla nalezena. Mohla být mezitím smazána.' });
        const hs = sqlHostitel();
        const historie = await dbQuery(
            `SELECT d.id, d.stav, d.cas_prichodu, d.cas_odchodu,
                    CASE WHEN d.podpis_vstup_base64 IS NOT NULL THEN 1 ELSE 0 END AS ma_podpis,
                    CASE WHEN d.fss_encrypted IS NOT NULL THEN 1 ELSE 0 END AS ma_fss${hs.sloupce}
             FROM dochazka d${hs.join} WHERE d.navstevnik_id = ? ORDER BY d.cas_prichodu DESC LIMIT 300`, [id]);
        res.json({
            id: o.id, jmeno: o.jmeno, email: o.email, telefon: o.telefon, spolecnost: o.spolecnost,
            vytvoreno: casNaText(o.vytvoreno), podpis: o.podpis_base64 || null, maFss: !!Number(o.ma_fss),
            historie: historie.map(h => ({
                id: h.id, stav: h.stav, prichod: casNaText(h.cas_prichodu), odchod: casNaText(h.cas_odchodu),
                maPodpis: !!Number(h.ma_podpis), maFss: !!Number(h.ma_fss), hostitel: h.hostitel_jmeno || null, ucel: h.ucel || null
            }))
        });
    } catch (e) { console.error(e); res.status(500).json({ error: 'Chyba databáze' }); }
});

const DOCHAZKA_LIMIT = 5000;
async function nactiDochazkuSFiltrem(q) {
    const dnes = new Date();
    const vychoziOd = new Date(dnes.getFullYear(), dnes.getMonth(), dnes.getDate() - 6);
    const od = platneDatum(q.od) || datumText(vychoziOd);
    const doDatum = platneDatum(q.do) || datumText(dnes);
    const konec = textNaCas(doDatum); konec.setDate(konec.getDate() + 1);
    const podminky = ['d.cas_prichodu >= ?', 'd.cas_prichodu < ?'];
    const params = [od + ' 00:00:00', mistniCasText(konec)];
    const osoba = Number(q.osoba);
    if (Number.isInteger(osoba) && osoba > 0) { podminky.push('d.navstevnik_id = ?'); params.push(osoba); }
    if (q.stav === 'Uvnitr' || q.stav === 'Odesel') { podminky.push('d.stav = ?'); params.push(q.stav); }
    const hs = sqlHostitel();
    const hostitelId = Number(q.hostitel);
    if (hs.join && Number.isInteger(hostitelId) && hostitelId > 0) { podminky.push('d.hostitel_id = ?'); params.push(hostitelId); }
    const hledat = sanitizeString(q.hledat, 100);
    if (hledat) {
        if (hs.join) {
            podminky.push('(n.jmeno LIKE ? OR n.spolecnost LIKE ? OR n.email LIKE ? OR h.jmeno LIKE ? OR d.ucel LIKE ?)');
            for (let i = 0; i < 5; i++) params.push('%' + hledat + '%');
        } else {
            podminky.push('(n.jmeno LIKE ? OR n.spolecnost LIKE ? OR n.email LIKE ?)');
            params.push('%' + hledat + '%', '%' + hledat + '%', '%' + hledat + '%');
        }
    }
    const rows = await dbQuery(
        `SELECT d.id, d.navstevnik_id, n.jmeno, n.email, n.telefon, n.spolecnost, d.stav, d.cas_prichodu, d.cas_odchodu,
                CASE WHEN d.podpis_vstup_base64 IS NOT NULL THEN 1 ELSE 0 END AS ma_podpis,
                CASE WHEN d.fss_encrypted IS NOT NULL THEN 1 ELSE 0 END AS ma_fss${hs.sloupce}
         FROM dochazka d JOIN navstevnici n ON d.navstevnik_id = n.id${hs.join}
         WHERE ${podminky.join(' AND ')}
         ORDER BY d.cas_prichodu DESC LIMIT ${DOCHAZKA_LIMIT}`,
        params
    );
    return {
        od, do: doDatum, hostitele: !!hs.join,
        radky: rows.map(r => ({
            id: r.id, navstevnikId: r.navstevnik_id, jmeno: r.jmeno, email: r.email, telefon: r.telefon,
            spolecnost: r.spolecnost, stav: r.stav, prichod: casNaText(r.cas_prichodu), odchod: casNaText(r.cas_odchodu),
            maPodpis: !!Number(r.ma_podpis), maFss: !!Number(r.ma_fss),
            hostitel: r.hostitel_jmeno || null, ucel: r.ucel || null
        }))
    };
}

app.get('/api/admin/dochazka', async (req, res) => {
    if (!jeAdmin(req, res)) return;
    try {
        const v = await nactiDochazkuSFiltrem(req.query || {});
        res.json({ ...v, omezeno: v.radky.length >= DOCHAZKA_LIMIT, limit: DOCHAZKA_LIMIT, serverCas: mistniCasText(new Date()) });
    } catch (e) { console.error(e); res.status(500).json({ error: 'Chyba databáze' }); }
});

function csvPole(v) {
    let s = v === null || v === undefined ? '' : String(v);
    if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
    return /[";\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}
function csvCas(s) {
    const d = textNaCas(s);
    if (!d) return '';
    return dvojmisto(d.getDate()) + '.' + dvojmisto(d.getMonth() + 1) + '.' + d.getFullYear() + ' ' + dvojmisto(d.getHours()) + ':' + dvojmisto(d.getMinutes());
}

app.get('/api/admin/dochazka-csv', async (req, res) => {
    if (!jeAdmin(req, res)) return;
    try {
        const v = await nactiDochazkuSFiltrem(req.query || {});
        const hlavicka = ['ID', 'Jméno', 'Společnost', 'E-mail', 'Telefon', 'Příchod', 'Odchod', 'Doba pobytu (h:mm)', 'Stav', 'Podpis', 'FSS'].concat(v.hostitele ? ['Hostitel', 'Účel návštěvy'] : []);
        const radky = [hlavicka.map(csvPole).join(';')];
        for (const r of v.radky) {
            const a = textNaCas(r.prichod), b = textNaCas(r.odchod);
            let doba = '';
            if (a && b && b >= a) { const m = Math.round((b - a) / 60000); doba = Math.floor(m / 60) + ':' + dvojmisto(m % 60); }
            radky.push([
                r.id, r.jmeno, r.spolecnost, r.email, r.telefon, csvCas(r.prichod), csvCas(r.odchod), doba,
                r.stav === 'Uvnitr' ? 'V budově' : 'Odešel/a', r.maPodpis ? 'ano' : 'ne', r.maFss ? 'ano' : 'ne'
            ].concat(v.hostitele ? [r.hostitel, r.ucel] : []).map(csvPole).join(';'));
        }
        res.setHeader('Content-Type', 'text/csv; charset=utf-8');
        res.setHeader('Content-Disposition', `attachment; filename="dochazka_${v.od}_${v.do}.csv"`);
        res.send('﻿' + radky.join('\r\n') + '\r\n');
    } catch (e) { console.error(e); res.status(500).json({ error: 'Chyba databáze' }); }
});

function maskujUrl(u) {
    if (!u) return '';
    try { const x = new URL(u); return x.protocol + '//' + x.host + '/…'; } catch (e) { return '…'; }
}
function lzeZapsatKonfiguraci() {
    try { fs.accessSync(fs.existsSync(ENV_PATH) ? ENV_PATH : path.dirname(ENV_PATH), fs.constants.W_OK); return true; }
    catch (e) { return false; }
}
function zapisDoKonfigurace(hodnoty) {
    let radky = [];
    try { radky = fs.readFileSync(ENV_PATH, 'utf-8').split(/\r?\n/); } catch (e) {}
    const zbyva = { ...hodnoty };
    radky = radky.map(r => {
        const m = r.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=/);
        if (m && Object.prototype.hasOwnProperty.call(zbyva, m[1])) {
            const v = String(zbyva[m[1]] == null ? '' : zbyva[m[1]]).replace(/[\r\n\u0000]/g, '');
            delete zbyva[m[1]];
            return m[1] + '=' + v;
        }
        return r;
    });
    while (radky.length && radky[radky.length - 1].trim() === '') radky.pop();
    for (const [k, v] of Object.entries(zbyva)) radky.push(k + '=' + String(v == null ? '' : v).replace(/[\r\n\u0000]/g, ''));
    fs.writeFileSync(ENV_PATH, radky.join('\n') + '\n', 'utf-8');
    Object.assign(ENV, hodnoty);
}
function povoleneIpSeznam() {
    return String(ENV.ADMIN_POVOLENE_IP || '').split(',').map(s => s.trim()).filter(Boolean);
}

function popisDatabaze() {
    if (DB_TYP === 'sqlite') {
        const i = vestavena.informace();
        return {
            druh: 'sqlite', typ: 'Vestavěná databáze (SQLite)', mssql: false, sqlite: true,
            nazev: path.basename(i.soubor), server: 'tento počítač', soubor: i.soubor,
            velikost: i.velikost, verzeSchematu: i.verze, hostitele: rozsireneSchema
        };
    }
    return {
        druh: DB_TYP, typ: DB_TYP === 'mssql' ? 'Microsoft SQL Server' : 'MySQL / MariaDB',
        mssql: DB_TYP === 'mssql', sqlite: false,
        nazev: DB_TYP === 'mssql' && ENV.DB_CONNECTION_STRING ? (String(ENV.DB_CONNECTION_STRING).match(/(?:Initial Catalog|Database)\s*=\s*([^;]+)/i) || [])[1] || CONFIG.DB.database : CONFIG.DB.database,
        server: DB_TYP === 'mssql' && ENV.DB_CONNECTION_STRING ? 'připojovací řetězec' : CONFIG.DB.host + ':' + CONFIG.DB.port,
        hostitele: rozsireneSchema
    };
}

app.get('/api/admin/zaloha-souboru', rateLimit(5), (req, res) => {
    if (!jeAdmin(req, res)) return;
    if (DB_TYP !== 'sqlite') return res.status(400).json({ error: 'Kopie databázového souboru je k dispozici jen u vestavěné databáze.' });
    const cil = path.join(require('os').tmpdir(), 'guestbook-zaloha-' + process.pid + '-' + crypto.randomBytes(6).toString('hex') + '.db');
    try {
        vestavena.zalohujDoSouboru(cil);
        const timestamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
        res.download(cil, 'guestbook_' + timestamp + '.db', () => { fs.unlink(cil, () => {}); });
        console.log('sprava: stazena kopie vestavene databaze');
    } catch (e) {
        fs.unlink(cil, () => {});
        console.error('kopie databaze selhala:', e.message);
        res.status(500).json({ error: 'Kopii databáze se nepodařilo vytvořit.' });
    }
});

app.get('/api/admin/nastaveni', (req, res) => {
    if (!jeAdmin(req, res)) return;
    res.json({
        oznameni: {
            kanal: CONFIG.OZNAMENI.kanal,
            teamsUrl: maskujUrl(CONFIG.OZNAMENI.teamsUrl),
            webhookUrl: maskujUrl(CONFIG.OZNAMENI.webhookUrl),
            webhookTajemstvi: !!CONFIG.OZNAMENI.webhookTajemstvi
        },
        povoleneIp: povoleneIpSeznam(),
        vaseIp: String(req.ip || '').replace(/^::ffff:/, ''),
        sit: { host: CONFIG.HOST, lanOnly: LAN_ONLY, apiPort: CONFIG.PORT, adminPort: CONFIG.ADMIN_PORT, ip: serverIP() },
        databaze: popisDatabaze(),
        fss: /^[0-9a-fA-F]{64}$/.test(CONFIG.FSS_KEY),
        lzeUpravit: lzeZapsatKonfiguraci(),
        behMs: Date.now() - SERVER_START
    });
});

app.post('/api/admin/nastaveni-oznameni', express.json(), (req, res) => {
    if (!jeAdmin(req, res)) return;
    const b = req.body || {};
    const kanal = String(b.kanal || 'none');
    if (!['none', 'teams', 'webhook', 'email'].includes(kanal)) return res.status(400).json({ error: 'Neznámý kanál oznámení.' });
    if (kanal === 'email' && (!emaily.nastaveno() || !emaily.recepce().length)) return res.status(400).json({ error: 'Pro oznámení e-mailem nejdřív nastavte odesílání e-mailů a adresy recepce v části E-maily.' });
    const jednoRadkove = v => typeof v === 'string' && !/[\r\n]/.test(v);
    const zmeny = { OZNAMENI_KANAL: kanal };
    const teamsUrl = jednoRadkove(b.teamsUrl) ? b.teamsUrl.trim() : '';
    const webhookUrl = jednoRadkove(b.webhookUrl) ? b.webhookUrl.trim() : '';
    if (teamsUrl) {
        if (!/^https:\/\/\S+$/i.test(teamsUrl) || teamsUrl.length > 1000) return res.status(400).json({ error: 'Adresa pro Microsoft Teams musí začínat https://.' });
        zmeny.OZNAMENI_TEAMS_URL = teamsUrl;
    }
    if (webhookUrl) {
        if (!/^https?:\/\/\S+$/i.test(webhookUrl) || webhookUrl.length > 1000) return res.status(400).json({ error: 'Adresa webhooku musí začínat http:// nebo https://.' });
        zmeny.OZNAMENI_WEBHOOK_URL = webhookUrl;
    }
    if (jednoRadkove(b.webhookTajemstvi) && b.webhookTajemstvi.trim()) zmeny.OZNAMENI_WEBHOOK_TAJEMSTVI = b.webhookTajemstvi.trim().slice(0, 200);
    if (b.smazatTajemstvi === true) zmeny.OZNAMENI_WEBHOOK_TAJEMSTVI = '';
    if (kanal === 'teams' && !(zmeny.OZNAMENI_TEAMS_URL || CONFIG.OZNAMENI.teamsUrl)) return res.status(400).json({ error: 'Zadejte adresu příchozího webhooku Microsoft Teams.' });
    if (kanal === 'webhook' && !(zmeny.OZNAMENI_WEBHOOK_URL || CONFIG.OZNAMENI.webhookUrl)) return res.status(400).json({ error: 'Zadejte adresu webhooku.' });
    try { zapisDoKonfigurace(zmeny); }
    catch (e) { return res.status(500).json({ error: 'Nastavení se nepodařilo uložit – konfigurační soubor není zapisovatelný.' }); }
    CONFIG.OZNAMENI.kanal = kanal;
    if (zmeny.OZNAMENI_TEAMS_URL !== undefined) CONFIG.OZNAMENI.teamsUrl = zmeny.OZNAMENI_TEAMS_URL;
    if (zmeny.OZNAMENI_WEBHOOK_URL !== undefined) CONFIG.OZNAMENI.webhookUrl = zmeny.OZNAMENI_WEBHOOK_URL;
    if (zmeny.OZNAMENI_WEBHOOK_TAJEMSTVI !== undefined) CONFIG.OZNAMENI.webhookTajemstvi = zmeny.OZNAMENI_WEBHOOK_TAJEMSTVI;
    console.log('sprava: nastaveni oznameni zmeneno (' + kanal + ')');
    res.json({ success: true });
});

app.post('/api/admin/oznameni-test', express.json(), async (req, res) => {
    if (!jeAdmin(req, res)) return;
    const kanal = CONFIG.OZNAMENI.kanal;
    const text = 'GuestBook: testovací oznámení ze správy návštěv. Pokud tuto zprávu vidíte, oznámení fungují.';
    try {
        let odpoved;
        if (kanal === 'teams' && CONFIG.OZNAMENI.teamsUrl) odpoved = await posliTeams(text);
        else if (kanal === 'webhook' && CONFIG.OZNAMENI.webhookUrl) odpoved = await posliPodepsanyWebhook(text);
        else if (kanal === 'email') {
            const z = emaily.tema();
            const sab = require('./email').sablony.systemoveHlaseni({ znacka: require('./email').znackaZTematu(z).znacka, text: 'Zkušební oznámení ze správy návštěv', uroven: 'info', cas: require('./email').mistniCas() });
            emaily.fronta.pridej({ typ: 'hlaseni', komu: emaily.recepce(), predmet: sab.predmet, html: sab.html, text: sab.text });
            return res.json({ success: true });
        }
        else return res.status(400).json({ error: 'Oznámení jsou vypnutá. Nejdřív vyberte a uložte kanál.' });
        if (odpoved && !odpoved.ok) return res.status(502).json({ error: 'Cílová služba zprávu odmítla (HTTP ' + odpoved.status + '). Zkontrolujte adresu.' });
        res.json({ success: true });
    } catch (e) {
        const kod = e && e.cause && e.cause.code;
        const duvod = e.name === 'AbortError' ? 'cílový server neodpověděl včas'
            : kod === 'ECONNREFUSED' ? 'cílový server odmítl spojení'
            : kod === 'ENOTFOUND' ? 'adresu serveru se nepodařilo najít'
            : 'cílový server není dostupný';
        res.status(502).json({ error: 'Oznámení se nepodařilo doručit – ' + duvod + '.' });
    }
});

const emailModul = require('./email');
function emailNastaveniProSpravu() {
    const c = emaily.cfg();
    const predvolba = Object.entries(emailModul.PREDVOLBY).find(([k, p]) => p.host && p.host === c.host);
    return {
        host: c.host, port: c.port, zabezpeceni: c.zabezpeceni, uzivatel: c.uzivatel, odesilatel: c.odesilatel,
        hesloUlozeno: !!c.heslo,
        predvolba: predvolba ? predvolba[0] : (c.host ? 'vlastni' : ''),
        recepce: emaily.recepce(),
        hostitel: ENV.EMAIL_HOSTITEL === '1',
        navstevnik: ENV.EMAIL_NAVSTEVNIK === '1',
        denniPrehled: ENV.EMAIL_DENNI_PREHLED === '1',
        denniCas: emaily.platnyCasDne(ENV.EMAIL_DENNI_CAS) || '07:30',
        nastaveno: emaily.nastaveno()
    };
}
function cfgZPozadavku(b) {
    const ulozena = emaily.cfg();
    const c = emailModul.normalizujCfg({
        host: b.host, port: b.port, zabezpeceni: b.zabezpeceni, uzivatel: b.uzivatel,
        heslo: typeof b.heslo === 'string' && b.heslo !== '' ? b.heslo : '', odesilatel: b.odesilatel
    });
    if (!c.heslo && c.uzivatel && c.uzivatel === ulozena.uzivatel && c.host === ulozena.host) c.heslo = ulozena.heslo;
    return c;
}

app.get('/api/admin/email', (req, res) => {
    if (!jeAdmin(req, res)) return;
    res.json({
        nastaveni: emailNastaveniProSpravu(),
        predvolby: emailModul.PREDVOLBY,
        fronta: emaily.fronta.stav(),
        kanalOznameni: CONFIG.OZNAMENI.kanal,
        hostiteleZapnuti: hostiteleZapnuti(),
        posledniPrehled: emaily.ctiStav().denniPrehled || null,
        lzeUpravit: lzeZapsatKonfiguraci()
    });
});

app.post('/api/admin/email-nastaveni', rateLimit(20), express.json(), (req, res) => {
    if (!jeAdmin(req, res)) return;
    const b = req.body || {};
    const c = cfgZPozadavku(b);
    const zmeny = {};
    if (c.host || b.smazat === true) {
        if (b.smazat !== true) {
            const chyba = emailModul.overCfg(c);
            if (chyba) return res.status(400).json({ error: chyba });
        }
        Object.assign(zmeny, {
            SMTP_HOST: b.smazat === true ? '' : c.host,
            SMTP_PORT: b.smazat === true ? '' : String(c.port),
            SMTP_ZABEZPECENI: b.smazat === true ? '' : c.zabezpeceni,
            SMTP_UZIVATEL: b.smazat === true ? '' : c.uzivatel,
            SMTP_ODESILATEL: b.smazat === true ? '' : c.odesilatel
        });
        if (b.smazat === true || b.smazatHeslo === true || !c.uzivatel) zmeny.SMTP_HESLO = '';
        else if (typeof b.heslo === 'string' && b.heslo !== '') {
            if (/[\r\n]/.test(b.heslo) || b.heslo.length > 500) return res.status(400).json({ error: 'Heslo obsahuje nepovolené znaky.' });
            if (b.heslo !== b.heslo.trim() || /^["']|["']$/.test(b.heslo)) return res.status(400).json({ error: 'Heslo nesmí začínat ani končit mezerou nebo uvozovkou.' });
            zmeny.SMTP_HESLO = b.heslo;
        }
    }
    if (b.recepce !== undefined) {
        const adresy = emailModul.rozdelAdresy(Array.isArray(b.recepce) ? b.recepce.join(',') : b.recepce);
        const spatne = adresy.filter(a => !emailModul.platnyEmail(a));
        if (spatne.length) return res.status(400).json({ error: 'Neplatná adresa recepce: ' + spatne.slice(0, 3).join(', ') + '.' });
        if (adresy.length > 20) return res.status(400).json({ error: 'Adres recepce může být nejvýše 20.' });
        zmeny.EMAIL_RECEPCE = adresy.join(',');
    }
    for (const [k, klic] of [['hostitel', 'EMAIL_HOSTITEL'], ['navstevnik', 'EMAIL_NAVSTEVNIK'], ['denniPrehled', 'EMAIL_DENNI_PREHLED']]) {
        if (typeof b[k] === 'boolean') zmeny[klic] = b[k] ? '1' : '0';
    }
    if (b.denniCas !== undefined) {
        const cas = emaily.platnyCasDne(b.denniCas);
        if (!cas) return res.status(400).json({ error: 'Čas denního přehledu zadejte ve tvaru HH:MM, např. 07:30.' });
        zmeny.EMAIL_DENNI_CAS = cas;
    }
    const recepcePo = zmeny.EMAIL_RECEPCE !== undefined ? zmeny.EMAIL_RECEPCE : (ENV.EMAIL_RECEPCE || '');
    if ((zmeny.EMAIL_DENNI_PREHLED || ENV.EMAIL_DENNI_PREHLED) === '1' && !recepcePo) return res.status(400).json({ error: 'Pro denní přehled zadejte alespoň jednu adresu recepce.' });
    if (CONFIG.OZNAMENI.kanal === 'email' && b.smazat === true) { zmeny.OZNAMENI_KANAL = 'none'; }
    try { zapisDoKonfigurace(zmeny); }
    catch (e) { return res.status(500).json({ error: 'Nastavení se nepodařilo uložit – konfigurační soubor není zapisovatelný.' }); }
    if (zmeny.OZNAMENI_KANAL) CONFIG.OZNAMENI.kanal = zmeny.OZNAMENI_KANAL;
    emaily.fronta.probud();
    console.log('sprava: nastaveni e-mailu zmeneno');
    res.json({ success: true, nastaveni: emailNastaveniProSpravu() });
});

app.post('/api/admin/email-test-spojeni', rateLimit(10), express.json(), async (req, res) => {
    if (!jeAdmin(req, res)) return;
    const v = await emailModul.otestujSmtp(cfgZPozadavku(req.body || {}));
    res.status(v.ok ? 200 : 502).json(v.ok ? v : { ...v, error: v.zprava });
});

app.post('/api/admin/email-test', rateLimit(5), express.json(), async (req, res) => {
    if (!jeAdmin(req, res)) return;
    const b = req.body || {};
    const c = b.host ? cfgZPozadavku(b) : emaily.cfg();
    const v = await emailModul.posliTestovaciEmail(c, String(b.komu || '').slice(0, 600), emaily.tema());
    if (v.ok) console.log('sprava: odeslan zkusebni e-mail');
    res.status(v.ok ? 200 : 502).json(v.ok ? v : { ...v, error: v.zprava });
});

app.post('/api/admin/email-prehled', rateLimit(5), express.json(), async (req, res) => {
    if (!jeAdmin(req, res)) return;
    try {
        const v = await emaily.posliPrehled({ vynutit: true });
        res.status(v.ok ? 200 : 400).json(v.ok ? v : { ...v, error: v.zprava });
    } catch (e) { console.error(e); res.status(500).json({ error: 'Chyba databáze' }); }
});

app.post('/api/admin/email-fronta-zrusit', express.json(), (req, res) => {
    if (!jeAdmin(req, res)) return;
    res.json({ success: true, zruseno: emaily.fronta.zahodCekajici() });
});

app.post('/api/admin/email-fronta-znovu', express.json(), (req, res) => {
    if (!jeAdmin(req, res)) return;
    emaily.fronta.probud();
    res.json({ success: true });
});

app.get('/api/admin/email-nahled/:typ', (req, res) => {
    if (!jeAdmin(req, res)) return;
    const typ = String(req.params.typ);
    if (!['hostitel', 'navstevnik', 'prehled', 'hlaseni', 'test'].includes(typ)) return res.status(400).json({ error: 'Neznámá šablona.' });
    res.json(emaily.nahled(typ));
});

async function stavGdpr() {
    const dni = gdpr.uchovavatDni(ENV);
    const out = {
        dni, autoMazani: gdpr.autoMazaniZapnuto(ENV), posledniBeh: emaily.ctiStav().gdpr || null,
        vlastniText: gdpr.nactiVlastniText(ENV_PATH), vychoziText: gdpr.VYCHOZI_TEXT,
        nahledTextu: gdpr.textSouhlasu(ENV_PATH, ENV, nazevFirmy()), firma: nazevFirmy() || '', keSmazani: null
    };
    try { out.keSmazani = await gdpr.spocitejKeSmazani(dbQuery, dni, mistniCasText); } catch (e) {}
    return out;
}

let gdprBezi = false;
async function spustGdprMazani(duvod) {
    if (gdprBezi) throw new Error('Mazání už právě probíhá.');
    gdprBezi = true;
    try {
        const v = await gdpr.provedMazani({ dbQuery, dni: gdpr.uchovavatDni(ENV), casText: mistniCasText, slozkaPodpisu: CONFIG.SIGNATURES_DIR });
        v.duvod = duvod;
        emaily.ulozStav({ gdpr: v });
        console.log('gdpr: smazano ' + v.navstev + ' navstev, ' + v.osob + ' osob a ' + v.souboru + ' souboru starsich nez ' + v.hranice + ' (' + duvod + ')');
        return v;
    } finally { gdprBezi = false; }
}
async function denniGdpr() {
    if (!gdpr.autoMazaniZapnuto(ENV) || !databazePripravena) return;
    const ted = new Date();
    const dnes = datumText(ted);
    const posledni = emaily.ctiStav().gdpr;
    if (posledni && posledni.cas && datumText(new Date(posledni.cas)) === dnes) return;
    try { await spustGdprMazani('automaticky'); }
    catch (e) { console.warn('gdpr: automaticke mazani selhalo: ' + e.message); }
}
setTimeout(() => denniGdpr(), 60 * 1000).unref();
setInterval(() => denniGdpr(), 60 * 60 * 1000).unref();

app.get('/api/admin/gdpr', async (req, res) => {
    if (!jeAdmin(req, res)) return;
    res.json(await stavGdpr());
});

app.post('/api/admin/gdpr-mazani', rateLimit(5), express.json(), async (req, res) => {
    if (!jeAdmin(req, res)) return;
    if (req.body.potvrzeni !== true) return res.status(400).json({ error: 'Mazání je potřeba potvrdit.' });
    try { res.json({ success: true, ...(await spustGdprMazani('ručně ve správě')) }); }
    catch (e) { console.error(e); res.status(e.message === 'Mazání už právě probíhá.' ? 409 : 500).json({ error: e.message === 'Mazání už právě probíhá.' ? e.message : 'Chyba databáze' }); }
});

app.get('/api/admin/kiosek-nastaveni', (req, res) => {
    if (!jeAdmin(req, res)) return;
    res.json({
        ...nastaveniKiosku(),
        rezimHostitel: rezimKiosku('KIOSEK_HOSTITEL'), rezimUcel: rezimKiosku('KIOSEK_UCEL'),
        hostiteleZapnuti: hostiteleZapnuti(), duvodVypnuti: hostiteleZapnuti() ? null : duvodVypnutiHostitelu(),
        lzeUpravit: lzeZapsatKonfiguraci()
    });
});

app.post('/api/admin/nastaveni-kiosku', rateLimit(20), express.json(), (req, res) => {
    if (!jeAdmin(req, res)) return;
    const b = req.body || {};
    const zmeny = {};
    for (const [k, klic] of [['hostitel', 'KIOSEK_HOSTITEL'], ['ucel', 'KIOSEK_UCEL']]) {
        if (b[k] === undefined) continue;
        if (!hostiteleModul.REZIMY.includes(b[k])) return res.status(400).json({ error: 'Neplatná volba pro ' + (k === 'ucel' ? 'účel návštěvy' : 'hostitele') + '.' });
        zmeny[klic] = b[k];
    }
    if (typeof b.stitek === 'boolean') zmeny.KIOSEK_STITEK = b.stitek ? '1' : '0';
    if (b.uchovavatDni !== undefined) {
        const n = Math.round(Number(b.uchovavatDni));
        if (!Number.isFinite(n) || n < 30 || n > 3650) return res.status(400).json({ error: 'Lhůta uchování musí být 30 až 3 650 dní.' });
        zmeny.GDPR_UCHOVAVAT_DNI = String(n);
    }
    if (typeof b.automaticky === 'boolean') {
        zmeny.GDPR_AUTOMATICKY = b.automaticky ? '1' : '0';
        if (b.automaticky && !zmeny.GDPR_UCHOVAVAT_DNI && !String(ENV.GDPR_UCHOVAVAT_DNI || '').trim()) zmeny.GDPR_UCHOVAVAT_DNI = String(gdpr.uchovavatDni(ENV));
    }
    let text = null;
    if (b.gdprText !== undefined) {
        text = String(b.gdprText || '').replace(/\r\n/g, '\n').trim();
        if (text.length > 20000) return res.status(400).json({ error: 'Text souhlasu je příliš dlouhý (nejvýše 20 000 znaků).' });
        if (text === gdpr.VYCHOZI_TEXT.trim()) text = '';
    }
    try {
        if (Object.keys(zmeny).length) zapisDoKonfigurace(zmeny);
        if (text !== null) gdpr.ulozText(ENV_PATH, text);
    } catch (e) { return res.status(500).json({ error: 'Nastavení se nepodařilo uložit – konfigurační soubor není zapisovatelný.' }); }
    console.log('sprava: nastaveni kiosku zmeneno');
    res.json({ success: true, nastaveni: nastaveniKiosku() });
});

async function exportOsoby(id) {
    const [o] = await dbQuery('SELECT id, jmeno, email, telefon, spolecnost, vytvoreno, podpis_base64, CASE WHEN fss_encrypted IS NOT NULL THEN 1 ELSE 0 END AS ma_fss FROM navstevnici WHERE id = ?', [id]);
    if (!o) return null;
    const hs = sqlHostitel();
    const navstevy = await dbQuery(
        `SELECT d.id, d.stav, d.cas_prichodu, d.cas_odchodu,
                CASE WHEN d.podpis_vstup_base64 IS NOT NULL THEN 1 ELSE 0 END AS ma_podpis,
                CASE WHEN d.fss_encrypted IS NOT NULL THEN 1 ELSE 0 END AS ma_fss${hs.sloupce}
         FROM dochazka d${hs.join} WHERE d.navstevnik_id = ? ORDER BY d.cas_prichodu ASC`, [id]);
    return {
        vytvoreno: mistniCasText(new Date()),
        spravce: nazevFirmy() || null,
        osoba: {
            id: Number(o.id), jmeno: o.jmeno, email: o.email, telefon: o.telefon || null, spolecnost: o.spolecnost || null,
            registrace: casNaText(o.vytvoreno), podpis: o.podpis_base64 || null, sifrovanyZaznamPodpisu: !!Number(o.ma_fss)
        },
        navstevy: navstevy.map(n => ({
            id: Number(n.id), prichod: casNaText(n.cas_prichodu), odchod: casNaText(n.cas_odchodu),
            stav: n.stav === 'Uvnitr' ? 'v budově' : 'odešel/a', hostitel: n.hostitel_jmeno || null, ucel: n.ucel || null,
            podpis: !!Number(n.ma_podpis), sifrovanyZaznamPodpisu: !!Number(n.ma_fss)
        })),
        lhutaUchovaniDni: gdpr.uchovavatDni(ENV)
    };
}

app.get('/api/admin/osoba/:id/export', rateLimit(20), async (req, res) => {
    if (!jeAdmin(req, res)) return;
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'Neplatné ID osoby.' });
    try {
        const d = await exportOsoby(id);
        if (!d) return res.status(404).json({ error: 'Osoba nebyla nalezena. Mohla být mezitím smazána.' });
        const jmenoSouboru = 'osobni_udaje_' + id + '_' + datumText(new Date());
        console.log('sprava: export osobnich udaju osoby #' + id);
        if (req.query.format === 'csv') {
            const r = [['Údaj', 'Hodnota'].map(csvPole).join(';')];
            for (const [k, v] of [['ID', d.osoba.id], ['Jméno', d.osoba.jmeno], ['E-mail', d.osoba.email], ['Telefon', d.osoba.telefon], ['Společnost', d.osoba.spolecnost], ['Registrace', csvCas(d.osoba.registrace)], ['Podpis uložen', d.osoba.podpis ? 'ano' : 'ne'], ['Správce', d.spravce], ['Lhůta uchování (dní)', d.lhutaUchovaniDni], ['Export vytvořen', csvCas(d.vytvoreno)]]) r.push([k, v].map(csvPole).join(';'));
            r.push('');
            r.push(['ID návštěvy', 'Příchod', 'Odchod', 'Stav', 'Hostitel', 'Účel návštěvy', 'Podpis'].map(csvPole).join(';'));
            for (const n of d.navstevy) r.push([n.id, csvCas(n.prichod), csvCas(n.odchod), n.stav, n.hostitel, n.ucel, n.podpis ? 'ano' : 'ne'].map(csvPole).join(';'));
            res.setHeader('Content-Type', 'text/csv; charset=utf-8');
            res.setHeader('Content-Disposition', `attachment; filename="${jmenoSouboru}.csv"`);
            return res.send('﻿' + r.join('\r\n') + '\r\n');
        }
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.setHeader('Content-Disposition', `attachment; filename="${jmenoSouboru}.json"`);
        res.send(JSON.stringify(d, null, 2));
    } catch (e) { console.error(e); res.status(500).json({ error: 'Chyba databáze' }); }
});

app.post('/api/admin/osoba/:id/vymaz', rateLimit(20), express.json(), async (req, res) => {
    if (!jeAdmin(req, res)) return;
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'Neplatné ID osoby.' });
    try {
        const [o] = await dbQuery('SELECT id FROM navstevnici WHERE id = ?', [id]);
        if (!o) return res.status(404).json({ error: 'Osoba nebyla nalezena. Mohla být mezitím smazána.' });
        const d = await dbQuery('DELETE FROM dochazka WHERE navstevnik_id = ?', [id]);
        await dbQuery('DELETE FROM navstevnici WHERE id = ?', [id]);
        const souboru = gdpr.smazSouboryOsoby(CONFIG.SIGNATURES_DIR, id);
        cekajiciNavstevy.delete(id);
        console.log('gdpr: vymaz osoby #' + id + ' (navstev ' + Number(d.affectedRows || 0) + ', souboru ' + souboru + ')');
        res.json({ success: true, navstev: Number(d.affectedRows || 0), souboru });
    } catch (e) { console.error(e); res.status(500).json({ error: 'Chyba databáze' }); }
});

app.post('/api/admin/nastaveni-ip', express.json(), (req, res) => {
    if (!jeAdmin(req, res)) return;
    const vstup = Array.isArray(req.body.seznam) ? req.body.seznam : String(req.body.seznam || '').split(/[\s,;]+/);
    const seznam = [...new Set(vstup.map(s => String(s).trim()).filter(Boolean))];
    const ipv4 = /^(\d{1,3}|\*)(\.(\d{1,3}|\*)){3}$/;
    const ipv6 = /^[0-9a-f:]{2,39}$/i;
    const spatne = seznam.filter(s => !(ipv4.test(s) && s.split('.').every(c => c === '*' || Number(c) <= 255)) && !(ipv6.test(s) && s.includes(':')));
    if (spatne.length) return res.status(400).json({ error: 'Neplatná adresa: ' + spatne.slice(0, 3).join(', ') + '. Použijte např. 192.168.1.20 nebo 192.168.1.*.' });
    if (seznam.length > 100) return res.status(400).json({ error: 'Seznam je příliš dlouhý (nejvýše 100 položek).' });
    const puvodni = ENV.ADMIN_POVOLENE_IP;
    ENV.ADMIN_POVOLENE_IP = seznam.join(',');
    const zustanePristup = jeIpPovolena(req.ip);
    ENV.ADMIN_POVOLENE_IP = puvodni;
    if (!zustanePristup) {
        return res.status(400).json({ error: 'Vaše adresa ' + String(req.ip || '').replace(/^::ffff:/, '') + ' by ztratila přístup ke správě. Přidejte ji prosím do seznamu.' });
    }
    try { zapisDoKonfigurace({ ADMIN_POVOLENE_IP: seznam.join(',') }); }
    catch (e) { return res.status(500).json({ error: 'Nastavení se nepodařilo uložit – konfigurační soubor není zapisovatelný.' }); }
    console.log('sprava: povolene IP zmeneny (' + (seznam.length || 'bez omezeni') + ')');
    res.json({ success: true, povoleneIp: seznam });
});

app.post('/api/admin/odhlasit', (req, res) => {
    const t = req.headers['x-admin-token'];
    if (t) adminTokeny.delete(String(t));
    res.json({ success: true });
});

async function exportMssql(req, res) {
    try {
        console.log('Spouštím export dat (MSSQL)...');
        const p = await mssqlSpojeni();
        let sql = `-- GuestBook – export dat (Microsoft SQL Server)\n-- Datum: ${new Date().toISOString()}\n-- Databáze: ${CONFIG.DB.database}\n-- Exportují se jen tabulky GuestBooku (schéma se nemění, jen data)\n-- =====================================================\n\n`;

        for (const t of seznamPovolenychTabulek()) {
            let popis;
            try { popis = (await p.request().input('t0', mssqlLib.NVarChar, t.nazev).query(MSSQL_POPIS_TABULKY)).recordset; }
            catch (e) { sql += `-- Tabulka: ${t.nazev} – přeskočena (${e.message})\n\n`; continue; }
            if (!popis.length) { sql += `-- Tabulka: ${t.nazev} – v databázi nenalezena\n\n`; continue; }

            const rows = (await p.request().query(`SELECT * FROM [dbo].[${t.nazev}]`)).recordset;
            sql += `-- Tabulka: ${t.popisek} (${t.nazev}), ${rows.length} záznamů\n`;
            if (rows.length) {
                const sloupce = Object.keys(rows[0]);
                const columns = sloupce.map(c => `[${c}]`).join(', ');
                const BATCH = 100;
                for (let i = 0; i < rows.length; i += BATCH) {
                    const batch = rows.slice(i, i + BATCH);
                    const values = batch.map(row => {
                        const vals = sloupce.map(c => {
                            const v = row[c];
                            if (v === null || v === undefined) return 'NULL';
                            if (typeof v === 'number') return v;
                            if (typeof v === 'boolean') return v ? '1' : '0';
                            if (v instanceof Date) return `'${v.toISOString().slice(0, 19).replace('T', ' ')}'`;
                            return `N'${String(v).replace(/'/g, "''")}'`;
                        }).join(', ');
                        return `(${vals})`;
                    }).join(',\n  ');
                    sql += `INSERT INTO [dbo].[${t.nazev}] (${columns}) VALUES\n  ${values};\n`;
                }
            }
            sql += '\n';
        }

        const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
        res.setHeader('Content-Type', 'application/sql');
        res.setHeader('Content-Disposition', `attachment; filename="guestbook_zaloha_${timestamp}.sql"`);
        res.send(sql);
        console.log('Export dat hotov');
    } catch (e) {
        console.error('Chyba exportu:', e);
        res.status(500).json({ error: 'Export selhal: ' + e.message });
    }
}

function exportSqlite(req, res) {
    try {
        const sql = vestavena.exportSql();
        const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
        res.setHeader('Content-Type', 'application/sql; charset=utf-8');
        res.setHeader('Content-Disposition', `attachment; filename="guestbook_zaloha_${timestamp}.sql"`);
        res.send(sql);
        console.log('export vestavene databaze hotov');
    } catch (e) {
        console.error('Chyba exportu:', e);
        res.status(500).json({ error: 'Export selhal: ' + e.message });
    }
}

app.get('/api/export-db', rateLimit(5), async (req, res) => {
    if (DB_TYP === 'mssql') return exportMssql(req, res);
    if (DB_TYP === 'sqlite') return exportSqlite(req, res);
    try {
        console.log('Spouštím export databáze...');
        const conn = await pool.getConnection();
        let sql = `-- GuestBook – export databáze\n-- Datum: ${new Date().toISOString()}\n-- Databáze: ${CONFIG.DB.database}\n-- =====================================================\n\n`;
        sql += `USE \`${CONFIG.DB.database}\`;\n\nSET NAMES utf8mb4;\nSET time_zone = '+00:00';\n\n`;

        const [tables] = await conn.execute(`SHOW TABLES`);
        const tableKey = `Tables_in_${CONFIG.DB.database}`;

        for (const tableRow of tables) {
            const tableName = tableRow[tableKey];
            const [[createRow]] = await conn.execute(`SHOW CREATE TABLE \`${tableName}\``);
            sql += `-- Tabulka: ${tableName}\nDROP TABLE IF EXISTS \`${tableName}\`;\n` + createRow['Create Table'] + ';\n\n';

            const [rows] = await conn.execute(`SELECT * FROM \`${tableName}\``);
            if (rows.length > 0) {
                const BATCH = 100;
                for (let i = 0; i < rows.length; i += BATCH) {
                    const batch = rows.slice(i, i + BATCH);
                    const columns = Object.keys(batch[0]).map(c => `\`${c}\``).join(', ');
                    const values = batch.map(row => {
                        const vals = Object.values(row).map(v => {
                            if (v === null) return 'NULL';
                            if (typeof v === 'number') return v;
                            if (v instanceof Date) return `'${v.toISOString().slice(0, 19).replace('T', ' ')}'`;
                            const str = String(v).replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/\n/g, '\\n').replace(/\r/g, '\\r');
                            return `'${str}'`;
                        }).join(', ');
                        return `(${vals})`;
                    }).join(',\n  ');
                    sql += `INSERT INTO \`${tableName}\` (${columns}) VALUES\n  ${values};\n`;
                }
                sql += '\n';
            }
        }
        conn.release();

        const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
        res.setHeader('Content-Type', 'application/sql');
        res.setHeader('Content-Disposition', `attachment; filename="guestbook_zaloha_${timestamp}.sql"`);
        res.send(sql);
        console.log('Export hotov');
    } catch (e) {
        console.error('Chyba exportu:', e);
        res.status(500).json({ error: 'Export selhal: ' + e.message });
    }
});

app.get('/health', (req, res) => res.json({ status: 'ok' }));

if ((ENV.ADMIN_ENABLED || '1') !== '0') pripravAdminPanel();
nactiRotaciZDisku();                 
aktualniAdminPath = novaAdminCesta(); 

const server = app.listen(CONFIG.PORT, CONFIG.HOST, async () => {
    console.log(`server bezi na http://${CONFIG.HOST}:${CONFIG.PORT}`);
    console.log(`konfigurace: ${ENV_PATH} | API klic zacina na ${CONFIG.API_KEY.slice(0, 6)}…`);
    if (CONFIG.HOST === '127.0.0.1') {
        console.log('server je jen pro localhost. Pro pristup ze site nastavte v .env HOST=0.0.0.0');
    } else {
        console.log(`server je dostupny ze site na http://${serverIP()}:${CONFIG.PORT}` + (LAN_ONLY ? ' (jen privatni sit)' : ''));
    }
    oznamAdminCestu('po startu');
    spustRotaci();
    try { await pripravDatabazi(); }
    catch (e) { console.error('databaze nejede:', e.message); }
});

let spravaServer = null;
if ((ENV.ADMIN_ENABLED || '1') !== '0') {
    spravaServer = app.listen(CONFIG.ADMIN_PORT, CONFIG.HOST, () => {
        console.log(`sprava bezi na portu ${CONFIG.ADMIN_PORT} (cesta se meni rotaci, aktualni: ${aktualniAdminPath})`);
    });
    spravaServer.on('error', e => console.error('port spravy ' + CONFIG.ADMIN_PORT + ' se nepodarilo otevrit:', e.message));
}

function ukonci() { if (spravaServer) try { spravaServer.close(); } catch (e) {} server.close(() => { pool.end(); process.exit(0); }); }
process.on('SIGTERM', ukonci);
process.on('SIGINT', ukonci);