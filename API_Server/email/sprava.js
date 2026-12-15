const fs = require('fs');
const path = require('path');
const email = require('./index');

const dv = n => String(n).padStart(2, '0');
const DNY = ['neděle', 'pondělí', 'úterý', 'středa', 'čtvrtek', 'pátek', 'sobota'];
const MESICE = ['ledna', 'února', 'března', 'dubna', 'května', 'června', 'července', 'srpna', 'září', 'října', 'listopadu', 'prosince'];

function textNaCas(s) {
    const m = String(s || '').match(/^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?/);
    return m ? new Date(+m[1], +m[2] - 1, +m[3], +(m[4] || 0), +(m[5] || 0), +(m[6] || 0)) : null;
}
function casKratce(d, vztah) {
    if (!d) return '';
    const h = d.getHours() + ':' + dv(d.getMinutes());
    if (vztah && (d.getFullYear() !== vztah.getFullYear() || d.getMonth() !== vztah.getMonth() || d.getDate() !== vztah.getDate())) return d.getDate() + '. ' + (d.getMonth() + 1) + '. ' + h;
    return h;
}
function casDlouze(d) {
    return d.getDate() + '. ' + (d.getMonth() + 1) + '. ' + d.getFullYear() + ' v ' + d.getHours() + ':' + dv(d.getMinutes());
}
function doba(min) {
    if (min == null || !isFinite(min)) return null;
    min = Math.round(min);
    if (min < 60) return min + ' min';
    return Math.floor(min / 60) + ' h ' + dv(min % 60) + ' min';
}
function platnyCasDne(v) {
    const m = String(v || '').match(/^(\d{1,2}):(\d{2})$/);
    if (!m || +m[1] > 23 || +m[2] > 59) return null;
    return dv(+m[1]) + ':' + m[2];
}

function vytvor(ctx) {
    const { ENV, ENV_PATH, dbQuery, sqlHostitel, hostiteleZapnuti, mistniCasText, gdpr, nazevFirmy } = ctx;
    const slozka = path.dirname(ENV_PATH);
    const souborStavu = path.join(slozka, 'guestbook-ulohy.json');

    function tema() {
        let t = {};
        try { t = JSON.parse(fs.readFileSync(path.join(slozka, 'theme.json'), 'utf-8')); } catch (e) {}
        return { companyName: t.companyName || '', primarni: t.primarni, akcent: t.akcent, logoData: t.logoData, logo: t.logo };
    }
    function znacka() { return email.znackaZTematu(tema()).znacka; }
    function cfg() { return email.cfgZEnv(ENV); }
    function nastaveno() { return email.jeNastaveno(cfg()); }
    function recepce() { return email.rozdelAdresy(ENV.EMAIL_RECEPCE).filter(email.platnyEmail); }

    const fronta = new email.EmailFronta({ soubor: path.join(slozka, 'email-fronta.json'), cfg, tema });

    function ctiStav() {
        try { return JSON.parse(fs.readFileSync(souborStavu, 'utf-8')) || {}; } catch (e) { return {}; }
    }
    function ulozStav(zmena) {
        const s = { ...ctiStav(), ...zmena };
        try { fs.writeFileSync(souborStavu, JSON.stringify(s, null, 2), 'utf-8'); } catch (e) {}
        return s;
    }

    const odeslanoNavstevnikum = new Map();
    function smimePsatNavstevnikovi(adresa) {
        const ted = Date.now();
        for (const [k, t] of odeslanoNavstevnikum) if (ted - t > 3600 * 1000) odeslanoNavstevnikum.delete(k);
        if (odeslanoNavstevnikum.has(adresa) && ted - odeslanoNavstevnikum.get(adresa) < 15 * 60 * 1000) return false;
        if (odeslanoNavstevnikum.size >= 120) return false;
        odeslanoNavstevnikum.set(adresa, ted);
        return true;
    }

    async function poPrichodu({ navstevnik, hostitel, ucel, cas, zpetne }) {
        if (!nastaveno()) return;
        const prichod = textNaCas(cas) || new Date();
        if (zpetne && Date.now() - prichod.getTime() > 3 * 3600 * 1000) return;
        const casText = casDlouze(prichod);
        if (ENV.EMAIL_HOSTITEL === '1' && hostitel && email.platnyEmail(hostitel.email)) {
            const s = email.sablony.hostiteliNavsteva({ znacka: znacka(), hostitel, navstevnik, ucel, cas: casText, misto: ENV.EMAIL_MISTO_CEKANI || '' });
            fronta.pridej({ typ: 'hostitel', komu: [hostitel.email], predmet: s.predmet, html: s.html, text: s.text, odpovedet: email.platnyEmail(navstevnik.email) ? navstevnik.email : undefined });
        }
        const adresaNavstevnika = String(navstevnik.email || '').trim().toLowerCase();
        if (ENV.EMAIL_NAVSTEVNIK === '1' && email.platnyEmail(adresaNavstevnika) && smimePsatNavstevnikovi(adresaNavstevnika)) {
            const s = email.sablony.navstevnikovi({ znacka: znacka(), navstevnik, hostitel, ucel, cas: casText, gdprText: gdpr.textSouhlasu(ENV_PATH, ENV, nazevFirmy()) });
            fronta.pridej({ typ: 'navstevnik', komu: [navstevnik.email], predmet: s.predmet, html: s.html, text: s.text });
        }
    }

    const posledniHlaseni = new Map();
    function hlaseni(text) {
        if (!nastaveno()) return false;
        const komu = recepce();
        if (!komu.length) return false;
        const t = String(text);
        const ted = Date.now();
        if (posledniHlaseni.has(t) && ted - posledniHlaseni.get(t) < 15 * 60 * 1000) return false;
        posledniHlaseni.set(t, ted);
        const uroven = /nedostupn|přestal|odpojen|selhal|chyb/i.test(t) ? 'chyba' : /opět|je připojen|obnoven/i.test(t) ? 'ok' : 'info';
        const s = email.sablony.systemoveHlaseni({ znacka: znacka(), text: t.split('\n')[0], detail: t.split('\n').slice(1).join(' ').trim() || null, uroven, cas: casDlouze(new Date()) });
        fronta.pridej({ typ: 'hlaseni', komu, predmet: s.predmet, html: s.html, text: s.text });
        return true;
    }

    async function dataPrehledu(odDo) {
        const ted = new Date();
        const dnes = new Date(ted.getFullYear(), ted.getMonth(), ted.getDate());
        const cas = platnyCasDne(ENV.EMAIL_DENNI_CAS) || '07:30';
        const zaVcera = odDo ? odDo.vcera : Number(cas.slice(0, 2)) < 12;
        const od = zaVcera ? new Date(dnes.getTime() - 86400000) : dnes;
        const doCasu = zaVcera ? dnes : new Date(dnes.getTime() + 86400000);
        const hs = sqlHostitel();
        const prichodyRaw = await dbQuery(
            `SELECT n.jmeno, n.spolecnost, d.cas_prichodu, d.cas_odchodu, d.stav${hs.sloupce}
             FROM dochazka d JOIN navstevnici n ON d.navstevnik_id = n.id${hs.join}
             WHERE d.cas_prichodu >= ? AND d.cas_prichodu < ? ORDER BY d.cas_prichodu ASC LIMIT 500`,
            [mistniCasText(od), mistniCasText(doCasu)]);
        const budovaRaw = await dbQuery(
            `SELECT n.jmeno, n.spolecnost, d.cas_prichodu${hs.sloupce}
             FROM dochazka d JOIN navstevnici n ON d.navstevnik_id = n.id${hs.join}
             WHERE d.stav = 'Uvnitr' ORDER BY d.cas_prichodu ASC LIMIT 300`);
        let suma = 0, pocet = 0;
        const prichody = prichodyRaw.map(r => {
            const p = textNaCas(ctx.casNaText(r.cas_prichodu)), o = textNaCas(ctx.casNaText(r.cas_odchodu));
            if (p && o && o > p && o - p < 86400000) { suma += (o - p) / 60000; pocet++; }
            return { jmeno: r.jmeno, spolecnost: r.spolecnost, hostitel: r.hostitel_jmeno || null, prichod: casKratce(p, od), odchod: o ? casKratce(o, p) : null };
        });
        const vBudove = budovaRaw.map(r => ({ jmeno: r.jmeno, spolecnost: r.spolecnost, hostitel: r.hostitel_jmeno || null, prichod: casKratce(textNaCas(ctx.casNaText(r.cas_prichodu)), ted) }));
        const nadpisObdobi = zaVcera ? 'Přehled za včerejšek' : 'Přehled za dnešek';
        const datumText = DNY[od.getDay()].charAt(0).toUpperCase() + DNY[od.getDay()].slice(1) + ' ' + od.getDate() + '. ' + MESICE[od.getMonth()] + ' ' + od.getFullYear();
        return { nadpisObdobi, datumText, prichody, vBudove, prumernyPobyt: pocet ? doba(suma / pocet) : null, den: od };
    }

    async function posliPrehled({ vynutit = false, komu } = {}) {
        const adresy = komu || recepce();
        if (!adresy.length) return { ok: false, zprava: 'Nejsou nastavené adresy recepce.' };
        if (!nastaveno()) return { ok: false, zprava: 'Odesílání e-mailů není nastavené.' };
        const d = await dataPrehledu();
        if (!vynutit && !d.prichody.length && !d.vBudove.length) return { ok: true, prazdny: true, zprava: 'Nikdo nepřišel a nikdo není v budově, přehled se neposílá.' };
        const s = email.sablony.denniPrehled({ znacka: znacka(), ...d });
        fronta.pridej({ typ: 'prehled', komu: adresy, predmet: s.predmet, html: s.html, text: s.text });
        return { ok: true, zprava: 'Denní přehled byl zařazen k odeslání na ' + adresy.join(', ') + '.' };
    }

    async function kontrolaPrehledu() {
        if (ENV.EMAIL_DENNI_PREHLED !== '1') return;
        const cas = platnyCasDne(ENV.EMAIL_DENNI_CAS) || '07:30';
        const ted = new Date();
        const dnes = ted.getFullYear() + '-' + dv(ted.getMonth() + 1) + '-' + dv(ted.getDate());
        if (dv(ted.getHours()) + ':' + dv(ted.getMinutes()) < cas) return;
        if (ctiStav().denniPrehled === dnes) return;
        if (ted.getHours() * 60 + ted.getMinutes() - (Number(cas.slice(0, 2)) * 60 + Number(cas.slice(3))) > 180) { ulozStav({ denniPrehled: dnes }); return; }
        try {
            const v = await posliPrehled();
            ulozStav({ denniPrehled: dnes });
            console.log('denni prehled: ' + (v.prazdny ? 'bez navstev, neodeslan' : 'zarazen k odeslani'));
        } catch (e) { console.warn('denni prehled se nepodarilo pripravit: ' + e.message); }
    }

    function nahled(typ) {
        const z = { ...znacka() };
        const prilohy = email.znackaZTematu(tema()).prilohy;
        const ted = new Date();
        const cas = casDlouze(ted);
        const navstevnik = { jmeno: 'Jana Svobodová', spolecnost: 'Stavby Morava a.s.', email: 'jana.svobodova@example.cz', telefon: '+420 777 123 456' };
        const hostitel = { jmeno: 'Petr Dvořák', oddeleni: 'Obchodní oddělení' };
        let s;
        if (typ === 'hostitel') s = email.sablony.hostiteliNavsteva({ znacka: z, hostitel, navstevnik, ucel: 'Jednání o zakázce', cas, misto: ENV.EMAIL_MISTO_CEKANI || '' });
        else if (typ === 'navstevnik') s = email.sablony.navstevnikovi({ znacka: z, navstevnik, hostitel, ucel: 'Jednání o zakázce', cas, gdprText: gdpr.textSouhlasu(ENV_PATH, ENV, nazevFirmy()) });
        else if (typ === 'prehled') s = email.sablony.denniPrehled({
            znacka: z, nadpisObdobi: 'Přehled za včerejšek', datumText: 'Pondělí 14. prosince 2026', prumernyPobyt: '1 h 25 min',
            prichody: [
                { jmeno: 'Jana Svobodová', spolecnost: 'Stavby Morava a.s.', hostitel: 'Petr Dvořák', prichod: '8:12', odchod: '9:40' },
                { jmeno: 'Martin Kučera', spolecnost: 'Elektro Kučera', hostitel: 'Lucie Malá', prichod: '9:05', odchod: '10:31' },
                { jmeno: 'Tomáš Beneš', spolecnost: '', hostitel: null, prichod: '13:47', odchod: null }
            ],
            vBudove: [{ jmeno: 'Tomáš Beneš', spolecnost: '', hostitel: null, prichod: '13:47' }]
        });
        else if (typ === 'hlaseni') s = email.sablony.systemoveHlaseni({ znacka: z, text: 'GuestBook: databáze je nedostupná – nové registrace a podpisy se neukládají.', uroven: 'chyba', cas });
        else s = email.sablony.testovaci({ znacka: z, cas, server: cfg().host ? cfg().host + ':' + cfg().port : 'smtp.example.cz:587' });
        let html = s.html;
        for (const p of prilohy) html = html.split('cid:' + p.cid).join('data:' + p.contentType + ';base64,' + p.content.toString('base64'));
        return { predmet: s.predmet, html, text: s.text };
    }

    return { fronta, poPrichodu, hlaseni, posliPrehled, kontrolaPrehledu, nahled, tema, cfg, nastaveno, recepce, platnyCasDne, ctiStav, ulozStav };
}

module.exports = { vytvor, platnyCasDne };
