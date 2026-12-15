const REZIMY = ['vypnuto', 'volitelny', 'povinny'];

function text(v, max) {
    if (v === null || v === undefined) return '';
    return String(v).replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}

function platnyEmail(e) {
    return /^[^\s@<>()",;:]+@[^\s@<>()",;:]+\.[^\s@<>()",;:]{2,}$/.test(e) && e.length <= 254;
}

function overHostitele(b) {
    const h = {
        jmeno: text(b.jmeno, 160),
        email: text(b.email, 254).toLowerCase(),
        oddeleni: text(b.oddeleni, 160),
        telefon: text(b.telefon, 40)
    };
    if (h.jmeno.length < 2) return { chyba: 'Vyplňte jméno hostitele.' };
    if (h.email && !platnyEmail(h.email)) return { chyba: 'E-mailová adresa „' + h.email + '“ nemá platný tvar.' };
    if (h.telefon && !/^[+0-9 ()\/-]{3,40}$/.test(h.telefon)) return { chyba: 'Telefon smí obsahovat jen číslice, mezery a znaky + ( ) - /.' };
    return { h };
}

function rozdelCsvRadek(radek, oddelovac) {
    const out = [];
    let pole = '', uvozovky = false;
    for (let i = 0; i < radek.length; i++) {
        const z = radek[i];
        if (uvozovky) {
            if (z === '"' && radek[i + 1] === '"') { pole += '"'; i++; }
            else if (z === '"') uvozovky = false;
            else pole += z;
        } else if (z === '"' && pole.trim() === '') { pole = ''; uvozovky = true; }
        else if (z === oddelovac) { out.push(pole); pole = ''; }
        else pole += z;
    }
    out.push(pole);
    return out.map(p => p.trim());
}

function bezDiakritiky(s) {
    return String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();
}

function rozeberCsv(obsah) {
    const radky = String(obsah || '').replace(/^﻿/, '').split(/\r?\n/).filter(r => r.trim());
    if (!radky.length) return { zaznamy: [], chyba: 'Soubor je prázdný.' };
    const prvni = radky[0];
    const oddelovac = [';', '\t', ','].map(o => [o, prvni.split(o).length]).sort((a, b) => b[1] - a[1])[0][0];
    const hlavicka = rozdelCsvRadek(prvni, oddelovac).map(bezDiakritiky);
    const najdi = vzory => hlavicka.findIndex(h => vzory.some(v => h === v || h.startsWith(v)));
    let mapa = { jmeno: najdi(['jmeno', 'name', 'hostitel', 'cele jmeno', 'zamestnanec']), email: najdi(['e-mail', 'email', 'mail']), oddeleni: najdi(['oddeleni', 'department', 'utvar', 'odbor']), telefon: najdi(['telefon', 'phone', 'tel', 'mobil']) };
    let start = 1;
    if (mapa.jmeno === -1) {
        const vzorek = rozdelCsvRadek(prvni, oddelovac);
        mapa = { jmeno: 0, email: vzorek.findIndex(v => v.includes('@')), oddeleni: -1, telefon: -1 };
        if (mapa.email === -1) mapa.email = 1;
        mapa.oddeleni = [1, 2, 3].find(i => i !== mapa.email && i < vzorek.length) ?? -1;
        mapa.telefon = [2, 3].find(i => i !== mapa.email && i !== mapa.oddeleni && i < vzorek.length) ?? -1;
        start = 0;
    }
    const zaznamy = radky.slice(start).map((r, i) => {
        const p = rozdelCsvRadek(r, oddelovac);
        const vem = k => mapa[k] >= 0 ? (p[mapa[k]] || '') : '';
        return { radek: i + start + 1, jmeno: vem('jmeno'), email: vem('email'), oddeleni: vem('oddeleni'), telefon: vem('telefon') };
    });
    return { zaznamy, oddelovac };
}

function zaregistruj(app, ctx) {
    const { dbQuery, jeAdmin, rateLimit, express, zapnuto, duvodVypnuti, ENV } = ctx;
    const tridit = arr => arr.sort((a, b) => String(a.jmeno).localeCompare(String(b.jmeno), 'cs'));

    app.get('/api/hostitele', rateLimit(60), async (req, res) => {
        if (!zapnuto() || ctx.rezimKiosku('KIOSEK_HOSTITEL') === 'vypnuto') return res.json({ hostitele: [] });
        try {
            const rows = await dbQuery('SELECT id, jmeno, oddeleni FROM hostitele WHERE aktivni = 1');
            res.json({ hostitele: tridit(rows.map(r => ({ id: Number(r.id), jmeno: r.jmeno, oddeleni: r.oddeleni || '' }))) });
        } catch (e) { console.error('hostitele pro kiosek:', e.message); res.status(500).json({ error: 'Chyba databáze' }); }
    });

    app.get('/api/kiosek-nastaveni', rateLimit(60), (req, res) => {
        res.json(ctx.nastaveniKiosku());
    });

    app.get('/api/admin/hostitele', async (req, res) => {
        if (!jeAdmin(req, res)) return;
        if (!zapnuto()) return res.json({ zapnuto: false, duvod: duvodVypnuti(), hostitele: [] });
        try {
            const rows = await dbQuery('SELECT id, jmeno, email, oddeleni, telefon, aktivni, vytvoreno FROM hostitele');
            const souhrn = await dbQuery('SELECT hostitel_id, COUNT(*) AS pocet, MAX(cas_prichodu) AS posledni FROM dochazka WHERE hostitel_id IS NOT NULL GROUP BY hostitel_id');
            const mapa = new Map(souhrn.map(s => [Number(s.hostitel_id), s]));
            res.json({
                zapnuto: true,
                emailyHostitelum: ENV.EMAIL_HOSTITEL === '1',
                hostitele: tridit(rows.map(r => {
                    const s = mapa.get(Number(r.id)) || {};
                    return {
                        id: Number(r.id), jmeno: r.jmeno, email: r.email || '', oddeleni: r.oddeleni || '', telefon: r.telefon || '',
                        aktivni: !!Number(r.aktivni), vytvoreno: ctx.casNaText(r.vytvoreno),
                        navstev: Number(s.pocet || 0), posledni: ctx.casNaText(s.posledni)
                    };
                }))
            });
        } catch (e) { console.error(e); res.status(500).json({ error: 'Chyba databáze' }); }
    });

    app.post('/api/admin/hostitel', express.json({ limit: '20kb' }), async (req, res) => {
        if (!jeAdmin(req, res)) return;
        if (!zapnuto()) return res.status(409).json({ error: duvodVypnuti() });
        const v = overHostitele(req.body || {});
        if (v.chyba) return res.status(400).json({ error: v.chyba });
        const { h } = v;
        const id = Number(req.body.id);
        const aktivni = req.body.aktivni === false ? 0 : 1;
        try {
            if (h.email) {
                const shoda = await dbQuery('SELECT id FROM hostitele WHERE LOWER(email) = LOWER(?)', [h.email]);
                if (shoda.some(r => Number(r.id) !== id)) return res.status(409).json({ error: 'Hostitel s e-mailem ' + h.email + ' už v seznamu je.' });
            }
            if (Number.isInteger(id) && id > 0) {
                const r = await dbQuery('UPDATE hostitele SET jmeno = ?, email = ?, oddeleni = ?, telefon = ?, aktivni = ? WHERE id = ?', [h.jmeno, h.email || null, h.oddeleni || null, h.telefon || null, aktivni, id]);
                if (!Number(r.affectedRows)) return res.status(404).json({ error: 'Hostitel nebyl nalezen. Mohl být mezitím smazán.' });
                console.log('sprava: upraven hostitel #' + id);
                return res.json({ success: true, id });
            }
            const r = await dbQuery('INSERT INTO hostitele (jmeno, email, oddeleni, telefon, aktivni, vytvoreno) VALUES (?, ?, ?, ?, ?, NOW())', [h.jmeno, h.email || null, h.oddeleni || null, h.telefon || null, aktivni]);
            console.log('sprava: pridan hostitel #' + r.insertId);
            res.json({ success: true, id: Number(r.insertId) });
        } catch (e) { console.error(e); res.status(500).json({ error: 'Chyba databáze' }); }
    });

    app.post('/api/admin/hostitel-aktivni', express.json({ limit: '5kb' }), async (req, res) => {
        if (!jeAdmin(req, res)) return;
        if (!zapnuto()) return res.status(409).json({ error: duvodVypnuti() });
        const id = Number(req.body.id);
        if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'Neplatné ID hostitele.' });
        try {
            const r = await dbQuery('UPDATE hostitele SET aktivni = ? WHERE id = ?', [req.body.aktivni ? 1 : 0, id]);
            if (!Number(r.affectedRows)) return res.status(404).json({ error: 'Hostitel nebyl nalezen.' });
            res.json({ success: true });
        } catch (e) { console.error(e); res.status(500).json({ error: 'Chyba databáze' }); }
    });

    app.post('/api/admin/hostitel-smaz', express.json({ limit: '5kb' }), async (req, res) => {
        if (!jeAdmin(req, res)) return;
        if (!zapnuto()) return res.status(409).json({ error: duvodVypnuti() });
        const id = Number(req.body.id);
        if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'Neplatné ID hostitele.' });
        try {
            await dbQuery('UPDATE dochazka SET hostitel_id = NULL WHERE hostitel_id = ?', [id]);
            const r = await dbQuery('DELETE FROM hostitele WHERE id = ?', [id]);
            if (!Number(r.affectedRows)) return res.status(404).json({ error: 'Hostitel nebyl nalezen.' });
            console.log('sprava: smazan hostitel #' + id);
            res.json({ success: true });
        } catch (e) { console.error(e); res.status(500).json({ error: 'Chyba databáze' }); }
    });

    app.post('/api/admin/hostitele-import', rateLimit(10), express.json({ limit: '1mb' }), async (req, res) => {
        if (!jeAdmin(req, res)) return;
        if (!zapnuto()) return res.status(409).json({ error: duvodVypnuti() });
        const { zaznamy, chyba } = rozeberCsv(req.body.csv);
        if (chyba) return res.status(400).json({ error: chyba });
        if (zaznamy.length > 2000) return res.status(400).json({ error: 'Soubor má příliš mnoho řádků (nejvýše 2 000).' });
        const nanecisto = req.body.nanecisto === true;
        const vysledek = { pridano: 0, upraveno: 0, preskoceno: 0, chyby: [], nahled: [] };
        try {
            const stavajici = await dbQuery('SELECT id, email FROM hostitele');
            const podleEmailu = new Map(stavajici.filter(r => r.email).map(r => [String(r.email).toLowerCase(), Number(r.id)]));
            const videne = new Set();
            for (const z of zaznamy) {
                if (!z.jmeno && !z.email) { vysledek.preskoceno++; continue; }
                const v = overHostitele(z);
                if (v.chyba) { vysledek.chyby.push({ radek: z.radek, duvod: v.chyba }); continue; }
                const { h } = v;
                if (h.email && videne.has(h.email)) { vysledek.chyby.push({ radek: z.radek, duvod: 'E-mail ' + h.email + ' je v souboru vícekrát.' }); continue; }
                if (h.email) videne.add(h.email);
                const existujici = h.email ? podleEmailu.get(h.email) : null;
                if (vysledek.nahled.length < 8) vysledek.nahled.push({ ...h, akce: existujici ? 'upravit' : 'pridat' });
                if (existujici) {
                    if (!nanecisto) await dbQuery('UPDATE hostitele SET jmeno = ?, oddeleni = COALESCE(?, oddeleni), telefon = COALESCE(?, telefon), aktivni = 1 WHERE id = ?', [h.jmeno, h.oddeleni || null, h.telefon || null, existujici]);
                    vysledek.upraveno++;
                } else {
                    if (!nanecisto) await dbQuery('INSERT INTO hostitele (jmeno, email, oddeleni, telefon, aktivni, vytvoreno) VALUES (?, ?, ?, ?, 1, NOW())', [h.jmeno, h.email || null, h.oddeleni || null, h.telefon || null]);
                    vysledek.pridano++;
                }
            }
            vysledek.chyby = vysledek.chyby.slice(0, 50);
            if (!nanecisto) console.log('sprava: import hostitelu (pridano ' + vysledek.pridano + ', upraveno ' + vysledek.upraveno + ')');
            res.json({ success: true, nanecisto, ...vysledek });
        } catch (e) { console.error(e); res.status(500).json({ error: 'Chyba databáze' }); }
    });
}

async function najdiHostitele(dbQuery, id) {
    const n = Number(id);
    if (!Number.isInteger(n) || n <= 0) return null;
    const [r] = await dbQuery('SELECT id, jmeno, email, oddeleni, telefon, aktivni FROM hostitele WHERE id = ?', [n]);
    return r ? { id: Number(r.id), jmeno: r.jmeno, email: r.email || '', oddeleni: r.oddeleni || '', telefon: r.telefon || '', aktivni: !!Number(r.aktivni) } : null;
}

module.exports = { zaregistruj, najdiHostitele, overHostitele, rozeberCsv, REZIMY, platnyEmail };
