const PISMO = "'Funnel Display','Segoe UI',sans-serif";
const PISMO_TEXT = "'Funnel Sans','Segoe UI',sans-serif";
const INK = '#454142';
const MUTED = '#6b7482';
const LINE = '#E3E8EF';
const PAPER = '#F4F6F9';

function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function hex(v, vychozi) {
    return /^#[0-9a-fA-F]{6}$/.test(String(v || '')) ? String(v).toUpperCase() : vychozi;
}

function jas(barva) {
    const [r, g, b] = [1, 3, 5].map(i => parseInt(barva.slice(i, i + 2), 16) / 255).map(c => c <= .03928 ? c / 12.92 : Math.pow((c + .055) / 1.055, 2.4));
    return .2126 * r + .7152 * g + .0722 * b;
}

function michej(barva, s, podil) {
    const a = [1, 3, 5].map(i => parseInt(barva.slice(i, i + 2), 16));
    const b = [1, 3, 5].map(i => parseInt(s.slice(i, i + 2), 16));
    return '#' + a.map((x, i) => Math.round(x * podil + b[i] * (1 - podil)).toString(16).padStart(2, '0')).join('').toUpperCase();
}

function pripravZnacku(z = {}) {
    const primarni = hex(z.primarni, '#00205B');
    const akcent = hex(z.akcent, '#EE2737');
    const svetla = jas(primarni) > .42;
    return {
        firma: String(z.firma || '').trim(),
        primarni, akcent,
        naPrimarni: svetla ? '#1B1B1F' : '#FFFFFF',
        naPrimarniTlumene: svetla ? 'rgba(0,0,0,.62)' : 'rgba(255,255,255,.72)',
        nadpis: svetla ? '#1B1B1F' : primarni,
        tint: michej(primarni, '#FFFFFF', .06),
        logoCid: z.logoCid || null,
        logoPomer: Number(z.logoPomer) || 1
    };
}

function inicialy(t) {
    const c = String(t || '').trim().split(/\s+/).filter(Boolean);
    if (!c.length) return 'GB';
    return ((c[0][0] || '') + (c.length > 1 ? c[c.length - 1][0] : '')).toUpperCase();
}

function krizek(barva) {
    const sirky = [7, 2, 2, 2, 7];
    const bunka = (sirka, vyska, plna) => `<td width="${sirka}" height="${vyska}" style="width:${sirka}px;height:${vyska}px;font-size:0;line-height:0;${plna ? `background:${barva};` : ''}"${plna ? ` bgcolor="${barva}"` : ''}></td>`;
    const radky = sirky.map((vyska, r) => '<tr>' + sirky.map((sirka, c) => bunka(sirka, vyska, (c === 2 && (r === 0 || r === 4)) || (r === 2 && (c === 0 || c === 4)))).join('') + '</tr>').join('');
    return `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="border-collapse:collapse;">${radky}</table>`;
}

function hlavicka(z) {
    const nazev = z.firma || 'GuestBook';
    const siroke = z.logoCid && z.logoPomer > 1.6;
    let dlazdice;
    if (siroke) {
        const v = 34, s = Math.min(190, Math.round(v * z.logoPomer));
        const vv = Math.round(s / z.logoPomer);
        dlazdice = `<img src="cid:${esc(z.logoCid)}" width="${s}" height="${vv}" alt="${esc(nazev)}" style="display:block;width:${s}px;height:${vv}px;border:0;">`;
    } else if (z.logoCid) {
        dlazdice = `<img src="cid:${esc(z.logoCid)}" width="40" height="40" alt="${esc(nazev)}" style="display:block;width:40px;height:40px;object-fit:contain;border:0;">`;
    } else {
        dlazdice = `<span style="display:block;width:40px;height:40px;line-height:40px;text-align:center;font-family:${PISMO};font-size:16px;font-weight:800;color:${z.primarni};">${esc(inicialy(z.firma))}</span>`;
    }
    const popis = siroke
        ? `<div style="font-size:13px;line-height:18px;color:${z.naPrimarniTlumene};">Recepce · kniha návštěv</div>`
        : `<div style="font-size:16px;line-height:20px;font-weight:700;color:${z.naPrimarni};">${esc(nazev)}</div>
<div style="font-size:12.5px;line-height:18px;color:${z.naPrimarniTlumene};padding-top:2px;">Recepce · kniha návštěv</div>`;
    return `<tr><td class="gb-hlava" style="background:${z.primarni};padding:22px 32px;border-radius:14px 14px 0 0;" bgcolor="${z.primarni}">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>
<td style="vertical-align:middle;width:1%;"><table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr><td style="background:#FFFFFF;border-radius:11px;padding:${siroke ? '9px 14px' : '6px'};" bgcolor="#FFFFFF">${dlazdice}</td></tr></table></td>
<td style="vertical-align:middle;padding-left:16px;font-family:${PISMO};">${popis}</td>
<td width="24" align="right" style="width:24px;vertical-align:middle;">${krizek(z.akcent)}</td>
</tr></table>
</td></tr>
<tr><td style="background:${z.akcent};height:3px;font-size:0;line-height:0;" bgcolor="${z.akcent}">&nbsp;</td></tr>`;
}

function paticka(z, poznamka) {
    const nazev = z.firma || 'GuestBook';
    return `<tr><td class="gb-pata" style="padding:22px 32px 26px;border-top:1px solid ${LINE};font-family:${PISMO_TEXT};font-size:12.5px;line-height:19px;color:${MUTED};">
${poznamka ? esc(poznamka) + '<br>' : ''}Zprávu odeslal systém evidence návštěv ${esc(nazev.replace(/\.+$/, ''))}. Na tento e-mail prosím neodpovídejte.
</td></tr>`;
}

function stranka({ znacka, titulek, nahled, obsah, poznamka }) {
    const z = znacka;
    return `<!DOCTYPE html>
<html lang="cs" xmlns="http://www.w3.org/1999/xhtml">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="x-apple-disable-message-reformatting">
<meta name="color-scheme" content="light">
<meta name="supported-color-schemes" content="light">
<title>${esc(titulek)}</title>
<style>
body{margin:0;padding:0;width:100%;-webkit-text-size-adjust:100%;-ms-text-size-adjust:100%;}
table{border-collapse:collapse;}
img{border:0;outline:none;text-decoration:none;-ms-interpolation-mode:bicubic;}
a{color:${z.primarni};}
@media only screen and (max-width:620px){
.gb-obal{padding:0 !important;}
.gb-karta{width:100% !important;max-width:100% !important;border-radius:0 !important;border-left:0 !important;border-right:0 !important;}
.gb-hlava{border-radius:0 !important;padding:18px 20px !important;}
.gb-telo{padding:26px 20px 8px !important;}
.gb-pata{padding:20px 20px 24px !important;}
.gb-h1{font-size:24px !important;line-height:30px !important;}
.gb-dlazdice{display:block !important;width:100% !important;padding:0 0 10px !important;}
.gb-stitek{display:block !important;width:auto !important;padding:0 0 2px !important;}
.gb-hodnota{display:block !important;width:auto !important;padding:0 0 12px !important;}
.gb-skryt{display:none !important;}
}
</style>
</head>
<body style="margin:0;padding:0;background:${PAPER};" bgcolor="${PAPER}">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;mso-hide:all;">${esc(nahled)}&#8199;&#65279;&#847;&#8199;&#65279;&#847;&#8199;&#65279;&#847;&#8199;&#65279;&#847;</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:${PAPER};" bgcolor="${PAPER}">
<tr><td class="gb-obal" align="center" style="padding:32px 16px;">
<table role="presentation" class="gb-karta" width="600" cellpadding="0" cellspacing="0" border="0" style="width:600px;max-width:600px;background:#FFFFFF;border:1px solid ${LINE};border-radius:14px;" bgcolor="#FFFFFF">
${hlavicka(z)}
<tr><td class="gb-telo" style="padding:34px 32px 10px;font-family:${PISMO};color:${INK};">
${obsah}
</td></tr>
${paticka(z, poznamka)}
</table>
</td></tr>
</table>
</body>
</html>`;
}

function stitekNad(z, text) {
    return `<div style="font-family:${PISMO};font-size:12px;line-height:16px;font-weight:700;letter-spacing:.9px;text-transform:uppercase;color:${z.akcent};padding-bottom:10px;">${esc(text)}</div>`;
}

function nadpis(z, text) {
    return `<h1 class="gb-h1" style="margin:0;font-family:${PISMO};font-size:28px;line-height:34px;font-weight:700;color:${z.nadpis};letter-spacing:-.2px;">${esc(text)}</h1>`;
}

function odstavec(text, styl = '') {
    return `<p style="margin:14px 0 0;font-family:${PISMO_TEXT};font-size:15.5px;line-height:24px;color:${INK};${styl}">${esc(text)}</p>`;
}

function radkyUdaju(z, radky) {
    const r = radky.filter(x => x && x[1] !== undefined && x[1] !== null && String(x[1]).trim() !== '');
    if (!r.length) return '';
    return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin-top:4px;">${r.map(([k, v], i) => `<tr>
<td class="gb-stitek" width="150" style="width:150px;padding:11px 12px 11px 0;${i ? `border-top:1px solid ${LINE};` : ''}font-family:${PISMO};font-size:13.5px;line-height:20px;color:${MUTED};vertical-align:top;">${esc(k)}</td>
<td class="gb-hodnota" style="padding:11px 0;${i ? `border-top:1px solid ${LINE};` : ''}font-family:${PISMO};font-size:15px;line-height:21px;font-weight:600;color:${INK};vertical-align:top;">${esc(v)}</td>
</tr>`).join('')}</table>`;
}

function kartaOsoby(z, { jmeno, podtitulek, radky }) {
    return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin-top:24px;border:1px solid ${LINE};border-radius:12px;">
<tr><td style="padding:20px 22px 6px;">
<table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>
<td width="48" style="width:48px;vertical-align:middle;"><div style="width:48px;height:48px;line-height:48px;border-radius:24px;background:${z.tint};text-align:center;font-family:${PISMO};font-size:17px;font-weight:700;color:${z.nadpis};">${esc(inicialy(jmeno))}</div></td>
<td style="padding-left:14px;vertical-align:middle;font-family:${PISMO};">
<div style="font-size:19px;line-height:24px;font-weight:700;color:${INK};">${esc(jmeno)}</div>
${podtitulek ? `<div style="font-size:14px;line-height:20px;color:${MUTED};padding-top:2px;">${esc(podtitulek)}</div>` : ''}
</td></tr></table>
</td></tr>
<tr><td style="padding:8px 22px 12px;">${radkyUdaju(z, radky)}</td></tr>
</table>`;
}

function upozorneni(z, text, typ = 'info') {
    const barvy = { info: [z.tint, z.nadpis], warn: ['#FDF5E6', '#8A5A00'], bad: ['#FDECEE', '#A11624'], ok: ['#E8F6EE', '#0E6B39'] }[typ] || [z.tint, z.nadpis];
    return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin-top:22px;"><tr><td style="background:${barvy[0]};border-radius:11px;padding:14px 16px;font-family:${PISMO_TEXT};font-size:14px;line-height:21px;color:${barvy[1]};" bgcolor="${barvy[0]}">${esc(text)}</td></tr></table>`;
}

function textovaVerze(casti) {
    return casti.filter(x => x !== null && x !== undefined && x !== '').join('\n') + '\n';
}

function hostiteliNavsteva({ znacka, hostitel, navstevnik, ucel, cas, misto }) {
    const z = pripravZnacku(znacka);
    const jmeno = navstevnik.jmeno || 'Návštěvník';
    const firma = navstevnik.spolecnost || '';
    const kde = misto || 'Na recepci' + (z.firma ? ' ' + z.firma : '');
    const radky = [
        ['Čas příchodu', cas],
        ['Účel návštěvy', ucel],
        ['Kde čeká', kde],
        ['Telefon', navstevnik.telefon],
        ['E-mail', navstevnik.email]
    ];
    const obsah = stitekNad(z, 'Návštěva na recepci')
        + nadpis(z, 'Přišla vám návštěva')
        + odstavec('Dobrý den, na recepci na vás právě čeká návštěva. Vyzvedněte si ji prosím, nebo dejte recepci vědět, kdy dorazíte.')
        + kartaOsoby(z, { jmeno, podtitulek: firma, radky })
        + upozorneni(z, 'Návštěvu nečekáte nebo za ní nemůžete přijít? Dejte prosím vědět recepci.')
        + '<div style="height:24px;line-height:24px;font-size:0;">&nbsp;</div>';
    return {
        predmet: 'Přišla vám návštěva: ' + jmeno + (firma ? ' (' + firma + ')' : ''),
        html: stranka({ znacka: z, titulek: 'Přišla vám návštěva', nahled: jmeno + (firma ? ', ' + firma : '') + ' na vás čeká – ' + kde.toLowerCase(), obsah }),
        text: textovaVerze([
            'Dobrý den,', '', 'na recepci na vás právě čeká návštěva.', '',
            'Návštěvník: ' + jmeno, firma ? 'Společnost: ' + firma : '', 'Čas příchodu: ' + cas,
            ucel ? 'Účel návštěvy: ' + ucel : '', 'Kde čeká: ' + kde,
            navstevnik.telefon ? 'Telefon: ' + navstevnik.telefon : '', navstevnik.email ? 'E-mail: ' + navstevnik.email : '', '',
            'Návštěvu nečekáte nebo za ní nemůžete přijít? Dejte prosím vědět recepci.', '', '--', 'Zprávu odeslal systém evidence návštěv ' + (z.firma || 'GuestBook').replace(/\.+$/, '') + '.'
        ])
    };
}

function gdprBlok(z, gdprText) {
    if (!gdprText) return { html: '', text: '' };
    const odstavce = String(gdprText).split(/\n\s*\n/).map(o => o.trim()).filter(Boolean);
    const [titulek, ...zbytek] = odstavce.length > 1 && odstavce[0].length < 90 ? odstavce : ['Ochrana osobních údajů', ...odstavce];
    const html = `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin-top:28px;"><tr><td style="background:${PAPER};border-radius:12px;padding:18px 20px 6px;" bgcolor="${PAPER}">
<div style="font-family:${PISMO};font-size:13px;line-height:18px;font-weight:700;letter-spacing:.6px;text-transform:uppercase;color:${MUTED};">${esc(titulek)}</div>
${zbytek.map(o => `<p style="margin:10px 0 12px;font-family:${PISMO_TEXT};font-size:13px;line-height:20px;color:${MUTED};">${esc(o).replace(/\n/g, '<br>')}</p>`).join('')}
</td></tr></table>`;
    return { html, text: titulek + '\n\n' + zbytek.join('\n\n') };
}

function navstevnikovi({ znacka, navstevnik, hostitel, ucel, cas, gdprText }) {
    const z = pripravZnacku(znacka);
    const firma = z.firma || 'naší společnosti';
    const g = gdprBlok(z, gdprText);
    const radky = [
        ['Datum a čas', cas],
        ['Navštěvujete', hostitel ? hostitel.jmeno + (hostitel.oddeleni ? ' · ' + hostitel.oddeleni : '') : null],
        ['Účel návštěvy', ucel],
        ['Společnost', navstevnik.spolecnost]
    ];
    const obsah = stitekNad(z, 'Potvrzení návštěvy')
        + nadpis(z, 'Vítejte u nás')
        + odstavec('Děkujeme za registraci v knize návštěv' + (z.firma ? ' společnosti ' + z.firma.replace(/\.+$/, '') + '.' : '.') + ' Váš příchod jsme zaznamenali, níže najdete jeho shrnutí.')
        + kartaOsoby(z, { jmeno: navstevnik.jmeno, podtitulek: navstevnik.email, radky })
        + upozorneni(z, 'Při odchodu se prosím odhlaste na kiosku u recepce. Pomůžete nám mít přehled o tom, kdo je v budově.')
        + g.html
        + '<div style="height:24px;line-height:24px;font-size:0;">&nbsp;</div>';
    return {
        predmet: 'Potvrzení návštěvy – ' + (z.firma || 'recepce'),
        html: stranka({ znacka: z, titulek: 'Potvrzení návštěvy', nahled: 'Váš příchod jsme zaznamenali ' + cas + '. Při odchodu se prosím odhlaste na kiosku.', obsah, poznamka: 'Tento e-mail jste obdržel(a), protože jste se zaregistroval(a) na recepci ' + firma.replace(/\.+$/, '') + '.' }),
        text: textovaVerze([
            'Vítejte u nás', '',
            'Děkujeme, že jste se zaregistroval(a) v knize návštěv. Váš příchod jsme zaznamenali.', '',
            'Datum a čas: ' + cas, hostitel ? 'Navštěvujete: ' + hostitel.jmeno : '', ucel ? 'Účel návštěvy: ' + ucel : '', '',
            'Při odchodu se prosím odhlaste na kiosku u recepce.', '', g.text, '', '--', 'Zprávu odeslal systém evidence návštěv ' + (z.firma || 'GuestBook').replace(/\.+$/, '') + '.'
        ])
    };
}

function dlazdice(z, popis, hodnota, zvyraznit, poradi) {
    const odsazeni = poradi === 0 ? '0 6px 0 0' : poradi === 2 ? '0 0 0 6px' : '0 3px';
    return `<td class="gb-dlazdice" width="33%" style="width:33%;padding:${odsazeni};vertical-align:top;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr><td style="background:${zvyraznit ? z.primarni : z.tint};border-radius:12px;padding:16px 16px 14px;" bgcolor="${zvyraznit ? z.primarni : z.tint}">
<div style="font-family:${PISMO};font-size:12.5px;line-height:17px;font-weight:600;color:${zvyraznit ? z.naPrimarniTlumene : MUTED};">${esc(popis)}</div>
<div style="font-family:${PISMO};font-size:26px;line-height:34px;font-weight:700;white-space:nowrap;color:${zvyraznit ? z.naPrimarni : z.nadpis};padding-top:4px;">${esc(hodnota)}</div>
</td></tr></table></td>`;
}

function tabulkaOsob(z, osoby, sloupce) {
    if (!osoby.length) return `<p style="margin:10px 0 0;font-family:${PISMO_TEXT};font-size:14px;line-height:21px;color:${MUTED};">Nikdo.</p>`;
    const th = (t, skryt, zarovnat) => `<th ${skryt ? 'class="gb-skryt" ' : ''}align="${zarovnat || 'left'}" style="padding:9px 10px;border-bottom:1px solid ${LINE};font-family:${PISMO};font-size:11.5px;line-height:15px;font-weight:700;letter-spacing:.5px;text-transform:uppercase;color:${MUTED};text-align:${zarovnat || 'left'};">${esc(t)}</th>`;
    const td = (t, { skryt, zarovnat, tucne, maly } = {}) => `<td ${skryt ? 'class="gb-skryt" ' : ''}align="${zarovnat || 'left'}" style="padding:10px;border-bottom:1px solid ${LINE};font-family:${PISMO};font-size:${maly ? 13 : 14}px;line-height:19px;color:${tucne ? INK : MUTED};${tucne ? 'font-weight:600;' : ''}vertical-align:top;white-space:${zarovnat ? 'nowrap' : 'normal'};">${t}</td>`;
    return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin-top:10px;">
<tr>${sloupce.map(s => th(s.nazev, s.skryt, s.zarovnat)).join('')}</tr>
${osoby.map(o => '<tr>' + sloupce.map(s => td(s.hodnota(o), s)).join('') + '</tr>').join('')}
</table>`;
}

function denniPrehled({ znacka, nadpisObdobi, datumText, prichody, vBudove, prumernyPobyt }) {
    const z = pripravZnacku(znacka);
    const osobaBunka = o => `<span style="color:${INK};font-weight:600;">${esc(o.jmeno)}</span>${o.spolecnost ? `<br><span style="font-size:12.5px;color:${MUTED};font-weight:400;">${esc(o.spolecnost)}</span>` : ''}`;
    const sloupcePrichody = [
        { nazev: 'Návštěvník', hodnota: osobaBunka, tucne: true },
        { nazev: 'Hostitel', hodnota: o => esc(o.hostitel || '–'), skryt: true, maly: true },
        { nazev: 'Příchod', hodnota: o => esc(o.prichod || '–'), zarovnat: 'right' },
        { nazev: 'Odchod', hodnota: o => esc(o.odchod || 'v budově'), zarovnat: 'right' }
    ];
    const sloupceBudova = [
        { nazev: 'Návštěvník', hodnota: osobaBunka, tucne: true },
        { nazev: 'Hostitel', hodnota: o => esc(o.hostitel || '–'), skryt: true, maly: true },
        { nazev: 'V budově od', hodnota: o => esc(o.prichod || '–'), zarovnat: 'right' }
    ];
    const pocet = prichody.length;
    const tvar = pocet === 1 ? 'návštěva' : pocet >= 2 && pocet <= 4 ? 'návštěvy' : 'návštěv';
    const obsah = stitekNad(z, 'Denní přehled recepce')
        + nadpis(z, nadpisObdobi)
        + odstavec(datumText + ' · ' + pocet + ' ' + tvar + (vBudove.length ? ', ' + vBudove.length + ' ' + (vBudove.length === 1 ? 'osoba je' : vBudove.length <= 4 ? 'osoby jsou' : 'osob je') + ' stále v budově.' : ', v budově nikdo nezůstal.'), `color:${MUTED};`)
        + `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin-top:22px;"><tr>
${dlazdice(z, 'Příchodů', String(pocet), true, 0)}${dlazdice(z, 'Stále v budově', String(vBudove.length), false, 1)}${dlazdice(z, 'Průměrný pobyt', prumernyPobyt || '–', false, 2)}
</tr></table>`
        + `<h2 style="margin:30px 0 0;font-family:${PISMO};font-size:17px;line-height:22px;font-weight:700;color:${z.nadpis};">Stále v budově</h2>`
        + tabulkaOsob(z, vBudove, sloupceBudova)
        + (vBudove.length ? upozorneni(z, 'Pokud už některá z těchto osob odešla, zapište jí prosím odchod ve správě návštěv.', 'warn') : '')
        + `<h2 style="margin:30px 0 0;font-family:${PISMO};font-size:17px;line-height:22px;font-weight:700;color:${z.nadpis};">Kdo přišel</h2>`
        + tabulkaOsob(z, prichody, sloupcePrichody)
        + '<div style="height:24px;line-height:24px;font-size:0;">&nbsp;</div>';
    const radek = (o, sOdchodem) => '- ' + o.jmeno + (o.spolecnost ? ' (' + o.spolecnost + ')' : '') + ', příchod ' + (o.prichod || '–') + (sOdchodem ? ', odchod ' + (o.odchod || 'v budově') : '') + (o.hostitel ? ', hostitel ' + o.hostitel : '');
    return {
        predmet: 'Denní přehled návštěv – ' + datumText + ' (' + pocet + ' ' + tvar + ')',
        html: stranka({ znacka: z, titulek: 'Denní přehled návštěv', nahled: pocet + ' ' + tvar + ', v budově zůstává ' + vBudove.length, obsah }),
        text: textovaVerze([
            nadpisObdobi + ' – ' + datumText, '', 'Příchodů: ' + pocet, 'Stále v budově: ' + vBudove.length, 'Průměrný pobyt: ' + (prumernyPobyt || '–'), '',
            'STÁLE V BUDOVĚ', ...(vBudove.length ? vBudove.map(o => radek(o, false)) : ['Nikdo.']), '',
            'KDO PŘIŠEL', ...(prichody.length ? prichody.map(o => radek(o, true)) : ['Nikdo.']), '', '--', 'Zprávu odeslal systém evidence návštěv ' + (z.firma || 'GuestBook').replace(/\.+$/, '') + '.'
        ])
    };
}

function systemoveHlaseni({ znacka, text, uroven, cas, detail }) {
    const z = pripravZnacku(znacka);
    const typ = uroven === 'chyba' ? 'bad' : uroven === 'ok' ? 'ok' : 'info';
    const cisty = String(text || '').replace(/^GuestBook:\s*/, '');
    const titulek = cisty.charAt(0).toUpperCase() + cisty.slice(1);
    const obsah = stitekNad(z, uroven === 'chyba' ? 'Upozornění systému' : 'Hlášení systému')
        + nadpis(z, titulek.replace(/[.]$/, ''))
        + upozorneni(z, uroven === 'chyba' ? 'Prosím ověřte stav co nejdříve. Jakmile se situace vyřeší, pošleme vám další zprávu.' : uroven === 'ok' ? 'Vše opět funguje, není potřeba nic dělat.' : 'Pro informaci, není potřeba nic dělat.', typ)
        + radkyUdaju(z, [['Čas', cas], ['Podrobnosti', detail]]).replace('margin-top:4px;', 'margin-top:18px;')
        + '<div style="height:24px;line-height:24px;font-size:0;">&nbsp;</div>';
    return {
        predmet: (uroven === 'chyba' ? 'Upozornění: ' : '') + titulek.replace(/[.]$/, '') + (z.firma ? ' – ' + z.firma : ''),
        html: stranka({ znacka: z, titulek, nahled: titulek, obsah, poznamka: 'Hlášení chodí na adresy recepce nastavené ve správě návštěv.' }),
        text: textovaVerze([titulek, '', 'Čas: ' + cas, detail ? 'Podrobnosti: ' + detail : '', '', '--', 'Zprávu odeslal systém evidence návštěv ' + (z.firma || 'GuestBook').replace(/\.+$/, '') + '.'])
    };
}

function testovaci({ znacka, cas, server }) {
    const z = pripravZnacku(znacka);
    const obsah = stitekNad(z, 'Zkušební zpráva')
        + nadpis(z, 'E-maily fungují')
        + odstavec('Tato zpráva potvrzuje, že odesílání e-mailů ze systému evidence návštěv je správně nastavené. Hostitelé teď mohou dostávat upozornění na příchod návštěvy a recepce denní přehledy.')
        + radkyUdaju(z, [['Odesláno', cas], ['Server SMTP', server]]).replace('margin-top:4px;', 'margin-top:18px;')
        + upozorneni(z, 'Nedorazila zpráva do doručené pošty, ale do nevyžádané? Požádejte správce domény o nastavení záznamů SPF a DKIM pro adresu odesílatele.', 'info')
        + '<div style="height:24px;line-height:24px;font-size:0;">&nbsp;</div>';
    return {
        predmet: 'Zkušební e-mail z knihy návštěv' + (z.firma ? ' – ' + z.firma : ''),
        html: stranka({ znacka: z, titulek: 'E-maily fungují', nahled: 'Odesílání e-mailů je správně nastavené.', obsah }),
        text: textovaVerze(['E-maily fungují', '', 'Tato zpráva potvrzuje, že odesílání e-mailů ze systému evidence návštěv je správně nastavené.', '', 'Odesláno: ' + cas, server ? 'Server SMTP: ' + server : '', '', '--', 'Zprávu odeslal systém evidence návštěv ' + (z.firma || 'GuestBook').replace(/\.+$/, '') + '.'])
    };
}

module.exports = { hostiteliNavsteva, navstevnikovi, denniPrehled, systemoveHlaseni, testovaci, pripravZnacku };
