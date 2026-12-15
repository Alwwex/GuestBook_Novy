(function (koren) {
    const VERZE_M = [
        null,
        { ec: 10, bloky: [16] },
        { ec: 16, bloky: [28] },
        { ec: 26, bloky: [44] },
        { ec: 18, bloky: [32, 32] },
        { ec: 24, bloky: [43, 43] },
        { ec: 16, bloky: [27, 27, 27, 27] }
    ];

    function gfNasob(x, y) {
        let z = 0;
        for (let i = 7; i >= 0; i--) {
            z = (z << 1) ^ ((z >>> 7) * 0x11d);
            z ^= ((y >>> i) & 1) * x;
        }
        return z & 0xff;
    }

    function delitel(stupen) {
        const vysledek = new Array(stupen).fill(0);
        vysledek[stupen - 1] = 1;
        let koren = 1;
        for (let i = 0; i < stupen; i++) {
            for (let j = 0; j < stupen; j++) {
                vysledek[j] = gfNasob(vysledek[j], koren);
                if (j + 1 < stupen) vysledek[j] ^= vysledek[j + 1];
            }
            koren = gfNasob(koren, 2);
        }
        return vysledek;
    }

    function zbytek(data, dl) {
        const vysledek = new Array(dl.length).fill(0);
        for (const b of data) {
            const faktor = b ^ vysledek.shift();
            vysledek.push(0);
            dl.forEach((k, i) => { vysledek[i] ^= gfNasob(k, faktor); });
        }
        return vysledek;
    }

    function utf8(text) {
        if (typeof TextEncoder !== 'undefined') return Array.from(new TextEncoder().encode(text));
        return Array.from(Buffer.from(text, 'utf-8'));
    }

    function zakoduj(text) {
        const bajty = utf8(String(text));
        let verze = 1;
        while (verze < VERZE_M.length && (4 + 8 + bajty.length * 8) > VERZE_M[verze].bloky.reduce((a, b) => a + b, 0) * 8) verze++;
        if (verze >= VERZE_M.length) throw new Error('Text je pro QR kód příliš dlouhý.');
        const tab = VERZE_M[verze];
        const kapacita = tab.bloky.reduce((a, b) => a + b, 0);

        const bity = [];
        const pridej = (hodnota, delka) => { for (let i = delka - 1; i >= 0; i--) bity.push((hodnota >>> i) & 1); };
        pridej(4, 4);
        pridej(bajty.length, 8);
        bajty.forEach(b => pridej(b, 8));
        pridej(0, Math.min(4, kapacita * 8 - bity.length));
        while (bity.length % 8) bity.push(0);
        const data = [];
        for (let i = 0; i < bity.length; i += 8) data.push(parseInt(bity.slice(i, i + 8).join(''), 2));
        for (let vypln = 0xec; data.length < kapacita; vypln ^= 0xec ^ 0x11) data.push(vypln);

        const dl = delitel(tab.ec);
        const bloky = [];
        let k = 0;
        for (const delka of tab.bloky) {
            const blok = data.slice(k, k + delka);
            k += delka;
            bloky.push({ data: blok, ec: zbytek(blok, dl) });
        }
        const proud = [];
        const nejdelsi = Math.max(...tab.bloky);
        for (let i = 0; i < nejdelsi; i++) bloky.forEach(b => { if (i < b.data.length) proud.push(b.data[i]); });
        for (let i = 0; i < tab.ec; i++) bloky.forEach(b => proud.push(b.ec[i]));

        const n = 17 + verze * 4;
        const moduly = Array.from({ length: n }, () => new Array(n).fill(false));
        const funkce = Array.from({ length: n }, () => new Array(n).fill(false));
        const nastav = (x, y, tmavy) => { moduly[y][x] = tmavy; funkce[y][x] = true; };

        for (let i = 0; i < n; i++) { nastav(6, i, i % 2 === 0); nastav(i, 6, i % 2 === 0); }
        const vyhledavac = (cx, cy) => {
            for (let dy = -4; dy <= 4; dy++) for (let dx = -4; dx <= 4; dx++) {
                const x = cx + dx, y = cy + dy;
                if (x < 0 || y < 0 || x >= n || y >= n) continue;
                const d = Math.max(Math.abs(dx), Math.abs(dy));
                nastav(x, y, d !== 2 && d !== 4);
            }
        };
        vyhledavac(3, 3); vyhledavac(n - 4, 3); vyhledavac(3, n - 4);
        if (verze >= 2) {
            const p = [6, n - 7];
            for (const ax of p) for (const ay of p) {
                if ((ax === 6 && ay === 6) || (ax === 6 && ay === n - 7) || (ax === n - 7 && ay === 6)) continue;
                for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++)
                    nastav(ax + dx, ay + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
            }
        }

        const formatBity = (maska) => {
            const d = (0 << 3) | maska;
            let r = d;
            for (let i = 0; i < 10; i++) r = (r << 1) ^ ((r >>> 9) * 0x537);
            return ((d << 10) | r) ^ 0x5412;
        };
        const kresliFormat = (maska) => {
            const b = formatBity(maska);
            const bit = i => ((b >>> i) & 1) === 1;
            for (let i = 0; i <= 5; i++) nastav(8, i, bit(i));
            nastav(8, 7, bit(6)); nastav(8, 8, bit(7)); nastav(7, 8, bit(8));
            for (let i = 9; i < 15; i++) nastav(14 - i, 8, bit(i));
            for (let i = 0; i < 8; i++) nastav(n - 1 - i, 8, bit(i));
            for (let i = 8; i < 15; i++) nastav(8, n - 15 + i, bit(i));
            nastav(8, n - 8, true);
        };
        kresliFormat(0);

        let i = 0;
        for (let vpravo = n - 1; vpravo >= 1; vpravo -= 2) {
            if (vpravo === 6) vpravo = 5;
            for (let v = 0; v < n; v++) for (let j = 0; j < 2; j++) {
                const x = vpravo - j;
                const nahoru = ((vpravo + 1) & 2) === 0;
                const y = nahoru ? n - 1 - v : v;
                if (!funkce[y][x] && i < proud.length * 8) {
                    moduly[y][x] = ((proud[i >>> 3] >>> (7 - (i & 7))) & 1) === 1;
                    i++;
                }
            }
        }

        const masky = [
            (x, y) => (x + y) % 2 === 0,
            (x, y) => y % 2 === 0,
            (x, y) => x % 3 === 0,
            (x, y) => (x + y) % 3 === 0,
            (x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0,
            (x, y) => (x * y) % 2 + (x * y) % 3 === 0,
            (x, y) => ((x * y) % 2 + (x * y) % 3) % 2 === 0,
            (x, y) => ((x + y) % 2 + (x * y) % 3) % 2 === 0
        ];
        const aplikujMasku = (m) => {
            for (let y = 0; y < n; y++) for (let x = 0; x < n; x++)
                if (!funkce[y][x] && masky[m](x, y)) moduly[y][x] = !moduly[y][x];
        };

        const penalizace = () => {
            let skore = 0;
            const radky = (ziskej) => {
                for (let a = 0; a < n; a++) {
                    let beh = 1;
                    for (let b = 1; b < n; b++) {
                        if (ziskej(a, b) === ziskej(a, b - 1)) { beh++; if (b === n - 1 && beh >= 5) skore += beh - 2; }
                        else { if (beh >= 5) skore += beh - 2; beh = 1; }
                    }
                    for (let b = 0; b + 10 < n; b++) {
                        const vzor = [1, 0, 1, 1, 1, 0, 1, 0, 0, 0, 0];
                        const obr = vzor.slice().reverse();
                        let s1 = true, s2 = true;
                        for (let c = 0; c < 11; c++) {
                            const v = ziskej(a, b + c) ? 1 : 0;
                            if (v !== vzor[c]) s1 = false;
                            if (v !== obr[c]) s2 = false;
                        }
                        if (s1) skore += 40;
                        if (s2) skore += 40;
                    }
                }
            };
            radky((a, b) => moduly[a][b]);
            radky((a, b) => moduly[b][a]);
            for (let y = 0; y < n - 1; y++) for (let x = 0; x < n - 1; x++) {
                const c = moduly[y][x];
                if (c === moduly[y][x + 1] && c === moduly[y + 1][x] && c === moduly[y + 1][x + 1]) skore += 3;
            }
            let tmave = 0;
            for (const r of moduly) for (const c of r) if (c) tmave++;
            const podil = tmave * 100 / (n * n);
            skore += Math.floor(Math.abs(podil - 50) / 5) * 10;
            return skore;
        };

        let nejlepsi = 0, nejmensi = Infinity;
        for (let m = 0; m < 8; m++) {
            aplikujMasku(m);
            kresliFormat(m);
            const p = penalizace();
            if (p < nejmensi) { nejmensi = p; nejlepsi = m; }
            aplikujMasku(m);
        }
        aplikujMasku(nejlepsi);
        kresliFormat(nejlepsi);
        return { velikost: n, moduly };
    }

    function svg(text, volby) {
        const o = volby || {};
        const okraj = o.okraj == null ? 4 : o.okraj;
        const barva = o.barva || '#000';
        const qr = zakoduj(text);
        const rozmer = qr.velikost + okraj * 2;
        let cesta = '';
        for (let y = 0; y < qr.velikost; y++) for (let x = 0; x < qr.velikost; x++)
            if (qr.moduly[y][x]) cesta += 'M' + (x + okraj) + ' ' + (y + okraj) + 'h1v1h-1z';
        return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + rozmer + ' ' + rozmer + '" shape-rendering="crispEdges">'
            + (o.pozadi === false ? '' : '<rect width="' + rozmer + '" height="' + rozmer + '" fill="#fff"/>')
            + '<path d="' + cesta + '" fill="' + barva + '"/></svg>';
    }

    const api = { zakoduj, svg };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    else koren.GBQR = api;
})(typeof window !== 'undefined' ? window : globalThis);
