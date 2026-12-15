const fs = require('fs');
const path = require('path');

const MIGRACE = [
    {
        verze: 1,
        popis: 'Základní schéma',
        sql: `
CREATE TABLE IF NOT EXISTS navstevnici (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    jmeno VARCHAR(255) NOT NULL,
    email VARCHAR(255) NOT NULL,
    telefon VARCHAR(30) DEFAULT NULL,
    spolecnost VARCHAR(255) DEFAULT NULL,
    podpis_base64 LONGTEXT DEFAULT NULL,
    fss_encrypted LONGTEXT DEFAULT NULL,
    vytvoreno DATETIME DEFAULT (datetime('now', 'localtime'))
);
CREATE INDEX IF NOT EXISTS idx_navstevnici_jmeno ON navstevnici (jmeno);
CREATE INDEX IF NOT EXISTS idx_navstevnici_email ON navstevnici (email);
CREATE TABLE IF NOT EXISTS dochazka (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    navstevnik_id INTEGER NOT NULL REFERENCES navstevnici (id) ON DELETE CASCADE ON UPDATE CASCADE,
    stav VARCHAR(10) NOT NULL DEFAULT 'Uvnitr' CHECK (stav IN ('Uvnitr', 'Odesel')),
    cas_prichodu DATETIME DEFAULT NULL,
    cas_odchodu DATETIME DEFAULT NULL,
    podpis_vstup_base64 LONGTEXT DEFAULT NULL,
    fss_encrypted LONGTEXT DEFAULT NULL
);
CREATE INDEX IF NOT EXISTS idx_dochazka_navstevnik ON dochazka (navstevnik_id);
CREATE INDEX IF NOT EXISTS idx_dochazka_stav ON dochazka (stav);
CREATE INDEX IF NOT EXISTS idx_dochazka_prichod ON dochazka (cas_prichodu);
CREATE TABLE IF NOT EXISTS pravidla (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    obsah LONGTEXT NOT NULL,
    poradi INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS idx_pravidla_poradi ON pravidla (poradi);`
    },
    {
        verze: 2,
        popis: 'Hostitelé a účel návštěvy',
        sql: `
CREATE TABLE IF NOT EXISTS hostitele (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    jmeno VARCHAR(160) NOT NULL,
    email VARCHAR(255) DEFAULT NULL,
    oddeleni VARCHAR(160) DEFAULT NULL,
    telefon VARCHAR(40) DEFAULT NULL,
    aktivni TINYINT NOT NULL DEFAULT 1,
    vytvoreno DATETIME DEFAULT (datetime('now', 'localtime'))
);
CREATE INDEX IF NOT EXISTS idx_hostitele_aktivni ON hostitele (aktivni);
CREATE INDEX IF NOT EXISTS idx_hostitele_jmeno ON hostitele (jmeno);
ALTER TABLE dochazka ADD COLUMN hostitel_id INTEGER DEFAULT NULL REFERENCES hostitele (id) ON DELETE SET NULL;
ALTER TABLE dochazka ADD COLUMN ucel VARCHAR(120) DEFAULT NULL;
CREATE INDEX IF NOT EXISTS idx_dochazka_hostitel ON dochazka (hostitel_id);`
    }
];
const CILOVA_VERZE = MIGRACE[MIGRACE.length - 1].verze;

const JEDNOTKY = { DAY: 'days', HOUR: 'hours', MINUTE: 'minutes', SECOND: 'seconds', MONTH: 'months', YEAR: 'years' };
const FORMATY = { '%d': '%d', '%m': '%m', '%Y': '%Y', '%y': '%Y', '%H': '%H', '%i': '%M', '%s': '%S', '%S': '%S', '%T': '%H:%M:%S' };

function prelozFormat(f) {
    return f.replace(/%[a-zA-Z]/g, m => FORMATY[m] || m);
}

function prelozSql(sql) {
    let s = String(sql);
    s = s.replace(/`([^`]+)`/g, '"$1"');
    s = s.replace(/\bINT(EGER)?\s+(NOT NULL\s+)?AUTO_INCREMENT\s+PRIMARY KEY\b/gi, 'INTEGER PRIMARY KEY AUTOINCREMENT');
    s = s.replace(/\bINSERT\s+IGNORE\b/gi, 'INSERT OR IGNORE');
    s = s.replace(/\bON DUPLICATE KEY UPDATE\b([\s\S]*)$/i, (m, zbytek) => 'ON CONFLICT DO UPDATE SET' + zbytek.replace(/\bVALUES\(\s*"?(\w+)"?\s*\)/gi, 'excluded.$1'));
    s = s.replace(/\bDATE_(SUB|ADD)\(\s*(NOW\(\)|CURDATE\(\)|[\w."]+)\s*,\s*INTERVAL\s+(\d+|\?)\s+(DAY|HOUR|MINUTE|SECOND|MONTH|YEAR)\s*\)/gi, (m, smer, vyraz, n, jednotka) => {
        const zaklad = /^NOW\(\)$/i.test(vyraz) ? "'now', 'localtime'" : /^CURDATE\(\)$/i.test(vyraz) ? "date('now', 'localtime')" : vyraz;
        const znamenko = smer.toUpperCase() === 'SUB' ? '-' : '+';
        const posun = n === '?' ? `'${znamenko}' || ? || ' ${JEDNOTKY[jednotka.toUpperCase()]}'` : `'${znamenko}${n} ${JEDNOTKY[jednotka.toUpperCase()]}'`;
        return `datetime(${zaklad}, ${posun})`;
    });
    s = s.replace(/\bNOW\(\)/gi, "datetime('now', 'localtime')");
    s = s.replace(/\bCURDATE\(\)/gi, "date('now', 'localtime')");
    s = s.replace(/\bDATE_FORMAT\(([^,]+),\s*'([^']*)'\)/gi, (m, vyraz, f) => `strftime('${prelozFormat(f)}', ${vyraz})`);
    return s;
}

function bezDiakritiky(s) {
    return String(s).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
}

const likeCache = new Map();
function likeRegex(vzor, unik) {
    const klic = vzor + '\u0000' + (unik || '');
    let re = likeCache.get(klic);
    if (re) return re;
    let out = '';
    const znaky = [...bezDiakritiky(vzor)];
    for (let i = 0; i < znaky.length; i++) {
        const z = znaky[i];
        if (unik && z === unik && i + 1 < znaky.length) { out += znaky[++i].replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); continue; }
        if (z === '%') out += '[\\s\\S]*';
        else if (z === '_') out += '[\\s\\S]';
        else out += z.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    }
    re = new RegExp('^' + out + '$', 'u');
    if (likeCache.size > 500) likeCache.clear();
    likeCache.set(klic, re);
    return re;
}

function normalizujParametr(v) {
    if (v === undefined || v === null) return null;
    if (typeof v === 'boolean') return v ? 1 : 0;
    if (typeof v === 'number') return Number.isFinite(v) ? v : null;
    if (typeof v === 'bigint' || typeof v === 'string') return v;
    if (v instanceof Date) {
        if (isNaN(v.getTime())) return null;
        const d = n => String(n).padStart(2, '0');
        return v.getFullYear() + '-' + d(v.getMonth() + 1) + '-' + d(v.getDate()) + ' ' + d(v.getHours()) + ':' + d(v.getMinutes()) + ':' + d(v.getSeconds());
    }
    if (v instanceof Uint8Array) return v;
    return JSON.stringify(v);
}

function sqlHodnota(v) {
    if (v === null || v === undefined) return 'NULL';
    if (typeof v === 'number' || typeof v === 'bigint') return String(v);
    if (v instanceof Uint8Array) return "X'" + Buffer.from(v).toString('hex') + "'";
    return "'" + String(v).replace(/'/g, "''") + "'";
}

function citujIdentifikator(n) {
    return '"' + String(n).replace(/"/g, '""') + '"';
}

class VestavenaDatabaze {
    constructor(soubor, log = console) {
        this.soubor = soubor;
        this.log = log;
        this.db = null;
        this.chyba = null;
        this.statementy = new Map();
    }

    otevri() {
        if (this.db) return this.db;
        let DatabaseSync;
        try { ({ DatabaseSync } = require('node:sqlite')); }
        catch (e) {
            this.chyba = 'Vestavěná databáze vyžaduje novější běhové prostředí (Node.js 22.13 nebo novější).';
            throw new Error(this.chyba);
        }
        fs.mkdirSync(path.dirname(this.soubor), { recursive: true });
        const novy = !fs.existsSync(this.soubor) || fs.statSync(this.soubor).size === 0;
        const db = new DatabaseSync(this.soubor);
        try {
            db.exec('PRAGMA busy_timeout = 5000');
            db.exec('PRAGMA journal_mode = WAL');
            db.exec('PRAGMA synchronous = NORMAL');
            db.exec('PRAGMA foreign_keys = ON');
            this.registrujFunkce(db);
        } catch (e) { try { db.close(); } catch (e2) {} throw e; }
        this.db = db;
        this.migruj(novy);
        this.chyba = null;
        return db;
    }

    registrujFunkce(db) {
        const f = { deterministic: true };
        db.function('lower', f, v => v === null ? null : String(v).toLowerCase());
        db.function('upper', f, v => v === null ? null : String(v).toUpperCase());
        db.function('like', f, (vzor, text) => (vzor === null || text === null) ? null : (likeRegex(String(vzor)).test(bezDiakritiky(text)) ? 1 : 0));
        db.function('like', f, (vzor, text, unik) => (vzor === null || text === null) ? null : (likeRegex(String(vzor), unik == null ? '' : String(unik)).test(bezDiakritiky(text)) ? 1 : 0));
        db.function('concat', { deterministic: true, varargs: true }, (...a) => a.map(x => x === null ? '' : String(x)).join(''));
    }

    verze() {
        return Number(this.otevri().prepare('PRAGMA user_version').get().user_version) || 0;
    }

    migruj(novy) {
        const db = this.db;
        const puvodni = Number(db.prepare('PRAGMA user_version').get().user_version) || 0;
        if (puvodni >= CILOVA_VERZE) return;
        if (!novy && puvodni > 0) {
            try {
                const cil = this.soubor.replace(/\.db$/i, '') + '.pred-migraci-v' + puvodni + '.db';
                if (!fs.existsSync(cil)) db.exec('VACUUM INTO ' + sqlHodnota(cil));
            } catch (e) { this.log.warn('zaloha pred migraci se nepodarila: ' + e.message); }
        }
        for (const m of MIGRACE) {
            if (m.verze <= puvodni) continue;
            db.exec('BEGIN IMMEDIATE');
            try {
                for (const prikaz of m.sql.split(/;\s*\n/).map(x => x.trim()).filter(Boolean)) {
                    try { db.exec(prikaz); }
                    catch (e) {
                        if (/duplicate column name/i.test(e.message)) continue;
                        throw e;
                    }
                }
                db.exec('PRAGMA user_version = ' + m.verze);
                db.exec('COMMIT');
                this.log.log('vestavena databaze: migrace v' + m.verze + ' (' + m.popis + ') hotova');
            } catch (e) {
                try { db.exec('ROLLBACK'); } catch (e2) {}
                throw new Error('Migrace databáze v' + m.verze + ' selhala: ' + e.message);
            }
        }
    }

    pripravene(sql) {
        let st = this.statementy.get(sql);
        if (!st) {
            st = this.otevri().prepare(sql);
            if (this.statementy.size > 300) this.statementy.clear();
            this.statementy.set(sql, st);
        }
        return st;
    }

    dotaz(sql, params = []) {
        const s = prelozSql(sql);
        const st = this.pripravene(s);
        const p = params.map(normalizujParametr);
        if (/^\s*(SELECT|PRAGMA|WITH|EXPLAIN)\b/i.test(s) || /\bRETURNING\b/i.test(s)) return st.all(...p);
        const r = st.run(...p);
        return { insertId: Number(r.lastInsertRowid), affectedRows: Number(r.changes) };
    }

    dotazId(sql, params = []) {
        if (sql === 'SHOW TABLES') {
            return this.dotaz("SELECT name AS TABLE_NAME FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\' ORDER BY name");
        }
        if (sql === 'DESCRIBE ??') {
            const tab = String(params[0]);
            return this.otevri().prepare('PRAGMA table_info(' + citujIdentifikator(tab) + ')').all()
                .map(r => ({ Field: r.name, Type: r.type || 'TEXT', Key: r.pk ? 'PRI' : '' }));
        }
        const hodnoty = [];
        const kopie = params.slice();
        const s = sql.replace(/\?\?|\?/g, m => {
            const v = kopie.shift();
            if (m === '??') return citujIdentifikator(v);
            hodnoty.push(v);
            return '?';
        });
        return this.dotaz(s, hodnoty);
    }

    transakce(fn) {
        const db = this.otevri();
        db.exec('BEGIN IMMEDIATE');
        try { const v = fn(); db.exec('COMMIT'); return v; }
        catch (e) { try { db.exec('ROLLBACK'); } catch (e2) {} throw e; }
    }

    zalohujDoSouboru(cil) {
        const db = this.otevri();
        try { fs.unlinkSync(cil); } catch (e) {}
        db.exec('VACUUM INTO ' + sqlHodnota(cil));
        return cil;
    }

    exportSql() {
        const db = this.otevri();
        const radky = [];
        radky.push('-- GuestBook – export vestavěné databáze (SQLite)');
        radky.push('-- Datum: ' + new Date().toISOString());
        radky.push('-- Verze schématu: ' + this.verze());
        radky.push('-- Obnovení: sqlite3 guestbook.db < tento_soubor.sql');
        radky.push('-- =====================================================', '');
        radky.push('PRAGMA foreign_keys = OFF;', 'BEGIN TRANSACTION;', '');
        const objekty = db.prepare("SELECT type, name, tbl_name, sql FROM sqlite_master WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\' ORDER BY CASE type WHEN 'table' THEN 0 ELSE 1 END, name").all();
        for (const o of objekty.filter(x => x.type === 'table')) {
            radky.push('-- Tabulka: ' + o.name);
            radky.push('DROP TABLE IF EXISTS ' + citujIdentifikator(o.name) + ';');
            radky.push(o.sql + ';');
            const st = db.prepare('SELECT * FROM ' + citujIdentifikator(o.name));
            let sloupce = null;
            for (const r of st.iterate()) {
                if (!sloupce) sloupce = Object.keys(r);
                radky.push('INSERT INTO ' + citujIdentifikator(o.name) + ' (' + sloupce.map(citujIdentifikator).join(', ') + ') VALUES (' + sloupce.map(k => sqlHodnota(r[k])).join(', ') + ');');
            }
            radky.push('');
        }
        for (const o of objekty.filter(x => x.type !== 'table')) radky.push(o.sql.replace(/^CREATE (UNIQUE )?INDEX (?!IF NOT EXISTS)/i, 'CREATE $1INDEX IF NOT EXISTS ') + ';');
        radky.push('', 'PRAGMA user_version = ' + this.verze() + ';', 'COMMIT;', 'PRAGMA foreign_keys = ON;', '');
        return radky.join('\n');
    }

    informace() {
        let velikost = null;
        try {
            velikost = fs.statSync(this.soubor).size;
            try { velikost += fs.statSync(this.soubor + '-wal').size; } catch (e) {}
        } catch (e) {}
        return { soubor: this.soubor, velikost, verze: this.db ? this.verze() : null, cilovaVerze: CILOVA_VERZE };
    }

    checkpoint() {
        if (!this.db) return;
        try { this.db.exec('PRAGMA wal_checkpoint(TRUNCATE)'); } catch (e) {}
    }

    zavri() {
        if (!this.db) return;
        this.checkpoint();
        try { this.db.close(); } catch (e) {}
        this.db = null;
        this.statementy.clear();
    }
}

module.exports = { VestavenaDatabaze, prelozSql, CILOVA_VERZE, MIGRACE };
