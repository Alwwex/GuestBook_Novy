const fs = require('fs');
const path = require('path');

const VYCHOZI_DNI = 365;

const VYCHOZI_TEXT = `Informace o zpracování osobních údajů

Správcem vašich osobních údajů je {firma}. Údaje, které zde uvedete (jméno, e-mail, telefon, společnost a podpis), zpracováváme za účelem evidence návštěv, ochrany osob a majetku a plnění povinností v oblasti bezpečnosti a ochrany zdraví při práci. Právním základem zpracování je oprávněný zájem správce podle čl. 6 odst. 1 písm. f) obecného nařízení o ochraně osobních údajů (GDPR).

Údaje uchováváme {lhuta} od vaší poslední návštěvy, poté jsou automaticky a nevratně vymazány. Přístup k nim mají pouze pověření pracovníci. Třetím stranám je nepředáváme, ledaže to ukládá zákon.

Máte právo na přístup ke svým údajům, na jejich opravu nebo výmaz, na omezení zpracování, na přenositelnost údajů a právo vznést námitku proti zpracování. S žádostí se můžete obrátit na recepci nebo na kontaktní osobu správce. Pokud se domníváte, že zpracováním dochází k porušení předpisů, máte právo podat stížnost u Úřadu pro ochranu osobních údajů (www.uoou.cz).

Potvrzením registrace prohlašujete, že jste se s těmito informacemi seznámili.`;

function textLhuty(dni) {
    const n = Number(dni) || VYCHOZI_DNI;
    if (n % 365 === 0) {
        const r = n / 365;
        return r === 1 ? 'po dobu 1 roku' : 'po dobu ' + r + ' let';
    }
    if (n === 1) return 'po dobu 1 dne';
    return 'po dobu ' + n + ' dní';
}

function souborGdpr(envPath) {
    return path.join(path.dirname(envPath), 'gdpr.txt');
}

function nactiVlastniText(envPath) {
    try {
        const t = fs.readFileSync(souborGdpr(envPath), 'utf-8').replace(/^﻿/, '').trim();
        return t;
    } catch (e) { return ''; }
}

function uchovavatDni(env) {
    const n = Math.round(Number(env.GDPR_UCHOVAVAT_DNI));
    return Number.isFinite(n) && n >= 1 && n <= 3650 ? n : VYCHOZI_DNI;
}

function autoMazaniZapnuto(env) {
    const n = Math.round(Number(env.GDPR_UCHOVAVAT_DNI));
    if (String(env.GDPR_AUTOMATICKY || '').trim() === '0') return false;
    return env.GDPR_UCHOVAVAT_DNI !== undefined && String(env.GDPR_UCHOVAVAT_DNI).trim() !== '' && Number.isFinite(n) && n >= 1;
}

function textSouhlasu(envPath, env, firma) {
    const vlastni = nactiVlastniText(envPath);
    const zaklad = vlastni || VYCHOZI_TEXT;
    return zaklad
        .replace(/\{firma\}/g, firma || 'provozovatel této recepce')
        .replace(/\{lhuta\}/g, textLhuty(uchovavatDni(env)))
        .replace(/\{dni\}/g, String(uchovavatDni(env)))
        .replace(/([^.])\.\.(?!\.)/g, '$1.');
}

function ulozText(envPath, text) {
    const cil = souborGdpr(envPath);
    const obsah = String(text || '').replace(/\r\n/g, '\n').trim();
    const tmp = cil + '.tmp';
    fs.writeFileSync(tmp, obsah ? obsah + '\n' : '', 'utf-8');
    fs.renameSync(tmp, cil);
}

function souboryOsoby(slozka, id) {
    const vzor = '_nav' + Number(id) + '_';
    try { return fs.readdirSync(slozka).filter(f => f.includes(vzor) && /^(podpis_|fss_)/.test(f)); }
    catch (e) { return []; }
}

function odstranSoubor(cesta) {
    try { fs.rmSync(cesta, { force: true }); return true; } catch (e) { return false; }
}

function smazSouboryOsoby(slozka, id) {
    return souboryOsoby(slozka, id).filter(f => odstranSoubor(path.join(slozka, f))).length;
}

function smazStareSoubory(slozka, hranice) {
    let n = 0;
    let soubory = [];
    try { soubory = fs.readdirSync(slozka); } catch (e) { return 0; }
    for (const f of soubory) {
        if (!/^(podpis_.*\.png|fss_.*\.fss\.enc)$/.test(f)) continue;
        const cesta = path.join(slozka, f);
        try { if (fs.statSync(cesta).mtimeMs < hranice.getTime() && odstranSoubor(cesta)) n++; } catch (e) {}
    }
    return n;
}

function hraniceMazani(dni) {
    const d = new Date();
    d.setHours(0, 0, 0, 0);
    d.setDate(d.getDate() - dni);
    return d;
}

async function spocitejKeSmazani(dbQuery, dni, casText) {
    const h = casText(hraniceMazani(dni));
    const [{ c: navstev }] = await dbQuery('SELECT COUNT(*) c FROM dochazka WHERE cas_prichodu < ?', [h]);
    const [{ c: osob }] = await dbQuery(
        `SELECT COUNT(*) c FROM navstevnici n WHERE n.vytvoreno < ?
         AND NOT EXISTS (SELECT 1 FROM dochazka d WHERE d.navstevnik_id = n.id AND d.cas_prichodu >= ?)`, [h, h]);
    return { navstev: Number(navstev), osob: Number(osob), hranice: h };
}

async function provedMazani({ dbQuery, dni, casText, slozkaPodpisu }) {
    const hranice = hraniceMazani(dni);
    const h = casText(hranice);
    const d = await dbQuery('DELETE FROM dochazka WHERE cas_prichodu < ?', [h]);
    const o = await dbQuery(
        `DELETE FROM navstevnici WHERE vytvoreno < ?
         AND NOT EXISTS (SELECT 1 FROM dochazka d WHERE d.navstevnik_id = navstevnici.id)`, [h]);
    const souboru = slozkaPodpisu ? smazStareSoubory(slozkaPodpisu, hranice) : 0;
    return { navstev: Number((d && d.affectedRows) || 0), osob: Number((o && o.affectedRows) || 0), souboru, hranice: h, cas: new Date().toISOString() };
}

module.exports = {
    smazSouboryOsoby, souboryOsoby, provedMazani, spocitejKeSmazani, hraniceMazani, VYCHOZI_TEXT, VYCHOZI_DNI, textSouhlasu, nactiVlastniText, ulozText, uchovavatDni, autoMazaniZapnuto, textLhuty };
