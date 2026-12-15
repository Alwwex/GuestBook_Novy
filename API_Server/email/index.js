const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const sablony = require('./sablony');

let nodemailer = null;
function knihovna() {
    if (!nodemailer) nodemailer = require('nodemailer');
    return nodemailer;
}

const PREDVOLBY = {
    microsoft365: { nazev: 'Microsoft 365 / Outlook', host: 'smtp.office365.com', port: 587, zabezpeceni: 'starttls', napoveda: 'Přihlaste se celou e-mailovou adresou. Pro schránku musí být povolené ověřené SMTP (SMTP AUTH); u účtů s vícefaktorovým ověřením použijte heslo aplikace.' },
    gmail: { nazev: 'Gmail / Google Workspace', host: 'smtp.gmail.com', port: 465, zabezpeceni: 'ssl', napoveda: 'Použijte heslo aplikace (Účet Google → Zabezpečení → Hesla aplikací). Běžné heslo Google odmítne.' },
    seznam: { nazev: 'Seznam.cz', host: 'smtp.seznam.cz', port: 465, zabezpeceni: 'ssl', napoveda: 'Přihlaste se celou e-mailovou adresou a heslem ke schránce.' },
    vlastni: { nazev: 'Vlastní server', host: '', port: 587, zabezpeceni: 'starttls', napoveda: 'Údaje vám sdělí správce poštovního serveru.' }
};

const ZABEZPECENI = ['ssl', 'starttls', 'zadne'];
const VYCHOZI_PORT = { ssl: 465, starttls: 587, zadne: 25 };
const TIMEOUT_SPOJENI = 10000;

function jednoRadek(v, max = 320) {
    return String(v == null ? '' : v).replace(/[\r\n\u0000]/g, '').trim().slice(0, max);
}

function platnyEmail(e) {
    return typeof e === 'string' && e.length <= 254 && /^[^\s@<>()",;:]+@[^\s@<>()",;:]+\.[^\s@<>()",;:]{2,}$/.test(e);
}

function rozdelAdresy(v) {
    return [...new Set(String(v || '').split(/[\s,;]+/).map(s => s.trim().toLowerCase()).filter(Boolean))];
}

function normalizujCfg(cfg = {}) {
    const zabezpeceni = ZABEZPECENI.includes(String(cfg.zabezpeceni || '').toLowerCase()) ? String(cfg.zabezpeceni).toLowerCase() : 'starttls';
    const port = Math.round(Number(cfg.port));
    const uzivatel = jednoRadek(cfg.uzivatel, 254);
    let odesilatel = jednoRadek(cfg.odesilatel, 320);
    if (!odesilatel && platnyEmail(uzivatel)) odesilatel = uzivatel;
    return {
        host: jednoRadek(cfg.host, 253).toLowerCase(),
        port: Number.isInteger(port) && port > 0 && port < 65536 ? port : VYCHOZI_PORT[zabezpeceni],
        zabezpeceni,
        uzivatel,
        heslo: cfg.heslo == null ? '' : String(cfg.heslo).replace(/[\r\n]/g, ''),
        odesilatel
    };
}

function cfgZEnv(env) {
    return normalizujCfg({
        host: env.SMTP_HOST, port: env.SMTP_PORT, zabezpeceni: env.SMTP_ZABEZPECENI,
        uzivatel: env.SMTP_UZIVATEL, heslo: env.SMTP_HESLO, odesilatel: env.SMTP_ODESILATEL
    });
}

function adresaOdesilatele(cfg) {
    const s = String(cfg.odesilatel || '');
    const m = s.match(/^\s*(.*?)\s*<([^<>]+)>\s*$/);
    if (m) return { jmeno: m[1].replace(/^"|"$/g, '').trim(), adresa: m[2].trim() };
    return { jmeno: '', adresa: s.trim() };
}

function overCfg(cfg) {
    if (!cfg.host) return 'Zadejte adresu SMTP serveru.';
    if (!/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$/i.test(cfg.host) && !/^\[?[0-9a-f:.]+\]?$/i.test(cfg.host)) return 'Adresa SMTP serveru nemá platný tvar.';
    const od = adresaOdesilatele(cfg);
    if (!platnyEmail(od.adresa)) return 'Zadejte platnou adresu odesílatele, např. recepce@firma.cz.';
    if (cfg.uzivatel && !cfg.heslo) return 'K uživatelskému jménu chybí heslo.';
    return null;
}

function jeNastaveno(cfg) {
    return !overCfg(cfg);
}

function vytvorTransport(cfg, moznosti = {}) {
    const t = {
        host: cfg.host,
        port: cfg.port,
        secure: cfg.zabezpeceni === 'ssl',
        requireTLS: cfg.zabezpeceni === 'starttls',
        ignoreTLS: cfg.zabezpeceni === 'zadne',
        connectionTimeout: moznosti.timeout || TIMEOUT_SPOJENI,
        greetingTimeout: moznosti.timeout || TIMEOUT_SPOJENI,
        socketTimeout: 30000,
        dnsTimeout: 8000,
        tls: { minVersion: 'TLSv1.2', servername: /^[\d.:[\]]+$/.test(cfg.host) ? undefined : cfg.host }
    };
    if (cfg.uzivatel) t.auth = { user: cfg.uzivatel, pass: cfg.heslo };
    return knihovna().createTransport(t);
}

function prelozChybu(e, cfg = {}) {
    const kod = String((e && (e.code || (e.cause && e.cause.code))) || '');
    const zprava = String((e && e.message) || '');
    const odpoved = Number(e && e.responseCode) || 0;
    const kde = (cfg.host || 'server') + (cfg.port ? ':' + cfg.port : '');
    if (kod === 'EAUTH' || odpoved === 535 || odpoved === 534 || /authentication|auth.*fail|credentials/i.test(zprava)) {
        if (/basic authentication is disabled|SmtpClientAuthentication is disabled/i.test(zprava)) return 'Microsoft 365 má pro tuto schránku vypnuté ověřené SMTP (SMTP AUTH). Správce ho musí povolit v centru pro správu Exchange.';
        if (/application-specific password|app password|InvalidSecondFactor/i.test(zprava)) return 'Server vyžaduje heslo aplikace. Vytvořte ho v nastavení zabezpečení účtu a použijte místo běžného hesla.';
        return 'Přihlášení k poštovnímu serveru se nezdařilo. Zkontrolujte uživatelské jméno a heslo (u Microsoft 365 a Gmailu bývá potřeba heslo aplikace).';
    }
    if (/wrong version number|packet length too long|unknown protocol|ssl3_get_record|tls_validate_record_header/i.test(zprava)) return 'Zabezpečení spojení neodpovídá portu. Pro port 465 zvolte SSL/TLS, pro port 587 STARTTLS.';
    if (/CERT|self[- ]signed|unable to verify|certificate|altnames/i.test(kod + ' ' + zprava)) return 'Certifikát poštovního serveru není důvěryhodný nebo nepatří k adrese ' + (cfg.host || 'serveru') + '. Zkontrolujte adresu serveru.';
    if (kod === 'ECONNREFUSED' || /ECONNREFUSED/.test(zprava)) return 'Server ' + kde + ' odmítl spojení. Zkontrolujte adresu a port.';
    if (kod === 'ENOTFOUND' || kod === 'EDNS' || kod === 'EAI_AGAIN' || /getaddrinfo/i.test(zprava)) return 'Adresu serveru ' + (cfg.host || '') + ' se nepodařilo najít. Zkontrolujte ji a připojení k internetu.';
    if (kod === 'ETIMEDOUT' || kod === 'ETIMEOUT' || /timed? ?out/i.test(zprava)) return 'Server ' + kde + ' neodpověděl včas. Port může blokovat firewall nebo poskytovatel připojení.';
    if (kod === 'ECONNRESET' || /socket close|connection closed|ECONNRESET/i.test(zprava)) return 'Server ' + kde + ' spojení nečekaně ukončil. Zkuste jiný typ zabezpečení nebo port.';
    if (/STARTTLS/i.test(zprava)) return 'Server nepodporuje šifrování STARTTLS. Zvolte jiný typ zabezpečení.';
    if (kod === 'EENVELOPE' || odpoved === 550 || odpoved === 553 || odpoved === 554 || odpoved === 552) {
        if (/send ?as|not allowed to send|SendAsDenied|sender/i.test(zprava)) return 'Server odmítl adresu odesílatele. Účet nemá oprávnění odesílat jménem této adresy.';
        return 'Server zprávu odmítl (' + (odpoved || kod) + '). Zkontrolujte adresu odesílatele a příjemce.';
    }
    if (odpoved >= 400 && odpoved < 500) return 'Server je dočasně nedostupný (' + odpoved + '). Odeslání se zopakuje.';
    return 'Odeslání se nezdařilo: ' + (zprava.split('\n')[0].slice(0, 160) || 'neznámá chyba') + '.';
}

function docasnaChyba(e) {
    const kod = String((e && e.code) || '');
    const odpoved = Number(e && e.responseCode) || 0;
    if (kod === 'EAUTH') return true;
    if (kod === 'EENVELOPE' || kod === 'EMESSAGE') return false;
    if ([501, 550, 551, 552, 553, 554].includes(odpoved)) return false;
    return true;
}

async function otestujSmtp(cfg) {
    const c = normalizujCfg(cfg);
    const chyba = overCfg(c);
    if (chyba) return { ok: false, zprava: chyba };
    const t = vytvorTransport(c);
    try {
        await t.verify();
        return { ok: true, zprava: 'Spojení se serverem ' + c.host + ':' + c.port + ' je v pořádku' + (c.uzivatel ? ' a přihlášení proběhlo úspěšně.' : '.') };
    } catch (e) {
        return { ok: false, zprava: prelozChybu(e, c) };
    } finally {
        try { t.close(); } catch (e) {}
    }
}

function rozmerObrazku(buf) {
    try {
        if (buf.length > 24 && buf.readUInt32BE(0) === 0x89504e47) return { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) };
        if (buf.length > 10 && buf.slice(0, 3).toString('latin1') === 'GIF') return { w: buf.readUInt16LE(6), h: buf.readUInt16LE(8) };
        if (buf[0] === 0xff && buf[1] === 0xd8) {
            let i = 2;
            while (i + 9 < buf.length) {
                if (buf[i] !== 0xff) { i++; continue; }
                const m = buf[i + 1];
                if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return { w: buf.readUInt16BE(i + 7), h: buf.readUInt16BE(i + 5) };
                i += 2 + buf.readUInt16BE(i + 2);
            }
        }
    } catch (e) {}
    return null;
}

function znackaZTematu(tema = {}) {
    const z = { firma: tema.companyName || tema.firma || '', primarni: tema.primarni, akcent: tema.akcent };
    const prilohy = [];
    const logo = obrazekLoga(tema);
    if (logo) {
        const r = rozmerObrazku(logo.data);
        z.logoPomer = r && r.w > 0 && r.h > 0 ? r.w / r.h : 1;
        z.logoCid = 'logo@guestbook';
        prilohy.push({ filename: 'logo.' + logo.pripona, content: logo.data, contentType: logo.mime, cid: z.logoCid, contentDisposition: 'inline' });
    }
    return { znacka: z, prilohy };
}

function obrazekLoga(tema) {
    try {
        if (typeof tema.logoData === 'string') {
            const m = tema.logoData.match(/^data:image\/(png|jpeg|gif);base64,([A-Za-z0-9+/=]+)$/);
            if (m && m[2].length < 2.8 * 1024 * 1024) return { mime: 'image/' + m[1], pripona: m[1] === 'jpeg' ? 'jpg' : m[1], data: Buffer.from(m[2], 'base64') };
        }
        if (tema.logo && /\.(png|jpe?g|gif)$/i.test(tema.logo) && fs.existsSync(tema.logo) && fs.statSync(tema.logo).size < 2 * 1024 * 1024) {
            const p = path.extname(tema.logo).slice(1).toLowerCase();
            return { mime: p === 'jpg' || p === 'jpeg' ? 'image/jpeg' : 'image/' + p, pripona: p === 'jpeg' ? 'jpg' : p, data: fs.readFileSync(tema.logo) };
        }
    } catch (e) {}
    return null;
}

function mistniCas(d = new Date()) {
    const dv = n => String(n).padStart(2, '0');
    return d.getDate() + '. ' + (d.getMonth() + 1) + '. ' + d.getFullYear() + ' ' + d.getHours() + ':' + dv(d.getMinutes());
}

function slozZpravu(cfg, { komu, predmet, html, text, prilohy, odpovedet }) {
    const od = adresaOdesilatele(cfg);
    return {
        from: od.jmeno ? { name: od.jmeno, address: od.adresa } : od.adresa,
        to: komu,
        subject: predmet,
        html, text,
        attachments: prilohy || [],
        replyTo: odpovedet || undefined,
        headers: { 'Auto-Submitted': 'auto-generated', 'X-Auto-Response-Suppress': 'All' },
        messageId: '<' + crypto.randomBytes(12).toString('hex') + '@' + (od.adresa.split('@')[1] || 'guestbook.local') + '>'
    };
}

async function posliTestovaciEmail(cfg, komu, tema) {
    const c = normalizujCfg(cfg);
    const chyba = overCfg(c);
    if (chyba) return { ok: false, zprava: chyba };
    const adresy = rozdelAdresy(komu);
    if (!adresy.length || !adresy.every(platnyEmail)) return { ok: false, zprava: 'Zadejte platnou e-mailovou adresu příjemce.' };
    if (adresy.length > 5) return { ok: false, zprava: 'Zkušební e-mail lze poslat nejvýše na 5 adres.' };
    const { znacka, prilohy } = znackaZTematu(tema || {});
    const s = sablony.testovaci({ znacka, cas: mistniCas(), server: c.host + ':' + c.port });
    const t = vytvorTransport(c);
    try {
        await t.sendMail(slozZpravu(c, { komu: adresy, predmet: s.predmet, html: s.html, text: s.text, prilohy }));
        return { ok: true, zprava: 'Zkušební e-mail byl odeslán na ' + adresy.join(', ') + '. Pokud nedorazí do několika minut, zkontrolujte složku nevyžádané pošty.' };
    } catch (e) {
        return { ok: false, zprava: prelozChybu(e, c) };
    } finally {
        try { t.close(); } catch (e) {}
    }
}

const ZPOZDENI_POKUSU = [0, 60e3, 5 * 60e3, 15 * 60e3, 60 * 60e3, 3 * 60 * 60e3];
const MAX_FRONTA = 500;
const MAX_LOG = 200;

class EmailFronta {
    constructor({ soubor, cfg, tema, log = console }) {
        this.soubor = soubor;
        this.cfgFn = cfg;
        this.temaFn = tema || (() => ({}));
        this.log = log;
        this.cekajici = [];
        this.zaznamy = [];
        this.bezi = false;
        this.casovac = null;
        this.transport = null;
        this.transportKlic = '';
        this.nacti();
        this.naplanuj(2000);
    }

    nacti() {
        try {
            const d = JSON.parse(fs.readFileSync(this.soubor, 'utf-8'));
            this.cekajici = Array.isArray(d.cekajici) ? d.cekajici.slice(-MAX_FRONTA) : [];
            this.zaznamy = Array.isArray(d.log) ? d.log.slice(-MAX_LOG) : [];
        } catch (e) {}
    }

    uloz() {
        try {
            const tmp = this.soubor + '.tmp';
            fs.writeFileSync(tmp, JSON.stringify({ cekajici: this.cekajici, log: this.zaznamy }), { encoding: 'utf-8', mode: 0o600 });
            fs.renameSync(tmp, this.soubor);
        } catch (e) { this.log.warn('frontu e-mailu se nepodarilo ulozit: ' + e.message); }
    }

    zapisLog(polozka, stav, zprava) {
        this.zaznamy.push({ cas: new Date().toISOString(), id: polozka.id, typ: polozka.typ, komu: polozka.komu, predmet: polozka.predmet, stav, zprava: zprava || '', pokus: polozka.pokusu || 0 });
        if (this.zaznamy.length > MAX_LOG) this.zaznamy.splice(0, this.zaznamy.length - MAX_LOG);
    }

    pridej({ typ, komu, predmet, html, text, logo = true, odpovedet }) {
        const adresy = (Array.isArray(komu) ? komu : rozdelAdresy(komu)).map(a => String(a).trim().toLowerCase()).filter(platnyEmail);
        if (!adresy.length) return null;
        const polozka = { id: crypto.randomBytes(6).toString('hex'), typ, komu: adresy.slice(0, 20), predmet: jednoRadek(predmet, 250), html, text, logo, odpovedet: odpovedet && platnyEmail(odpovedet) ? odpovedet : undefined, vytvoreno: Date.now(), dalsiPokus: Date.now(), pokusu: 0 };
        this.cekajici.push(polozka);
        if (this.cekajici.length > MAX_FRONTA) {
            const zahozene = this.cekajici.splice(0, this.cekajici.length - MAX_FRONTA);
            for (const z of zahozene) this.zapisLog(z, 'selhalo', 'Fronta byla plná, zpráva byla zahozena.');
        }
        this.uloz();
        this.naplanuj(50);
        return polozka.id;
    }

    naplanuj(za) {
        if (this.casovac) clearTimeout(this.casovac);
        this.casovac = setTimeout(() => { this.casovac = null; this.zpracuj(); }, Math.max(10, za));
        if (this.casovac.unref) this.casovac.unref();
    }

    probud() {
        const ted = Date.now();
        for (const p of this.cekajici) p.dalsiPokus = Math.min(p.dalsiPokus, ted);
        this.zavriTransport();
        this.naplanuj(50);
    }

    zavriTransport() {
        if (this.transport) { try { this.transport.close(); } catch (e) {} }
        this.transport = null;
        this.transportKlic = '';
    }

    ziskejTransport(cfg) {
        const klic = JSON.stringify(cfg);
        if (!this.transport || this.transportKlic !== klic) {
            this.zavriTransport();
            this.transport = vytvorTransport(cfg);
            this.transportKlic = klic;
        }
        return this.transport;
    }

    async zpracuj() {
        if (this.bezi) return;
        this.bezi = true;
        try {
            const cfg = normalizujCfg(this.cfgFn());
            if (!jeNastaveno(cfg)) { if (this.cekajici.length) this.naplanuj(60e3); return; }
            let zmena = false;
            while (true) {
                const ted = Date.now();
                const polozka = this.cekajici.filter(p => p.dalsiPokus <= ted).sort((a, b) => a.dalsiPokus - b.dalsiPokus)[0];
                if (!polozka) break;
                polozka.pokusu++;
                try {
                    const prilohy = polozka.logo ? znackaZTematu(this.temaFn()).prilohy : [];
                    await this.ziskejTransport(cfg).sendMail(slozZpravu(cfg, { komu: polozka.komu, predmet: polozka.predmet, html: polozka.html, text: polozka.text, prilohy: polozka.html && polozka.html.includes('cid:logo@guestbook') ? prilohy : [], odpovedet: polozka.odpovedet }));
                    this.cekajici = this.cekajici.filter(p => p !== polozka);
                    this.zapisLog(polozka, 'odeslano');
                    this.log.log('e-mail odeslan (' + polozka.typ + ', ' + polozka.komu.length + ' prijemcu)');
                } catch (e) {
                    this.zavriTransport();
                    const text = prelozChybu(e, cfg);
                    if (polozka.pokusu >= ZPOZDENI_POKUSU.length || !docasnaChyba(e)) {
                        this.cekajici = this.cekajici.filter(p => p !== polozka);
                        this.zapisLog(polozka, 'selhalo', text);
                        this.log.warn('e-mail se nepodarilo dorucit ani po ' + polozka.pokusu + ' pokusech: ' + (e.message || e));
                    } else {
                        polozka.dalsiPokus = Date.now() + ZPOZDENI_POKUSU[polozka.pokusu];
                        polozka.posledniChyba = text;
                        this.zapisLog(polozka, 'chyba', text);
                        this.log.warn('e-mail zatim neodeslan, dalsi pokus za ' + Math.round(ZPOZDENI_POKUSU[polozka.pokusu] / 60000) + ' min: ' + (e.message || e));
                    }
                }
                zmena = true;
                this.uloz();
            }
            if (zmena) this.uloz();
            const dalsi = this.cekajici.reduce((m, p) => Math.min(m, p.dalsiPokus), Infinity);
            if (Number.isFinite(dalsi)) this.naplanuj(dalsi - Date.now());
        } finally {
            this.bezi = false;
        }
    }

    stav() {
        const posledni = [...this.zaznamy].reverse();
        return {
            cekajici: this.cekajici.length,
            cekajiciSeznam: this.cekajici.slice(0, 20).map(p => ({ id: p.id, typ: p.typ, komu: p.komu, predmet: p.predmet, pokusu: p.pokusu, dalsiPokus: new Date(p.dalsiPokus).toISOString(), chyba: p.posledniChyba || '' })),
            log: posledni.slice(0, 50),
            posledniOdeslani: (posledni.find(z => z.stav === 'odeslano') || {}).cas || null,
            posledniChyba: (posledni.find(z => z.stav !== 'odeslano') || null)
        };
    }

    zahodCekajici() {
        const n = this.cekajici.length;
        for (const p of this.cekajici) this.zapisLog(p, 'selhalo', 'Zrušeno ve správě.');
        this.cekajici = [];
        this.uloz();
        return n;
    }

    zastav() {
        if (this.casovac) clearTimeout(this.casovac);
        this.zavriTransport();
    }
}

module.exports = {
    PREDVOLBY, ZABEZPECENI, VYCHOZI_PORT,
    otestujSmtp, posliTestovaciEmail,
    normalizujCfg, cfgZEnv, overCfg, jeNastaveno, prelozChybu, rozdelAdresy, platnyEmail,
    znackaZTematu, mistniCas, EmailFronta, sablony
};
