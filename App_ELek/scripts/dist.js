const path = require('path');
const fs = require('fs');
const { spawnSync } = require('child_process');

const KOREN = path.resolve(__dirname, '..');
const argumenty = process.argv.slice(2);

const cilMac = argumenty.includes('--mac') || argumenty.includes('-m')
    || (!argumenty.some(a => ['--win', '-w', '--linux', '-l'].includes(a)) && process.platform === 'darwin');

const zakazane = [
    path.join(KOREN, '.env'),
    path.join(KOREN, '.npmrc'),
    path.join(KOREN, '..', 'API_Server', '.env')
].filter(f => fs.existsSync(f));
if (zakazane.length) {
    console.log('Upozornění: tyto soubory zůstávají mimo balíček: ' + zakazane.map(f => path.relative(path.join(KOREN, '..'), f)).join(', '));
}

const zavislostiAplikace = require(path.join(KOREN, 'package.json')).dependencies || {};
const balicekServeru = path.join(KOREN, '..', 'API_Server', 'package.json');
const zavislostiServeru = fs.existsSync(balicekServeru) ? (require(balicekServeru).dependencies || {}) : {};
const chybi = Object.keys(zavislostiServeru).filter(z => !zavislostiAplikace[z] && z !== 'body-parser');
if (chybi.length) {
    console.error('Build zastaven: server potřebuje balíčky, které nejsou v závislostech aplikace: ' + chybi.join(', ') + '.');
    console.error('Zabalený server bere moduly z aplikace (NODE_PATH), doplňte je do App_ELek/package.json.');
    process.exit(1);
}

const navic = [];
if (cilMac) {
    const maCertifikat = !!(process.env.CSC_LINK || process.env.CSC_NAME);
    const vlastniIdentita = argumenty.some(a => a.startsWith('-c.mac.identity') || a.startsWith('--config.mac.identity'));
    if (!maCertifikat && !vlastniIdentita) {
        console.log('macOS: certifikát Developer ID není nastavený (CSC_LINK / CSC_NAME) – aplikace dostane ad-hoc podpis a notarizace se přeskočí.');
        navic.push('-c.mac.identity=-', '-c.mac.notarize=false');
    } else if (!(process.env.APPLE_API_KEY || process.env.APPLE_ID || process.env.APPLE_KEYCHAIN_PROFILE)) {
        console.log('macOS: podpis certifikátem, notarizace se přeskočí (chybí APPLE_ID / APPLE_API_KEY / APPLE_KEYCHAIN_PROFILE).');
        navic.push('-c.mac.notarize=false');
    }
}

const cli = require.resolve('electron-builder/cli.js', { paths: [KOREN] });
const vysledek = spawnSync(process.execPath, [cli, ...argumenty, ...navic], { cwd: KOREN, stdio: 'inherit', env: process.env });
process.exit(vysledek.status === null ? 1 : vysledek.status);
