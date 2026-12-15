const { app, BrowserWindow } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { execFileSync } = require('child_process');

const KOREN = path.resolve(__dirname, '..');
const BUILD = path.join(KOREN, 'build');
const FONTY = path.join(KOREN, 'www', 'fonts');

const B = {
    navy: '#00205B',
    navy2: '#002a75',
    red: '#EE2737',
    ink: '#454142',
    paper: '#F4F6F9',
    line: '#E3E8EF'
};

function fontyCss() {
    const css = fs.readFileSync(path.join(FONTY, 'fonts.css'), 'utf-8');
    return css.replace(/url\('([^']+)'\)/g, (m, soubor) => {
        const data = fs.readFileSync(path.join(FONTY, soubor)).toString('base64');
        return `url(data:font/woff2;base64,${data})`;
    });
}

const FONTY_CSS = fontyCss();

function krizek(cx, cy, s, barva, sila = 0.08) {
    const t = s * sila;
    const a = s * 0.38;
    const x0 = cx - s / 2, y0 = cy - s / 2;
    return `<g fill="${barva}">
        <rect x="${cx - t / 2}" y="${y0}" width="${t}" height="${a}" rx="${t / 2}"/>
        <rect x="${cx - t / 2}" y="${y0 + s - a}" width="${t}" height="${a}" rx="${t / 2}"/>
        <rect x="${x0}" y="${cy - t / 2}" width="${a}" height="${t}" rx="${t / 2}"/>
        <rect x="${x0 + s - a}" y="${cy - t / 2}" width="${a}" height="${t}" rx="${t / 2}"/>
    </g>`;
}

function dlazdice(p, { detail = true } = {}) {
    const levaStrana = 'M512,350 C448,310 320,292 170,310 L170,698 C320,682 448,700 512,744 Z';
    const pravaStrana = 'M512,350 C576,310 704,292 854,310 L854,698 C704,682 576,700 512,744 Z';
    const radky = detail ? [404, 458, 512, 566, 620].map((y, i) => {
        const konec = i === 4 ? 380 : 466;
        return `<path d="M222,${y} C300,${y - 12} ${konec - 60},${y - 6} ${konec},${y + 10}" fill="none" stroke="${B.navy}" stroke-opacity=".16" stroke-width="14" stroke-linecap="round"/>`;
    }).join('') : '';
    const podpis = detail ? `
        <path d="M566,604 C584,566 604,520 622,506 C638,494 636,526 620,560 C606,590 598,612 612,608 C630,602 646,564 660,560 C672,558 666,594 680,596 C696,598 706,566 722,566 C734,566 726,594 740,596 C762,598 786,572 812,564"
            fill="none" stroke="${B.navy}" stroke-width="11" stroke-linecap="round" stroke-linejoin="round"/>
        <path d="M562,648 C640,640 728,642 806,652" fill="none" stroke="${B.navy}" stroke-opacity=".22" stroke-width="6" stroke-linecap="round"/>` : '';
    const kr = detail ? krizek(694, 430, 150, B.red, 0.09) : krizek(682, 500, 250, B.red, 0.13);
    return `
    <defs>
        <linearGradient id="${p}tile" x1="0" y1="0" x2="0.18" y2="1">
            <stop offset="0" stop-color="#123f8f"/>
            <stop offset=".5" stop-color="${B.navy2}"/>
            <stop offset="1" stop-color="#001744"/>
        </linearGradient>
        <linearGradient id="${p}sheen" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stop-color="#fff" stop-opacity=".16"/>
            <stop offset=".5" stop-color="#fff" stop-opacity="0"/>
        </linearGradient>
        <linearGradient id="${p}pl" x1="170" y1="0" x2="512" y2="0" gradientUnits="userSpaceOnUse">
            <stop offset="0" stop-color="#eef2f9"/>
            <stop offset=".55" stop-color="#ffffff"/>
            <stop offset=".9" stop-color="#f3f6fb"/>
            <stop offset="1" stop-color="#cfd9ea"/>
        </linearGradient>
        <linearGradient id="${p}pr" x1="854" y1="0" x2="512" y2="0" gradientUnits="userSpaceOnUse">
            <stop offset="0" stop-color="#eef2f9"/>
            <stop offset=".55" stop-color="#ffffff"/>
            <stop offset=".9" stop-color="#f3f6fb"/>
            <stop offset="1" stop-color="#cfd9ea"/>
        </linearGradient>
        <filter id="${p}stin" x="-20%" y="-20%" width="140%" height="150%">
            <feDropShadow dx="0" dy="22" stdDeviation="26" flood-color="#000a24" flood-opacity=".55"/>
        </filter>
        <clipPath id="${p}clip"><rect width="1024" height="1024" rx="230"/></clipPath>
    </defs>
    <g clip-path="url(#${p}clip)">
        <rect width="1024" height="1024" fill="url(#${p}tile)"/>
        <rect width="1024" height="1024" fill="url(#${p}sheen)"/>
    </g>
    <rect x="3" y="3" width="1018" height="1018" rx="227" fill="none" stroke="#fff" stroke-opacity=".10" stroke-width="6"/>
    <g filter="url(#${p}stin)">
        <path d="M512,382 C440,342 300,326 150,344 L150,730 C300,716 440,736 512,780 C584,736 724,716 874,730 L874,344 C724,326 584,342 512,382 Z" fill="#9fb2d6"/>
        <path d="M512,368 C444,328 310,310 160,328 L160,714 C310,698 444,718 512,762 C580,718 714,698 864,714 L864,328 C714,310 580,328 512,368 Z" fill="#d4ddee"/>
        <path d="${levaStrana}" fill="url(#${p}pl)"/>
        <path d="${pravaStrana}" fill="url(#${p}pr)"/>
    </g>
    <path d="M512,352 L512,742" stroke="${B.navy}" stroke-opacity=".16" stroke-width="4"/>
    ${radky}
    ${podpis}
    ${kr}`;
}

function ikonaSvg({ styl = 'plny', detail = true } = {}) {
    let obal;
    if (styl === 'mac') {
        const s = 824 / 1024;
        obal = `<defs><filter id="mst" x="-10%" y="-10%" width="120%" height="125%"><feDropShadow dx="0" dy="10" stdDeviation="12" flood-color="#000" flood-opacity=".32"/></filter></defs>
        <g filter="url(#mst)"><g transform="translate(100 100) scale(${s})">${dlazdice('m', { detail })}</g></g>`;
    } else {
        const s = 984 / 1024;
        obal = `<g transform="translate(20 20) scale(${s})">${dlazdice('w', { detail })}</g>`;
    }
    return `<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024">${obal}</svg>`;
}

function vlozIkonu(p, x, y, velikost) {
    const s = velikost / 1024;
    return `<g transform="translate(${x} ${y}) scale(${s})">${dlazdice(p, { detail: velikost >= 48 })}</g>`;
}

function svgStyl() {
    return `<style>${FONTY_CSS}
        .d { font-family: 'Funnel Display', 'Segoe UI', sans-serif; }
        .s { font-family: 'Funnel Sans', 'Segoe UI', sans-serif; }
    </style>`;
}

function dmgSvg() {
    const W = 660, H = 420;
    const iy = 232;
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
    ${svgStyl()}
    <defs>
        <linearGradient id="bg" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stop-color="#ffffff"/>
            <stop offset="1" stop-color="${B.paper}"/>
        </linearGradient>
        <pattern id="tecky" width="22" height="22" patternUnits="userSpaceOnUse">
            <circle cx="1.2" cy="1.2" r="1.1" fill="${B.navy}" fill-opacity=".07"/>
        </pattern>
        <linearGradient id="vybled" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stop-color="#fff" stop-opacity="1"/>
            <stop offset=".45" stop-color="#fff" stop-opacity="0"/>
        </linearGradient>
        <marker id="hrot" viewBox="0 0 12 12" refX="7" refY="6" markerWidth="12" markerHeight="12" markerUnits="userSpaceOnUse" orient="auto">
            <path d="M2,1.5 L8,6 L2,10.5" fill="none" stroke="${B.red}" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>
        </marker>
    </defs>
    <rect width="${W}" height="${H}" fill="url(#bg)"/>
    <rect width="${W}" height="${H}" fill="url(#tecky)"/>
    <rect width="${W}" height="${H}" fill="url(#vybled)"/>
    <rect x="0" y="0" width="${W}" height="4" fill="${B.navy}"/>
    <g transform="translate(${W / 2} 0)">
        <text class="d" x="0" y="66" text-anchor="middle" font-size="31" font-weight="700" fill="${B.navy}" letter-spacing="-.4">GuestBook</text>
        <text class="s" x="0" y="98" font-size="14" font-weight="400" fill="${B.ink}" fill-opacity=".78" text-anchor="middle">Přetáhněte GuestBook do složky Aplikace.</text>
    </g>
    <path d="M262,${iy - 6} C300,${iy - 30} 360,${iy - 30} 398,${iy - 6}" fill="none" stroke="${B.navy}" stroke-opacity=".30" stroke-width="2" stroke-linecap="round" stroke-dasharray="1 7"/>
    <path d="M384,${iy - 13} L398,${iy - 6}" fill="none" stroke="none" marker-end="url(#hrot)"/>
    <text class="s" x="22" y="${H - 20}" font-size="11" fill="${B.ink}" fill-opacity=".55">Kniha návštěv pro recepci</text>
    <text class="s" x="${W - 22}" y="${H - 20}" font-size="11" fill="${B.ink}" fill-opacity=".55" text-anchor="end">LINTECH, spol. s r.o.</text>
</svg>`;
}

function sidebarSvg() {
    const W = 164, H = 314;
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
    ${svgStyl()}
    <defs>
        <linearGradient id="sb" x1="0" y1="0" x2=".26" y2="1">
            <stop offset="0" stop-color="#001743"/>
            <stop offset=".55" stop-color="${B.navy}"/>
            <stop offset="1" stop-color="#002d7d"/>
        </linearGradient>
        <pattern id="st" width="14" height="14" patternUnits="userSpaceOnUse">
            <circle cx="1" cy="1" r=".8" fill="#fff" fill-opacity=".06"/>
        </pattern>
    </defs>
    <rect width="${W}" height="${H}" fill="url(#sb)"/>
    <rect width="${W}" height="${H}" fill="url(#st)"/>
    <g opacity=".16">${krizek(150, 236, 170, '#ffffff', 0.02)}</g>
    <rect x="21.5" y="33.5" width="57" height="57" rx="13.3" fill="none" stroke="#fff" stroke-opacity=".22"/>
    ${vlozIkonu('sb', 22, 34, 56)}
    <text class="d" x="22" y="128" font-size="23" font-weight="700" fill="#fff" letter-spacing="-.3">GuestBook</text>
    <text class="s" x="22" y="149" font-size="11.5" fill="#fff" fill-opacity=".72">Kniha návštěv</text>
    <text class="s" x="22" y="164" font-size="11.5" fill="#fff" fill-opacity=".72">pro recepci</text>
    <rect x="22" y="182" width="26" height="2.4" rx="1.2" fill="${B.red}"/>
    <text class="s" x="22" y="${H - 18}" font-size="9.5" fill="#fff" fill-opacity=".5">LINTECH, spol. s r.o.</text>
</svg>`;
}

function hlavickaSvg() {
    const W = 150, H = 57;
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
    ${svgStyl()}
    <rect width="${W}" height="${H}" fill="#ffffff"/>
    <text class="d" x="${W - 52}" y="34" font-size="16" font-weight="700" fill="${B.navy}" text-anchor="end" letter-spacing="-.2">GuestBook</text>
    ${vlozIkonu('hl', W - 46, 10, 37)}
</svg>`;
}

let okno;

async function rastr(svg, w, h, { rgba = false, pozadi = null } = {}) {
    const vysledek = await okno.webContents.executeJavaScript(`(async () => {
        const svg = ${JSON.stringify(svg)};
        const img = new Image();
        img.src = 'data:image/svg+xml;base64,' + btoa(unescape(encodeURIComponent(svg)));
        await img.decode();
        await new Promise(r => setTimeout(r, 60));
        const c = document.createElement('canvas');
        c.width = ${w}; c.height = ${h};
        const x = c.getContext('2d');
        x.imageSmoothingQuality = 'high';
        ${pozadi ? `x.fillStyle = ${JSON.stringify(pozadi)}; x.fillRect(0, 0, ${w}, ${h});` : ''}
        x.drawImage(img, 0, 0, ${w}, ${h});
        const out = { png: c.toDataURL('image/png').split(',')[1] };
        if (${rgba}) {
            const d = x.getImageData(0, 0, ${w}, ${h}).data;
            let s = '';
            for (let i = 0; i < d.length; i += 0x8000) s += String.fromCharCode.apply(null, d.subarray(i, i + 0x8000));
            out.rgba = btoa(s);
        }
        return out;
    })()`);
    return {
        png: Buffer.from(vysledek.png, 'base64'),
        rgba: vysledek.rgba ? Buffer.from(vysledek.rgba, 'base64') : null
    };
}

function bmp24(rgba, w, h) {
    const radek = Math.ceil((w * 3) / 4) * 4;
    const velikostDat = radek * h;
    const buf = Buffer.alloc(54 + velikostDat);
    buf.write('BM', 0, 'ascii');
    buf.writeUInt32LE(54 + velikostDat, 2);
    buf.writeUInt32LE(54, 10);
    buf.writeUInt32LE(40, 14);
    buf.writeInt32LE(w, 18);
    buf.writeInt32LE(h, 22);
    buf.writeUInt16LE(1, 26);
    buf.writeUInt16LE(24, 28);
    buf.writeUInt32LE(0, 30);
    buf.writeUInt32LE(velikostDat, 34);
    buf.writeInt32LE(2835, 38);
    buf.writeInt32LE(2835, 42);
    for (let y = 0; y < h; y++) {
        const cil = 54 + (h - 1 - y) * radek;
        for (let x = 0; x < w; x++) {
            const i = (y * w + x) * 4;
            buf[cil + x * 3] = rgba[i + 2];
            buf[cil + x * 3 + 1] = rgba[i + 1];
            buf[cil + x * 3 + 2] = rgba[i];
        }
    }
    return buf;
}

function dibIkona(rgba, s) {
    const maskaRadek = Math.ceil(s / 32) * 4;
    const buf = Buffer.alloc(40 + s * s * 4 + maskaRadek * s);
    buf.writeUInt32LE(40, 0);
    buf.writeInt32LE(s, 4);
    buf.writeInt32LE(s * 2, 8);
    buf.writeUInt16LE(1, 12);
    buf.writeUInt16LE(32, 14);
    buf.writeUInt32LE(s * s * 4 + maskaRadek * s, 20);
    for (let y = 0; y < s; y++) {
        const cil = 40 + (s - 1 - y) * s * 4;
        for (let x = 0; x < s; x++) {
            const i = (y * s + x) * 4;
            buf[cil + x * 4] = rgba[i + 2];
            buf[cil + x * 4 + 1] = rgba[i + 1];
            buf[cil + x * 4 + 2] = rgba[i];
            buf[cil + x * 4 + 3] = rgba[i + 3];
        }
    }
    const maska = 40 + s * s * 4;
    for (let y = 0; y < s; y++) {
        for (let x = 0; x < s; x++) {
            if (rgba[(y * s + x) * 4 + 3] === 0) {
                const radek = maska + (s - 1 - y) * maskaRadek;
                buf[radek + (x >> 3)] |= 0x80 >> (x & 7);
            }
        }
    }
    return buf;
}

function ico(polozky) {
    const hlavicka = Buffer.alloc(6 + polozky.length * 16);
    hlavicka.writeUInt16LE(0, 0);
    hlavicka.writeUInt16LE(1, 2);
    hlavicka.writeUInt16LE(polozky.length, 4);
    let offset = hlavicka.length;
    polozky.forEach((p, i) => {
        const o = 6 + i * 16;
        hlavicka.writeUInt8(p.s >= 256 ? 0 : p.s, o);
        hlavicka.writeUInt8(p.s >= 256 ? 0 : p.s, o + 1);
        hlavicka.writeUInt8(0, o + 2);
        hlavicka.writeUInt8(0, o + 3);
        hlavicka.writeUInt16LE(1, o + 4);
        hlavicka.writeUInt16LE(32, o + 6);
        hlavicka.writeUInt32LE(p.data.length, o + 8);
        hlavicka.writeUInt32LE(offset, o + 12);
        offset += p.data.length;
    });
    return Buffer.concat([hlavicka, ...polozky.map(p => p.data)]);
}

function zapis(soubor, data) {
    fs.mkdirSync(path.dirname(soubor), { recursive: true });
    fs.writeFileSync(soubor, data);
    console.log('  ' + path.relative(KOREN, soubor) + '  ' + Math.round(data.length / 1024) + ' kB');
}

async function vyrob() {
    console.log('GuestBook – grafika aplikace a instalátorů');

    const plny = ikonaSvg({ styl: 'plny' });
    const plnyMaly = ikonaSvg({ styl: 'plny', detail: false });
    const mac = ikonaSvg({ styl: 'mac' });
    const macMaly = ikonaSvg({ styl: 'mac', detail: false });

    zapis(path.join(BUILD, 'icon.png'), (await rastr(plny, 1024, 1024)).png);
    zapis(path.join(BUILD, 'icon-mac.png'), (await rastr(mac, 1024, 1024)).png);
    zapis(path.join(BUILD, 'ikona.png'), (await rastr(plny, 256, 256)).png);

    for (const s of [16, 24, 32, 48, 64, 128, 256, 512]) {
        zapis(path.join(BUILD, 'icons', `${s}x${s}.png`), (await rastr(s <= 32 ? plnyMaly : plny, s, s)).png);
    }

    const polozky = [];
    for (const s of [16, 20, 24, 32, 40, 48, 64, 128, 256]) {
        const r = await rastr(s <= 32 ? plnyMaly : plny, s, s, { rgba: s < 256 });
        polozky.push({ s, data: s < 256 ? dibIkona(r.rgba, s) : r.png });
    }
    zapis(path.join(BUILD, 'icon.ico'), ico(polozky));

    if (process.platform === 'darwin') {
        const sada = fs.mkdtempSync(path.join(os.tmpdir(), 'guestbook-ikona-')) + '/icon.iconset';
        fs.mkdirSync(sada);
        const velikosti = [[16, 1], [16, 2], [32, 1], [32, 2], [128, 1], [128, 2], [256, 1], [256, 2], [512, 1], [512, 2]];
        for (const [s, k] of velikosti) {
            const px = s * k;
            const nazev = `icon_${s}x${s}${k === 2 ? '@2x' : ''}.png`;
            fs.writeFileSync(path.join(sada, nazev), (await rastr(px <= 32 ? macMaly : mac, px, px)).png);
        }
        execFileSync('iconutil', ['-c', 'icns', sada, '-o', path.join(BUILD, 'icon.icns')]);
        console.log('  build/icon.icns');
        fs.rmSync(path.dirname(sada), { recursive: true, force: true });
    } else {
        console.log('  build/icon.icns přeskočeno (iconutil je jen na macOS)');
    }

    const dmg = dmgSvg();
    const dmg1 = path.join(BUILD, 'dmg-pozadi.png');
    const dmg2 = path.join(BUILD, 'dmg-pozadi@2x.png');
    zapis(dmg1, (await rastr(dmg, 660, 420)).png);
    zapis(dmg2, (await rastr(dmg, 1320, 840)).png);
    if (process.platform === 'darwin') {
        execFileSync('tiffutil', ['-cathidpicheck', dmg1, dmg2, '-out', path.join(BUILD, 'dmg-pozadi.tiff')], { stdio: 'ignore' });
        console.log('  build/dmg-pozadi.tiff');
    }

    const sb = await rastr(sidebarSvg(), 164, 314, { rgba: true, pozadi: '#ffffff' });
    zapis(path.join(BUILD, 'instalator-panel.bmp'), bmp24(sb.rgba, 164, 314));
    const hl = await rastr(hlavickaSvg(), 150, 57, { rgba: true, pozadi: '#ffffff' });
    zapis(path.join(BUILD, 'instalator-hlavicka.bmp'), bmp24(hl.rgba, 150, 57));

    if (process.argv.includes('--nahledy')) {
        const cil = process.argv[process.argv.indexOf('--nahledy') + 1];
        fs.mkdirSync(cil, { recursive: true });
        fs.writeFileSync(path.join(cil, 'panel.png'), (await rastr(sidebarSvg(), 328, 628)).png);
        fs.writeFileSync(path.join(cil, 'hlavicka.png'), (await rastr(hlavickaSvg(), 300, 114)).png);
        const ukazka = `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="320" viewBox="0 0 1200 320">
            <rect width="1200" height="320" fill="#e9edf3"/>
            ${[256, 128, 64, 32, 16].reduce((a, s, i, arr) => {
                const x = 40 + arr.slice(0, i).reduce((t, v) => t + v + 40, 0);
                return a + `<g transform="translate(${x} ${(320 - s) / 2}) scale(${s / 1024})">${s <= 32 ? dlazdice('u' + s, { detail: false }) : dlazdice('u' + s)}</g>`;
            }, '')}
        </svg>`;
        fs.writeFileSync(path.join(cil, 'velikosti.png'), (await rastr(ukazka, 1200, 320)).png);
    }
    console.log('Hotovo.');
}

app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'guestbook-grafika-')));
app.disableHardwareAcceleration();
app.whenReady().then(async () => {
    okno = new BrowserWindow({ show: false, width: 400, height: 300, webPreferences: { offscreen: true } });
    await okno.loadURL('data:text/html;charset=utf-8,<!doctype html><title>grafika</title>');
    try {
        await vyrob();
        app.exit(0);
    } catch (e) {
        console.error('Grafiku se nepodařilo vyrobit:', e && e.message ? e.message : e);
        app.exit(1);
    }
});
