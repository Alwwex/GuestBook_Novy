const VYCHOZI = Object.freeze({
    primarni: '#00205b',
    akcent: '#ee2737',
    pozadi: '#f4f6f9',
    text: '#454142',
    zaobleni: 14
});

const VYCHOZI_TONY = Object.freeze({
    '--blue': '#00205B',
    '--blue-2': '#002a75',
    '--cyan': '#67D2DF',
    '--red': '#EE2737',
    '--ink': '#454142',
    '--paper': '#F4F6F9',
    '--line': '#E3E8EF',
    '--on-blue': '#ffffff',
    '--on-red': '#ffffff',
    '--red-ink': '#EE2737'
});

const MIN_KONTRAST_PRIMARNI = 4.5;
const MIN_KONTRAST_AKCENT = 3;
const MIN_KONTRAST_TEXT = 4.5;

const PISMO_ZAKLAD = "'Funnel Display', 'Segoe UI', sans-serif";
const PISMO_TEXT = "'Funnel Sans', 'Funnel Display', 'Segoe UI', sans-serif";

const KURATOROVANA_PISMA = Object.freeze([
    { nazev: 'Funnel Display', popis: 'Výchozí písmo GuestBooku', lokalni: true },
    { nazev: 'Funnel Sans', popis: 'Klidnější, dobře čitelné', lokalni: true },
    { nazev: 'Instrument Sans', popis: 'Úsporné a elegantní', vahy: '400;500;600;700' },
    { nazev: 'Hanken Grotesk', popis: 'Přátelské a vyvážené', vahy: '400;500;600;700;800' },
    { nazev: 'Schibsted Grotesk', popis: 'Výrazné, novinový charakter', vahy: '400;500;600;700;800' },
    { nazev: 'Bricolage Grotesque', popis: 'Osobité, s charakterem', vahy: '400;500;600;700;800' },
    { nazev: 'Red Hat Display', popis: 'Technické a sebevědomé', vahy: '400;500;600;700;800' },
    { nazev: 'IBM Plex Sans', popis: 'Inženýrská přesnost', vahy: '400;500;600;700' },
    { nazev: 'Atkinson Hyperlegible Next', popis: 'Maximální čitelnost', vahy: '400;500;600;700;800' }
]);

function normalizujHex(v) {
    if (typeof v !== 'string') return null;
    let s = v.trim().toLowerCase();
    if (!s.startsWith('#')) s = '#' + s;
    if (/^#[0-9a-f]{3}$/.test(s)) s = '#' + s[1] + s[1] + s[2] + s[2] + s[3] + s[3];
    return /^#[0-9a-f]{6}$/.test(s) ? s : null;
}

function jeHex(v) { return normalizujHex(v) !== null; }

function hexNaRgb(hex) {
    const h = normalizujHex(hex) || '#000000';
    return [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
}

function rgbNaHex(rgb) {
    return '#' + rgb.map(c => Math.max(0, Math.min(255, Math.round(c))).toString(16).padStart(2, '0')).join('');
}

const LIN = new Float64Array(256);
for (let i = 0; i < 256; i++) {
    const c = i / 255;
    LIN[i] = c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

function naLin(c) {
    const r = Math.round(c);
    if (r >= 0 && r <= 255 && r === c) return LIN[r];
    const x = c / 255;
    return x <= 0.04045 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4);
}

function zLin(v) {
    const c = v <= 0.0031308 ? 12.92 * v : 1.055 * Math.pow(v, 1 / 2.4) - 0.055;
    return c * 255;
}

function jas(hex) {
    const [r, g, b] = hexNaRgb(hex);
    return 0.2126 * naLin(r) + 0.7152 * naLin(g) + 0.0722 * naLin(b);
}

function kontrast(a, b) {
    const la = jas(a), lb = jas(b);
    const [hi, lo] = la > lb ? [la, lb] : [lb, la];
    return Math.round(((hi + 0.05) / (lo + 0.05)) * 100) / 100;
}

const BILA_XN = 0.95047, BILA_YN = 1, BILA_ZN = 1.08883;

function fLab(t) { return t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116; }
function fLabInv(t) { const t3 = t * t * t; return t3 > 0.008856 ? t3 : (t - 16 / 116) / 7.787; }

function rgbNaLab(r, g, b) {
    const R = naLin(r), G = naLin(g), B = naLin(b);
    const X = (R * 0.4124564 + G * 0.3575761 + B * 0.1804375) / BILA_XN;
    const Y = (R * 0.2126729 + G * 0.7151522 + B * 0.0721750) / BILA_YN;
    const Z = (R * 0.0193339 + G * 0.1191920 + B * 0.9503041) / BILA_ZN;
    const fx = fLab(X), fy = fLab(Y), fz = fLab(Z);
    return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
}

function labNaRgbSurove(L, a, b) {
    const fy = (L + 16) / 116, fx = fy + a / 500, fz = fy - b / 200;
    const X = fLabInv(fx) * BILA_XN, Y = fLabInv(fy) * BILA_YN, Z = fLabInv(fz) * BILA_ZN;
    const R = X * 3.2404542 - Y * 1.5371385 - Z * 0.4985314;
    const G = -X * 0.9692660 + Y * 1.8760108 + Z * 0.0415560;
    const B = X * 0.0556434 - Y * 0.2040259 + Z * 1.0572252;
    return [R, G, B];
}

function vGamutu(lin) { return lin.every(v => v >= -0.0005 && v <= 1.0005); }

function hexNaLab(hex) { const [r, g, b] = hexNaRgb(hex); return rgbNaLab(r, g, b); }

function labNaLch([L, a, b]) {
    let h = Math.atan2(b, a) * 180 / Math.PI;
    if (h < 0) h += 360;
    return [L, Math.hypot(a, b), h];
}

function lchNaHex(L, C, h) {
    L = Math.max(0, Math.min(100, L));
    C = Math.max(0, C);
    const rad = h * Math.PI / 180;
    let lo = 0, hi = C, lin = labNaRgbSurove(L, C * Math.cos(rad), C * Math.sin(rad));
    if (!vGamutu(lin)) {
        for (let i = 0; i < 18; i++) {
            const m = (lo + hi) / 2;
            const t = labNaRgbSurove(L, m * Math.cos(rad), m * Math.sin(rad));
            if (vGamutu(t)) lo = m; else hi = m;
        }
        lin = labNaRgbSurove(L, lo * Math.cos(rad), lo * Math.sin(rad));
    }
    return rgbNaHex(lin.map(v => zLin(Math.max(0, Math.min(1, v)))));
}

function hexNaLch(hex) { return labNaLch(hexNaLab(hex)); }

function deltaE(l1, l2) { return Math.hypot(l1[0] - l2[0], l1[1] - l2[1], l1[2] - l2[2]); }
function deltaEHex(a, b) { return deltaE(hexNaLab(a), hexNaLab(b)); }

function rozdilOdstinu(h1, h2) { const d = Math.abs(h1 - h2) % 360; return d > 180 ? 360 - d : d; }

function zajistiKontrast(hex, proti, minimum) {
    const h = normalizujHex(hex);
    if (!h) return hex;
    if (kontrast(h, proti) >= minimum) return h;
    const [L, C, H] = hexNaLch(h);
    const tmavit = jas(proti) > 0.18;
    let lo = tmavit ? 0 : L, hi = tmavit ? L : 100, nejlepsi = tmavit ? '#000000' : '#ffffff';
    for (let i = 0; i < 22; i++) {
        const m = (lo + hi) / 2;
        const kand = lchNaHex(m, C, H);
        const ok = kontrast(kand, proti) >= minimum;
        if (ok) { nejlepsi = kand; if (tmavit) lo = m; else hi = m; }
        else if (tmavit) hi = m; else lo = m;
    }
    return nejlepsi;
}

const TMAVY_TEXT = '#16181d';

function textNaBarve(hex) {
    return kontrast(hex, '#ffffff') >= 3 || kontrast(hex, '#ffffff') >= kontrast(hex, TMAVY_TEXT) ? '#ffffff' : TMAVY_TEXT;
}

function upravAkcent(hex) {
    const h = normalizujHex(hex);
    if (!h) return hex;
    if (kontrast(h, '#ffffff') >= MIN_KONTRAST_AKCENT) return h;
    if (kontrast(h, TMAVY_TEXT) >= 6) return h;
    return zajistiKontrast(h, '#ffffff', MIN_KONTRAST_AKCENT);
}

function akcentJakoText(hex) {
    return zajistiKontrast(hex, '#ffffff', MIN_KONTRAST_TEXT);
}

function jeVychoziPaleta(t) {
    const p = normalizujHex(t.primarni), a = normalizujHex(t.akcent);
    return p === VYCHOZI.primarni && a === VYCHOZI.akcent;
}

function papirZ(primarni) {
    const [, C, H] = hexNaLch(primarni);
    return lchNaHex(96.9, Math.min(2.6, C * 0.07), H);
}

function linkaZ(pozadi, primarni) {
    const [L, Cp, Hp] = hexNaLch(pozadi);
    const [, Cprim, Hprim] = hexNaLch(primarni);
    const C = Math.max(Cp, Math.min(4.2, Cprim * 0.1));
    return lchNaHex(L - 5.4, C, Cp > 1.5 ? Hp : Hprim);
}

function inkoustZ(primarni) {
    const [, C, H] = hexNaLch(primarni);
    return lchNaHex(28.5, Math.min(3.2, C * 0.08), H);
}

function hoverZ(primarni) {
    const [L, C, H] = hexNaLch(primarni);
    if (L > 60) return lchNaHex(L - 7, C, H);
    return lchNaHex(L + 5.5, C * 1.08 + 2, H);
}

function svetlaZ(primarni) {
    const [, C, H] = hexNaLch(primarni);
    return lchNaHex(80, Math.max(26, Math.min(44, C * 0.7)), H);
}

function efektivniBarvy(t) {
    t = t || {};
    const primarni = normalizujHex(t.primarni) || VYCHOZI.primarni;
    const akcent = normalizujHex(t.akcent) || VYCHOZI.akcent;
    const vlastni = primarni !== VYCHOZI.primarni;
    const pozadi = normalizujHex(t.pozadi) || (vlastni ? papirZ(primarni) : VYCHOZI.pozadi);
    const text = normalizujHex(t.text) || (vlastni ? inkoustZ(primarni) : VYCHOZI.text);
    return { primarni, akcent, pozadi, text };
}

function zaobleniZ(t) {
    const z = Number(t && t.zaobleni);
    return Number.isFinite(z) && z >= 0 && z <= 28 ? Math.round(z) : VYCHOZI.zaobleni;
}

function odvodTony(t) {
    const b = efektivniBarvy(t);
    const z = zaobleniZ(t);
    const tony = {};
    if (jeVychoziPaleta(b)) {
        Object.assign(tony, VYCHOZI_TONY);
        if (b.pozadi !== VYCHOZI.pozadi) { tony['--paper'] = b.pozadi; tony['--line'] = linkaZ(b.pozadi, b.primarni); }
        if (b.text !== VYCHOZI.text) tony['--ink'] = b.text;
    } else {
        tony['--blue'] = b.primarni;
        tony['--blue-2'] = hoverZ(b.primarni);
        tony['--cyan'] = svetlaZ(b.primarni);
        tony['--red'] = b.akcent;
        tony['--ink'] = b.text;
        tony['--paper'] = b.pozadi;
        tony['--line'] = linkaZ(b.pozadi, b.primarni);
        tony['--on-blue'] = textNaBarve(b.primarni);
        tony['--on-red'] = textNaBarve(b.akcent);
        tony['--red-ink'] = akcentJakoText(b.akcent);
    }
    tony['--radius'] = z + 'px';
    tony['--radius-sm'] = Math.round(z * 0.79) + 'px';
    tony['--radius-lg'] = Math.round(z * 1.43) + 'px';
    return tony;
}

function paletaProUlozeni(t) {
    const m = odvodTony(t);
    return {
        primarni: m['--blue'], primarniHover: m['--blue-2'], svetla: m['--cyan'],
        akcent: m['--red'], text: m['--ink'], pozadi: m['--paper'], linka: m['--line'],
        naPrimarni: m['--on-blue'], naAkcentu: m['--on-red'], akcentText: m['--red-ink'],
        zaobleni: zaobleniZ(t)
    };
}

function hodnoceniKontrastu(k, minimum) {
    if (k >= 7) return 'AAA';
    if (k >= 4.5) return 'AA';
    if (k >= minimum) return 'AA velký text';
    return 'nedostatečný';
}

function kontrastPalety(t) {
    const b = efektivniBarvy(t);
    const primarniNaBile = kontrast(b.primarni, '#ffffff');
    const akcentNaBile = kontrast(b.akcent, '#ffffff');
    const naAkcentu = textNaBarve(b.akcent);
    const textNaAkcentu = kontrast(naAkcentu, b.akcent);
    const textNaPozadi = kontrast(b.text, b.pozadi);
    const textNaBile = kontrast(b.text, '#ffffff');
    const primarniNaPozadi = kontrast(b.primarni, b.pozadi);
    const polozky = [
        { klic: 'primarni', nazev: 'Bílý text na hlavní barvě', hodnota: primarniNaBile, minimum: MIN_KONTRAST_PRIMARNI },
        { klic: 'akcent', nazev: naAkcentu === '#ffffff' ? 'Bílý text na akcentu' : 'Tmavý text na akcentu', hodnota: textNaAkcentu, minimum: MIN_KONTRAST_AKCENT },
        { klic: 'text', nazev: 'Text na pozadí', hodnota: textNaPozadi, minimum: MIN_KONTRAST_TEXT }
    ].map(p => ({ ...p, ok: p.hodnota >= p.minimum, hodnoceni: hodnoceniKontrastu(p.hodnota, p.minimum) }));
    return {
        primarniNaBile, akcentNaBile, textNaAkcentu, naAkcentu, textNaPozadi, textNaBile, primarniNaPozadi,
        tlacitkaOk: primarniNaBile >= MIN_KONTRAST_PRIMARNI,
        akcentOk: textNaAkcentu >= MIN_KONTRAST_AKCENT,
        textOk: textNaPozadi >= MIN_KONTRAST_TEXT,
        splnuje: polozky.every(p => p.ok),
        polozky
    };
}

function opravKontrast(t) {
    const b = efektivniBarvy(t);
    const out = { ...t };
    out.primarni = zajistiKontrast(b.primarni, '#ffffff', MIN_KONTRAST_PRIMARNI);
    out.akcent = upravAkcent(b.akcent);
    out.text = zajistiKontrast(b.text, b.pozadi, MIN_KONTRAST_TEXT);
    if (kontrast(out.text, '#ffffff') < MIN_KONTRAST_TEXT) out.text = zajistiKontrast(out.text, '#ffffff', MIN_KONTRAST_TEXT);
    return out;
}

function analyzujPixely(data, sirka, vyska) {
    const celkem = sirka * vyska;
    const krok = Math.max(1, Math.floor(Math.sqrt(celkem / 40000)));
    const klicPx = i => ((data[i] >> 3) << 10) | ((data[i + 1] >> 3) << 5) | (data[i + 2] >> 3);

    const okrajPocty = new Map();
    let okrajCelkem = 0, okrajPruhledne = 0;
    const zapisOkraj = (x, y) => {
        const i = (y * sirka + x) * 4;
        okrajCelkem++;
        if (data[i + 3] < 200) { okrajPruhledne++; return; }
        const k = klicPx(i);
        okrajPocty.set(k, (okrajPocty.get(k) || 0) + 1);
    };
    for (let x = 0; x < sirka; x += krok) { zapisOkraj(x, 0); zapisOkraj(x, vyska - 1); }
    for (let y = 0; y < vyska; y += krok) { zapisOkraj(0, y); zapisOkraj(sirka - 1, y); }

    let pozadiLab = null, pozadiHex = null;
    if (okrajCelkem && okrajPruhledne / okrajCelkem < 0.5) {
        const nej = [...okrajPocty.entries()].sort((a, b) => b[1] - a[1])[0];
        if (nej && nej[1] / (okrajCelkem - okrajPruhledne) >= 0.45) {
            const k = nej[0];
            const rgb = [((k >> 10) & 31) * 8 + 4, ((k >> 5) & 31) * 8 + 4, (k & 31) * 8 + 4];
            pozadiLab = rgbNaLab(rgb[0], rgb[1], rgb[2]);
            pozadiHex = rgbNaHex(rgb);
        }
    }

    const barevne = [], neutralni = [];
    let pruhledne = 0, pozadi = 0, svetle = 0, vzorku = 0;
    for (let y = 0; y < vyska; y += krok) {
        for (let x = 0; x < sirka; x += krok) {
            const i = (y * sirka + x) * 4;
            vzorku++;
            if (data[i + 3] < 200) { pruhledne++; continue; }
            const lab = rgbNaLab(data[i], data[i + 1], data[i + 2]);
            if (pozadiLab && deltaE(lab, pozadiLab) < 9) { pozadi++; continue; }
            const C = Math.hypot(lab[1], lab[2]);
            if (lab[0] > 93 && C < 9) { svetle++; continue; }
            if (C < 11 || (lab[0] < 12 && C < 18)) { neutralni.push(lab); continue; }
            barevne.push(lab);
        }
    }

    const obsah = barevne.length + neutralni.length + svetle;
    const shluky = shlukuj(barevne, 6).map(s => {
        const [L, C, h] = labNaLch(s.lab);
        return { hex: lchNaHex(L, C, h), lab: s.lab, L, C, h, pocet: s.pocet, podil: obsah ? s.pocet / obsah : 0 };
    }).filter(s => s.podil >= 0.004 || s.pocet >= 12).sort((a, b) => b.pocet - a.pocet);

    let tmava = null, seda = null;
    const tmave = neutralni.filter(l => l[0] < 42);
    if (tmave.length) {
        const m = prumerLab(tmave);
        tmava = { hex: lchNaHex(...labNaLch(m)), lab: m, podil: obsah ? tmave.length / obsah : 0 };
    }
    const stredni = neutralni.filter(l => l[0] >= 42);
    if (stredni.length) {
        const m = prumerLab(stredni);
        seda = { hex: lchNaHex(...labNaLch(m)), lab: m, podil: obsah ? stredni.length / obsah : 0 };
    }

    return {
        barvy: shluky,
        tmava, seda,
        svetlePodil: obsah ? svetle / obsah : 0,
        pruhlednost: vzorku ? pruhledne / vzorku : 0,
        pozadi: pozadiHex,
        pozadiPodil: vzorku ? pozadi / vzorku : 0,
        obsahPodil: vzorku ? obsah / vzorku : 0
    };
}

function prumerLab(body) {
    let L = 0, a = 0, b = 0;
    for (const p of body) { L += p[0]; a += p[1]; b += p[2]; }
    const n = body.length || 1;
    return [L / n, a / n, b / n];
}

function shlukuj(body, kMax) {
    if (!body.length) return [];
    const hist = new Map();
    for (const p of body) {
        const [L, C, h] = labNaLch(p);
        const k = Math.floor(h / 20) * 10 + Math.min(3, Math.floor(L / 25)) * 2 + (C > 45 ? 1 : 0);
        const z = hist.get(k);
        if (z) { z.n++; z.L += p[0]; z.a += p[1]; z.b += p[2]; }
        else hist.set(k, { n: 1, L: p[0], a: p[1], b: p[2] });
    }
    const minimum = Math.max(2, body.length * 0.006);
    let centra = [...hist.values()].filter(z => z.n >= minimum).sort((a, b) => b.n - a.n)
        .map(z => [z.L / z.n, z.a / z.n, z.b / z.n]);
    const vybrana = [];
    for (const c of centra) {
        if (vybrana.every(v => deltaE(v, c) > 14)) vybrana.push(c);
        if (vybrana.length >= kMax) break;
    }
    centra = vybrana.length ? vybrana : [prumerLab(body)];

    let prirazeni = new Int32Array(body.length);
    for (let iter = 0; iter < 10; iter++) {
        const sumy = centra.map(() => [0, 0, 0, 0]);
        for (let i = 0; i < body.length; i++) {
            const p = body[i];
            let nej = 0, nejD = Infinity;
            for (let j = 0; j < centra.length; j++) {
                const c = centra[j];
                const d = (p[0] - c[0]) ** 2 + (p[1] - c[1]) ** 2 + (p[2] - c[2]) ** 2;
                if (d < nejD) { nejD = d; nej = j; }
            }
            prirazeni[i] = nej;
            const s = sumy[nej];
            s[0] += p[0]; s[1] += p[1]; s[2] += p[2]; s[3]++;
        }
        centra = centra.map((c, j) => sumy[j][3] ? [sumy[j][0] / sumy[j][3], sumy[j][1] / sumy[j][3], sumy[j][2] / sumy[j][3]] : c);
    }

    let vysledek = centra.map((c, j) => {
        const clenove = [];
        for (let i = 0; i < body.length; i++) if (prirazeni[i] === j) clenove.push(body[i]);
        if (!clenove.length) return null;
        const blizke = clenove.filter(p => deltaE(p, c) < 16);
        const jadro = blizke.length >= clenove.length * 0.3 ? blizke : clenove;
        jadro.sort((p, q) => Math.hypot(q[1], q[2]) - Math.hypot(p[1], p[2]));
        const horni = jadro.slice(0, Math.max(1, Math.ceil(jadro.length * 0.6)));
        return { lab: prumerLab(horni), pocet: clenove.length };
    }).filter(Boolean);

    let slouceno = true;
    while (slouceno) {
        slouceno = false;
        outer: for (let i = 0; i < vysledek.length; i++) {
            for (let j = i + 1; j < vysledek.length; j++) {
                if (deltaE(vysledek[i].lab, vysledek[j].lab) < 12) {
                    const a = vysledek[i], b = vysledek[j];
                    const vetsi = a.pocet >= b.pocet ? a : b;
                    vysledek[i] = { lab: vetsi.lab, pocet: a.pocet + b.pocet };
                    vysledek.splice(j, 1);
                    slouceno = true;
                    break outer;
                }
            }
        }
    }
    return vysledek;
}

function generovanyAkcent(primarniHex) {
    const [, , H] = hexNaLch(primarniHex);
    if (H < 75 || H >= 340) return lchNaHex(46, 40, 222);
    if (H < 115) return lchNaHex(50, 72, 33);
    if (H < 200) return lchNaHex(64, 74, 62);
    if (H < 300) return lchNaHex(53, 76, 32);
    return lchNaHex(56, 70, 358);
}

function tonovyAkcent(primarniHex) {
    const [L, C, H] = hexNaLch(primarniHex);
    return lchNaHex(Math.min(58, L + 22), Math.max(C, 50), (H + 12) % 360);
}

function hlubokaVerze(hex) {
    const [, C, H] = hexNaLch(hex);
    return lchNaHex(22, Math.min(C, 38), H);
}

function grafitZ(tmavaHex) {
    if (!tmavaHex) return lchNaHex(18, 2.5, 250);
    const [L, C, H] = hexNaLch(tmavaHex);
    return lchNaHex(Math.max(14, Math.min(L, 26)), Math.min(C, 4), C < 1 ? 250 : H);
}

function sestavPaletu(nazev, popis, primarniPuvodni, akcentPuvodni, zaklad) {
    const primarni = zajistiKontrast(primarniPuvodni, '#ffffff', MIN_KONTRAST_PRIMARNI);
    const akcent = upravAkcent(akcentPuvodni);
    const pozadi = papirZ(primarni);
    const text = inkoustZ(primarni);
    const posunP = deltaEHex(primarni, primarniPuvodni);
    const posunA = deltaEHex(akcent, akcentPuvodni);
    return {
        nazev, popis, primarni, akcent, pozadi, text,
        upraveno: { primarni: posunP > 1.5, akcent: posunA > 1.5 },
        skore: zaklad - posunP / 40 - posunA / 70
    };
}

function navrhniPalety(an) {
    const palety = [];
    const vsechnyBarevne = an.barvy.filter((b, i) => b.C >= 14 && (b.podil >= 0.02 || i === 0));
    const barvy = vsechnyBarevne.filter(b => b.L >= 30 || b.C >= 45);
    const tmaveBarevne = vsechnyBarevne.filter(b => !barvy.includes(b)).sort((a, b) => b.podil - a.podil)[0];
    let tmava = an.tmava && an.tmava.podil >= 0.04 ? an.tmava : null;
    if (tmaveBarevne && (!tmava || tmaveBarevne.podil > tmava.podil)) tmava = { hex: tmaveBarevne.hex, podil: tmaveBarevne.podil, barevna: true };
    const vaha = b => Math.pow(b.podil, 0.55) * (0.45 + Math.min(b.C, 75) / 75);
    const serazene = [...barvy].sort((a, b) => vaha(b) - vaha(a));

    if (serazene.length) {
        const hlavni = serazene[0];
        const druha = serazene.slice(1).find(b => rozdilOdstinu(b.h, hlavni.h) > 28 || Math.abs(b.L - hlavni.L) > 28);
        const hlavniPotrebujeTmavit = deltaEHex(zajistiKontrast(hlavni.hex, '#ffffff', MIN_KONTRAST_PRIMARNI), hlavni.hex) > 16;

        if (druha) {
            palety.push(sestavPaletu('Podle loga', 'Hlavní a doplňková barva přímo z loga', hlavni.hex, druha.hex, 1.25));
            palety.push(sestavPaletu('Prohozené role', 'Doplňková barva loga jako hlavní', druha.hex, hlavni.hex, 0.95 + (hlavniPotrebujeTmavit ? 0.25 : 0)));
        } else {
            palety.push(sestavPaletu('Podle loga', 'Barva loga s doplňkovým akcentem', hlavni.hex, generovanyAkcent(hlavni.hex), 1.15));
        }

        if (tmava) {
            palety.push(sestavPaletu('Tmavý základ', 'Tmavá z loga, barva loga jako akcent', tmava.barevna ? tmava.hex : grafitZ(tmava.hex), hlavni.hex, 0.7 + (hlavniPotrebujeTmavit ? 0.5 : 0) + Math.min(0.15, tmava.podil * 0.4)));
        } else {
            palety.push(druha
                ? sestavPaletu('Hloubková', 'Sytý tmavý odstín loga a doplňková barva jako akcent', hlubokaVerze(hlavni.hex), druha.hex, 0.62 + (hlavniPotrebujeTmavit ? 0.5 : 0))
                : sestavPaletu('Hloubková', 'Sytý tmavý odstín loga a barva loga jako akcent', hlubokaVerze(hlavni.hex), hlavni.hex, 0.7 + (hlavniPotrebujeTmavit ? 0.5 : 0)));
        }
        palety.push(sestavPaletu('Tónová', 'Jedna barva ve dvou odstínech', hlavni.hex, tonovyAkcent(zajistiKontrast(hlavni.hex, '#ffffff', MIN_KONTRAST_PRIMARNI)), 0.55));
        if (!druha) {
            palety.push(sestavPaletu('S červeným akcentem', 'Barva loga a výrazná červená GuestBooku', hlavni.hex, VYCHOZI.akcent, 0.5));
        }
    } else if (tmava && tmava.barevna) {
        palety.push(sestavPaletu('Podle loga', 'Tmavá barva loga s doplňkovým akcentem', tmava.hex, generovanyAkcent(tmava.hex), 1.1));
        palety.push(sestavPaletu('S červeným akcentem', 'Barva loga a výrazná červená GuestBooku', tmava.hex, VYCHOZI.akcent, 0.9));
        palety.push(sestavPaletu('Tónová', 'Jedna barva ve dvou odstínech', tmava.hex, tonovyAkcent(tmava.hex), 0.6));
    } else {
        const zaklad = grafitZ(an.tmava ? an.tmava.hex : null);
        palety.push(sestavPaletu('Grafit a červená', 'Neutrální logo s výrazným akcentem', zaklad, VYCHOZI.akcent, 1));
        palety.push(sestavPaletu('Grafit a modrá', 'Klidná, firemní kombinace', zaklad, lchNaHex(48, 58, 268), 0.9));
        palety.push(sestavPaletu('Grafit a zelená', 'Svěží a přírodní', zaklad, lchNaHex(52, 52, 150), 0.8));
        palety.push(sestavPaletu('Grafit a oranžová', 'Energická a přátelská', zaklad, lchNaHex(60, 72, 55), 0.75));
    }

    const unikatni = [];
    for (const p of palety.sort((a, b) => b.skore - a.skore)) {
        if (unikatni.some(u => deltaEHex(u.primarni, p.primarni) < 6 && deltaEHex(u.akcent, p.akcent) < 6)) continue;
        unikatni.push(p);
    }
    return unikatni.slice(0, 5);
}

function upozorneniLoga(an) {
    const out = [];
    const svetle = an.svetlePodil > 0.7 && an.barvy.length === 0 && !(an.tmava && an.tmava.podil > 0.1);
    if (svetle) out.push({ kod: 'svetle-logo', text: 'Logo je převážně bílé nebo velmi světlé – na bílé hlavičce kiosku nebude dobře vidět. Doporučujeme tmavou verzi loga.' });
    if (an.obsahPodil < 0.02) out.push({ kod: 'prazdne-logo', text: 'V obrázku jsme nenašli téměř žádný obsah. Zkontrolujte, že jde o správný soubor.' });
    return out;
}

function vysledekZAnalyzy(an) {
    const palety = navrhniPalety(an);
    const prvni = palety[0];
    const vysledek = {
        primarni: prvni.primarni,
        akcent: prvni.akcent,
        pozadi: prvni.pozadi,
        text: prvni.text,
        palety: palety.map(p => ({ nazev: p.nazev, popis: p.popis, primarni: p.primarni, akcent: p.akcent, pozadi: p.pozadi, text: p.text, upraveno: p.upraveno, zdroj: 'logo' })),
        barvyLoga: an.barvy.slice(0, 6).map(b => ({ hex: b.hex, podil: Math.round(b.podil * 1000) / 1000 })),
        jednobarevne: an.barvy.filter(b => b.C >= 14 && b.podil >= 0.02).length === 0,
        pruhledne: an.pruhlednost > 0.05,
        upozorneni: upozorneniLoga(an)
    };
    if (an.tmava) vysledek.barvyLoga.push({ hex: an.tmava.hex, podil: Math.round(an.tmava.podil * 1000) / 1000 });
    vysledek.kontrast = kontrastPalety(vysledek);
    vysledek.paleta = paletaProUlozeni(vysledek);
    return vysledek;
}

function paletaZPixelu(data, sirka, vyska) {
    return vysledekZAnalyzy(analyzujPixely(data, sirka, vyska));
}

function pixelyZDataUrl(dataUrl, dokument, maxRozmer) {
    const doc = dokument || document;
    const max = maxRozmer || 180;
    return new Promise(resolve => {
        if (!dataUrl) return resolve(null);
        const img = new (doc.defaultView || window).Image();
        img.onload = () => {
            try {
                let w = img.naturalWidth || 0, h = img.naturalHeight || 0;
                if (!w || !h) { w = 512; h = 512; }
                const m = Math.min(1, max / Math.max(w, h));
                const cw = Math.max(1, Math.round(w * m)), ch = Math.max(1, Math.round(h * m));
                const c = doc.createElement('canvas');
                c.width = cw; c.height = ch;
                const ctx = c.getContext('2d', { willReadFrequently: true });
                ctx.clearRect(0, 0, cw, ch);
                ctx.drawImage(img, 0, 0, cw, ch);
                const d = ctx.getImageData(0, 0, cw, ch);
                resolve({ data: d.data, sirka: cw, vyska: ch });
            } catch (e) { resolve(null); }
        };
        img.onerror = () => resolve(null);
        img.src = dataUrl;
    });
}

async function paletaZObrazku(dataUrl, dokument) {
    const px = await pixelyZDataUrl(dataUrl, dokument);
    if (!px) return null;
    return paletaZPixelu(px.data, px.sirka, px.vyska);
}

function maBarvy(t) { return !!(t && normalizujHex(t.primarni)); }

function jeLokalniPismo(nazev) { return /^funnel (display|sans)$/i.test(String(nazev || '').trim()); }

function jePlatnyNazevPisma(v) { return typeof v === 'string' && /^[A-Za-z0-9][A-Za-z0-9 \-]{1,38}$/.test(v.trim()); }

function pismoStack(nazev) {
    if (!jePlatnyNazevPisma(nazev) || /^funnel display$/i.test(nazev.trim())) return PISMO_ZAKLAD;
    return "'" + nazev.trim() + "', " + PISMO_ZAKLAD;
}

function slugPisma(nazev) { return String(nazev || '').trim().toLowerCase().replace(/[^a-z0-9]+/g, '-'); }

function googleUrlyPisma(nazev) {
    const rodina = encodeURIComponent(nazev.trim()).replace(/%20/g, '+');
    const kur = KURATOROVANA_PISMA.find(p => p.nazev.toLowerCase() === nazev.trim().toLowerCase());
    const vahy = [kur && kur.vahy, '400;500;600;700;800', '400;600;700', '400;700', null].filter((v, i, a) => v !== undefined && a.indexOf(v) === i);
    return vahy.map(v => 'https://fonts.googleapis.com/css2?family=' + rodina + (v ? ':wght@' + v : '') + '&display=swap');
}

function nactiPismo(dokument, nazev, volby) {
    const doc = dokument || document;
    if (!jePlatnyNazevPisma(nazev) || jeLokalniPismo(nazev)) return;
    const id = 'pismo-' + slugPisma(nazev);
    if (doc.getElementById(id)) return;
    const o = volby || {};
    let lokalniCss = null;
    if (o.konfigDir) {
        try {
            const fs = require('fs'), path = require('path');
            const c = path.join(o.konfigDir, 'pisma', slugPisma(nazev), 'pismo.css');
            if (fs.existsSync(c)) lokalniCss = require('url').pathToFileURL(c).href;
        } catch (e) {}
    }
    const urly = lokalniCss ? [lokalniCss] : googleUrlyPisma(nazev);
    let i = 0;
    const zkus = () => {
        if (i >= urly.length) return;
        const l = doc.createElement('link');
        l.rel = 'stylesheet';
        l.id = id;
        l.href = urly[i++];
        l.onerror = () => { l.remove(); zkus(); };
        doc.head.appendChild(l);
    };
    zkus();
}

function aplikujTema(koren, t, volby) {
    const el = koren || document.documentElement;
    const tony = odvodTony(t || {});
    for (const [k, v] of Object.entries(tony)) el.style.setProperty(k, v);
    const font = t && jePlatnyNazevPisma(t.font) ? t.font.trim() : null;
    el.style.setProperty('--font-ui', pismoStack(font));
    el.style.setProperty('--font-text', font && !/^funnel display$/i.test(font) ? pismoStack(font) : PISMO_TEXT);
    if (font) nactiPismo(el.ownerDocument, font, volby);
    return tony;
}

module.exports = {
    VYCHOZI, VYCHOZI_TONY, KURATOROVANA_PISMA,
    MIN_KONTRAST_PRIMARNI, MIN_KONTRAST_AKCENT, MIN_KONTRAST_TEXT,
    PISMO_ZAKLAD, PISMO_TEXT,
    normalizujHex, jeHex, hexNaRgb, rgbNaHex, hexNaLch, lchNaHex, deltaEHex,
    kontrast, zajistiKontrast, textNaBarve, upravAkcent, akcentJakoText,
    efektivniBarvy, odvodTony, paletaProUlozeni, kontrastPalety, opravKontrast,
    papirZ, inkoustZ, linkaZ, generovanyAkcent,
    analyzujPixely, navrhniPalety, vysledekZAnalyzy, paletaZPixelu, pixelyZDataUrl, paletaZObrazku,
    maBarvy, jeVychoziPaleta, jeLokalniPismo, jePlatnyNazevPisma, pismoStack, slugPisma, googleUrlyPisma, nactiPismo, aplikujTema
};
