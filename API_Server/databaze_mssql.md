# Připojení na existující Microsoft SQL Server (Hel_MJ_Test)

Server se umí místo MariaDB připojit na existující MSSQL databázi.
Do existující databáze se pouze čte a zapisují záznamy – server na ní
nespouští žádné CREATE/ALTER, schéma zůstává tak, jak je.

## Konfigurace (.env serveru)

```
DB_TYP=mssql
DB_CONNECTION_STRING=Data Source=LIN-SQL1;Initial Catalog=Hel_MJ_Test;User ID=...;Password=...;Connect Timeout=30;Encrypt=True;Trust Server Certificate=True
```

Názvy tabulek (výchozí odpovídají dokumentaci, jde je změnit):

```
DB_TABULKA_NAVSTEVNICI=TabEnNavstevnici
DB_TABULKA_DOCHAZKA=TabEnDochazka
DB_TABULKA_PRAVIDLA=TabEnPravidla
```

Bez DB_CONNECTION_STRING se použijí DB_HOST / DB_PORT / DB_NAME / DB_USER /
DB_PASSWORD (s Encrypt + TrustServerCertificate zapnutými).

Vyžaduje `npm install` (přibyla závislost mssql). Přihlašovací údaje patří
jen do .env – ne do kódu ani dokumentace v repozitáři.

## Co se děje uvnitř

Dotazy jsou v kódu jedny a překládají se za běhu: názvy tabulek na
[dbo].[TabEn…], NOW() na GETDATE(), DATE_FORMAT na FORMAT, LIMIT na
OFFSET/FETCH, ? na @p0…; INSERT vrací SCOPE_IDENTITY(). Očekávané sloupce
odpovídají dokumentaci: navstevnici (id IDENTITY, jmeno, email, telefon,
spolecnost, podpis_base64, fss_encrypted, vytvoreno), dochazka (id IDENTITY,
navstevnik_id, stav 'Uvnitr'/'Odesel', cas_prichodu, cas_odchodu,
podpis_vstup_base64, fss_encrypted), pravidla (id IDENTITY, obsah, poradi).

## Nastavení v průvodci instalací

V kroku „Databáze a hlídání provozu" je přepínač MySQL/MariaDB ↔ Microsoft
SQL Server. Pro SQL Server se vyplní connection string a názvy tří tabulek
(předvyplněné TabEn…), tlačítko „Otestovat připojení" ověří dostupnost
serveru a existenci tabulek (jen čtení přes INFORMATION_SCHEMA + COUNT).
Dokončení průvodce pak zapíše DB_TYP, DB_CONNECTION_STRING a DB_TABULKA_*
do .env serveru.

## Omezení na MSSQL

- Export databáze ze správy je jen pro MariaDB/MySQL – na SQL Serveru
  použijte BACKUP DATABASE.
- Průvodce instalací při DB_TYP=mssql krok databáze přeskakuje a do
  databáze nezasahuje.
- Prohlížení a úpravy tabulek ve webové správě fungují (přes
  INFORMATION_SCHEMA).
