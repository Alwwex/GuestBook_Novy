const PRIKAZY = [
    { prikaz: 'npm start', popis: 'Běžné spuštění podle role zařízení. Poprvé otevře instalačního průvodce.' },
    { prikaz: 'npm run kiosek', popis: 'Spustí kiosek, nebo ho v běžící aplikaci přenese do popředí.' },
    { prikaz: 'npm run nastaveni', popis: 'Místní nastavení kiosku – vzhled, jazyk, tablet, přístup, systém.' },
    { prikaz: 'npm run sprava', popis: 'Webová správa – návštěvníci, docházka, pokyny, databáze.' },
    { prikaz: 'npm run pruvodce', popis: 'Instalační průvodce, např. pro změnu role zařízení.' },
    { prikaz: 'npm run diagnostika', popis: 'Diagnostika kiosku a test podpisového tabletu.' },
    { prikaz: 'npm run debug', popis: 'Aplikace a debug konzole – živý log, stav systému, export pro podporu.' },
    { prikaz: 'npm run vyvoj', popis: 'Jako debug, navíc DevTools u všech oken.' },
    { prikaz: 'npm run server', popis: 'Jen API server a webová správa, bez oken.' },
    { prikaz: 'npm run pomoc', popis: 'Tento přehled.' }
];

const ZKRATKY = [
    { klavesy: 'Ctrl+Shift+D', popis: 'Debug konzole', pin: true },
    { klavesy: 'Ctrl+Shift+T', popis: 'Diagnostika kiosku a test tabletu', pin: true },
    { klavesy: 'Ctrl+Shift+A', popis: 'Nastavení kiosku (chráněno heslem správy)', pin: false },
    { klavesy: 'Ctrl+Shift+S', popis: 'Webová správa (vlastní přihlášení)', pin: false }
];

const POZNAMKY = [
    'Když už aplikace běží, příkaz se předá běžící instanci a otevře požadované okno – nic se nespouští dvakrát.',
    'DevTools k libovolnému příkazu: npm run nastaveni -- --devtools',
    'Zkratky fungují jen v oknech aplikace. Na kiosku si Ctrl+Shift+D a Ctrl+Shift+T vyžádají servisní PIN.',
    'Logy: <data aplikace>/logs/guestbook.log (rotace po 2 MB, posledních 5 souborů).'
];

function vypisPomoc() {
    const barvy = process.stdout.isTTY && !process.env.NO_COLOR;
    const tucne = (t) => barvy ? '\x1b[1m' + t + '\x1b[22m' : t;
    const tlumene = (t) => barvy ? '\x1b[2m' + t + '\x1b[22m' : t;
    const sirka = Math.max(...PRIKAZY.map(p => p.prikaz.length), ...ZKRATKY.map(z => z.klavesy.length)) + 3;
    const radky = ['', tucne('GuestBook – příkazy'), ''];
    for (const p of PRIKAZY) radky.push('  ' + tucne(p.prikaz.padEnd(sirka)) + p.popis);
    radky.push('', tucne('Klávesové zkratky v aplikaci'), '');
    for (const z of ZKRATKY) radky.push('  ' + tucne(z.klavesy.padEnd(sirka)) + z.popis);
    radky.push('');
    for (const p of POZNAMKY) radky.push('  ' + tlumene(p));
    radky.push('');
    console.log(radky.join('\n'));
}

if (require.main === module) vypisPomoc();

module.exports = { PRIKAZY, ZKRATKY, POZNAMKY, vypisPomoc };
