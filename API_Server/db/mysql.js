const ZAKLADNI_TABULKY = [
    `CREATE TABLE IF NOT EXISTS navstevnici (
        id INT AUTO_INCREMENT PRIMARY KEY,
        jmeno VARCHAR(255) NOT NULL,
        email VARCHAR(255) NOT NULL,
        telefon VARCHAR(30) DEFAULT NULL,
        spolecnost VARCHAR(255) DEFAULT NULL,
        podpis_base64 LONGTEXT DEFAULT NULL,
        fss_encrypted LONGTEXT DEFAULT NULL,
        vytvoreno DATETIME DEFAULT CURRENT_TIMESTAMP,
        INDEX idx_jmeno (jmeno),
        INDEX idx_email (email)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_czech_ci`,
    `CREATE TABLE IF NOT EXISTS dochazka (
        id INT AUTO_INCREMENT PRIMARY KEY,
        navstevnik_id INT NOT NULL,
        stav ENUM('Uvnitr','Odesel') NOT NULL DEFAULT 'Uvnitr',
        cas_prichodu DATETIME DEFAULT NULL,
        cas_odchodu DATETIME DEFAULT NULL,
        podpis_vstup_base64 LONGTEXT DEFAULT NULL,
        fss_encrypted LONGTEXT DEFAULT NULL,
        INDEX idx_navstevnik (navstevnik_id),
        INDEX idx_stav (stav),
        CONSTRAINT fk_dochazka_navstevnik FOREIGN KEY (navstevnik_id) REFERENCES navstevnici(id) ON DELETE CASCADE ON UPDATE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_czech_ci`,
    `CREATE TABLE IF NOT EXISTS pravidla (
        id INT AUTO_INCREMENT PRIMARY KEY,
        obsah LONGTEXT NOT NULL,
        poradi INT NOT NULL DEFAULT 1,
        INDEX idx_poradi (poradi)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_czech_ci`
];

const HOSTITELE = `CREATE TABLE IF NOT EXISTS hostitele (
    id INT AUTO_INCREMENT PRIMARY KEY,
    jmeno VARCHAR(160) NOT NULL,
    email VARCHAR(255) DEFAULT NULL,
    oddeleni VARCHAR(160) DEFAULT NULL,
    telefon VARCHAR(40) DEFAULT NULL,
    aktivni TINYINT(1) NOT NULL DEFAULT 1,
    vytvoreno DATETIME DEFAULT CURRENT_TIMESTAMP,
    INDEX idx_hostitele_aktivni (aktivni),
    INDEX idx_hostitele_jmeno (jmeno)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_czech_ci`;

async function sloupceTabulky(dotaz, tabulka) {
    const radky = await dotaz('SELECT COLUMN_NAME AS c FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?', [tabulka]);
    return new Set(radky.map(r => String(r.c).toLowerCase()));
}

async function migrujMysql(dotaz, log = console) {
    const vysledek = { provedeno: [], chyby: [] };
    const krok = async (popis, sql) => {
        try { await dotaz(sql); vysledek.provedeno.push(popis); }
        catch (e) { vysledek.chyby.push(popis + ': ' + e.message); log.warn('migrace mysql (' + popis + ') selhala: ' + e.message); }
    };
    for (const sql of ZAKLADNI_TABULKY) await krok('základní tabulky', sql);
    await krok('tabulka hostitele', HOSTITELE);
    let sloupce;
    try { sloupce = await sloupceTabulky(dotaz, 'dochazka'); }
    catch (e) { vysledek.chyby.push('kontrola sloupců: ' + e.message); return vysledek; }
    if (!sloupce.has('hostitel_id')) await krok('sloupec dochazka.hostitel_id', 'ALTER TABLE dochazka ADD COLUMN hostitel_id INT NULL DEFAULT NULL, ADD INDEX idx_dochazka_hostitel (hostitel_id)');
    if (!sloupce.has('ucel')) await krok('sloupec dochazka.ucel', 'ALTER TABLE dochazka ADD COLUMN ucel VARCHAR(120) NULL DEFAULT NULL');
    return vysledek;
}

async function maRozsireneSchema(dotaz) {
    try {
        const sloupce = await sloupceTabulky(dotaz, 'dochazka');
        const host = await sloupceTabulky(dotaz, 'hostitele');
        return sloupce.has('hostitel_id') && sloupce.has('ucel') && host.has('email');
    } catch (e) { return false; }
}

module.exports = { migrujMysql, maRozsireneSchema };
