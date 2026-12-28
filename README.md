# La penna del Martedì 🖋️⚽

"*La penna del Martedì*" è il quotidiano ufficiale della lega Fantamacrì. È un sito web statico ad alte prestazioni generato con Astro, progettato per raccontare la cronaca, i drammi e i trionfi di ogni fanta-giornata.

## 🔗 Link Rapidi
- 🌐 **Sito Ufficiale:** [https://fantagazzetta.vercel.app](https://fantagazzetta.vercel.app)
- 🏆 **Classifica Ufficiale:** [Leghe Fantacalcio](https://leghe.fantacalcio.it/fantamacri-26-27/view/competition/384061/standings)
- 🔮 **Analisi Statistica:** [Fantaculo](https://fantaculo.it/analisi/FANTAMACRI%2026-27/Campionato%25202026%252F27/384061)
- 📊 **Statistiche Esterne:** [Understat Serie A](https://understat.com/league/Serie_A)
- 🏰 **Sponsor:** [Visita il meraviglioso borgo di Caccuri!](https://it.wikipedia.org/wiki/Caccuri)

---

L'interfaccia si ispira all'eleganza delle storiche testate sportive, offrendo articoli dettagliati, pagelle della redazione, un archivio storico delle giornate precedenti, una dashboard laterale con le classifiche e una sezione predittiva pre-partita basata sulle quote dei bookmaker e sulle probabili formazioni.

## 🛠️ Come funziona il progetto

Il sito è costruito per separare completamente il codice dal contenuto editoriale e dai dati statistici:
- **Articoli:** Vengono scritti in formato Markdown (`.md`) all'interno della cartella `src/content/articles/`. Ogni file genera in automatico la sua pagina web dedicata e compare nella Home Page in ordine cronologico.
- **Classifiche e rose:** I dati della lega sono tracciati in `src/data/standings.json` e `src/data/squads.json`. Modificando o ricreando questi file, la Home Page e le schede squadra si aggiornano in automatico.
- **Statistiche & proiezioni (xFM):** Gli script in `scripts/` incrociano i dati di Understat, The Odds API e Fantacalcio.it per generare le metriche storiche e le proiezioni probabilistiche della giornata.
- **Pagina riservata alle schedine e ai pronostici:** Tramite i valori di xFM dei giocatori di ogni fantasquadra, è possibile giocare dei crediti virtuali sulle principali quote che il sito mette a disposizione.
- **Immagini e loghi:** Sono contenuti nella cartella `public/`. I loghi delle squadre vengono associati automaticamente al nome presente nel JSON della classifica e i colori sociali sono sincronizzati da `team_colors.json`.

## 🤖 Automazione con Makefile (metodo consigliato)

Per semplificare l'aggiornamento dei dati senza dover incollare lunghi percorsi nel terminale, il progetto sfrutta un `Makefile`.
Assicurati di aver scaricato i file necessari nella cartella `~/Downloads` e configurato il file `.env` per le API.

Usa questi comandi dalla root del progetto:

### Aggiornamento dati Post-Giornata e Roster
- **`make`** (o **`make update-all`**): Esegue in sequenza l'assegnazione delle statistiche di rendimento e l'aggiornamento della classifica generale.
- **`make squads`**: Genera le rose aggiornate incrociando listone e CSV (da eseguire post-mercato o scambi).

### Pipeline previsionale giornata (Quote & Titolarità)
- **`make pre-match`**: Esegue in sequenza l'intera pipeline predittiva (quote giocatori, quote portieri, probabili formazioni e calcolo dell'Expected Fantavoto).

### Utility e Configurazione
- **`make sync-readme`**: Rigenera e sincronizza il README.md con i dati presenti in `league.config.json`.
- **`make logos`**: Estrae la palette cromatica dai loghi delle squadre e salva `team_colors.json`.
- **`make bets-active`**: Mostra da terminale tutte le schedine ancora `in_corso` su Supabase, con il dettaglio degli eventi e l'esposizione potenziale complessiva.
- **`make bets-all`**: Mostra lo storico completo di tutte le schedine (in corso, vinte e perse) con riepilogo di puntate e vincite.
- **`make clean-downloads`**: Rimuove i file XLSX/CSV temporanei scaricati in `~/Downloads`.
- **`make dev`**: Avvia il server locale di Astro.

---

## 📥 Dettaglio script, tempistiche e sorgenti dati

### ⚽ 1. Creazione delle Squadre e dei Roster

* **Quando eseguirlo:** Dopo le aste iniziali, sessioni di riparazione o scambi ufficializzati.
* **Sorgenti:**
  1. [Listone Quotazioni Fantacalcio](https://www.fantacalcio.it/quotazioni-fantacalcio) (Excel).
  2. [Rosters Fantamacrì](https://leghe.fantacalcio.it/fantamacri-26-27/view/rosters/) (CSV).

* **Comando:**
```bash
node scripts/create_squads.js ~/Downloads/Quotazioni_Fantacalcio_Stagione_2026_27.xlsx ~/Downloads/'fantamacri-26-27_rosters_*.csv'
```

### 🏆 2. Aggiornare la classifica ufficiale
- **Quando eseguirlo:** Il martedì mattina, alla chiusura ufficiale della giornata di Fantacalcio.
- **Sorgente:** [Classifica Fantamacrì 2026/27](https://leghe.fantacalcio.it/fantamacri-26-27/view/competition/384061/standings) (scarica il file Excel).
- **Comando:**
```bash
node scripts/ranking_reader.js ~/Downloads/Classifica_Campionato-2026-27.xlsx
```

### 📊 3. Aggiornare le statistiche dei giocatori (FotMob)

* **Quando eseguirlo:** Il martedì dopo la conclusione di tutte le partite del turno di Serie A.
* **Sorgente:** [Statistiche Serie A - FotMob](https://www.fotmob.com/it/leagues/55/stats/serie) (estrazione automatica dai feed JSON di FotMob).
* **Comando:**
```bash
node scripts/assign_player_stats.js
```
*Output:* `src/data/player_stats.json`.

> (In alternativa esegui `make stats`. 
> Per forzare un ID stagione specifico:
> `node scripts/assign_player_stats.js --season=36072`.

### 🗓️ 4. Inserimento del calendario di lega

* **Quando eseguirlo:** Meglio farlo ogni giornata, in modo che tenga conto del punteggio cumulativo della lega.
* **Sorgente:** [Calendario Fantamacrì](https://leghe.fantacalcio.it/fantamacri-26-27/view/competition/384061/fixtures).
* **Comando:**
```bash
node scripts/gen_calendar.js
```
*Output:* `src/data/calendar.json`.

### 💰 5. Calcolo delle schedine alla fine della fantagiornata

* **Quando eseguirlo:** Al termine di ogni giornata, in modo che vengano calcolate le schedine ancora "in corso". **È necessario aver scaricato prima il calendario della relativa fantagiornata!**
* **Comando:**
```bash
node scripts/evaluate_bets.js
```
*Output:* modifica del database ed invio delle schedine via e-mail.

### 🎯 6. Pipeline previsionale quote & titolarità (`pre-match`)

Questa suite prepara l'analisi della giornata in arrivo per consigliare chi schierare.

> ⚠️ **Tempistica consigliata:** Esegui questi comandi **tra il venerdì sera e il sabato mattina** (a poche ore dalla consegna delle formazioni). Eseguirli a inizio settimana genererebbe molti campi `null`, poiché i bookmaker quotano i Player Props e aprono le linee dettagliate solo a ridosso dei match.

1. **Quote giocatori di movimento e portieri (`scripts/fetch_all_odds.js`):**
Interroga *The Odds API v4* per i mercati `player_goal_scorer_anytime`, `player_goals` (doppietta Over 1.5), `player_assists`, `player_to_receive_card` (`player_to_receive_red_card` opzionale) e `team_totals`.
```bash
node scripts/fetch_all_odds.js
```
*Output:* `src/data/daily_odds.json` e `src/data/daily_gk_odds.json`.

2. **Scraping % di titolarità (`scripts/get_indeces.js`):**
Estrae in tempo reale da [Fantacalcio.it - Probabili Formazioni](https://www.fantacalcio.it/probabili-formazioni-serie-a) le percentuali dei titolari e le quote dei ballottaggi per ogni giocatore in `squads.json`.
```bash
node scripts/get_indeces.js
```
*Output:* `src/data/prob_indeces.json`.

3. **Calcolo fantavoto attesa ($xFM$) (`scripts/calculate_xFM.js`):**
Incrocia tutti i dati precedenti applicando il modello a base voto 6.0, ponderando i bonus/malus attesi (gol **+3**, doppietta **+3**, assist **+1**, giallo **-0.5**, rosso **-1**, autogol **-2**, clean sheet portiere **+1**) e la probabilità di voto dalla titolarità.
```bash
node scripts/calculate_xFM.js
```
*Output:* `src/data/xFMs.json`.

*Nota:* Con il comando **`make pre-match`** tutti e quattro i passaggi vengono eseguiti automaticamente in sequenza.

### 🏆 7. Calcolo quote antepost del campionato (`antepost.json`)

* **Quando eseguirlo:** Dopo aver aggiornato il calendario del martedì (`make calendar`) e/o dopo aver generato i nuovi `xFM` del venerdì/sabato (`make pre-match`).
* **Cosa fa:** Esegue 10.000 simulazioni Monte Carlo (distribuzione Gamma Traslata + Shrinkage Bayesiano) su tutte le giornate non ancora giocate di `calendar.json`, congelando le quote in `src/data/antepost.json`. 
Lo script verifica automaticamente `last_updates.json` e `betting_window.json`: se `xFMs.json` appartiene alla giornata appena conclusa, lo ignora e calcola le quote usando il 100% dei dati storici.
* **Comando:**
```bash
node scripts/calculate_antepost.js
```
*Output:* `src/data/antepost.json`.

### 🎟️ 8. Riepilogo delle schedine (`list_bets.js`)

- **Quando eseguirlo:** In qualsiasi momento per monitorare le giocate aperte prima del calcolo post-giornata o consultare lo storico completo delle schedine degli iscritti.
- **Cosa fa:** Interroga la tabella `iscritti` su Supabase, aggrega le schedine ordinate per giornata e stato (`⏳ IN CORSO`, `✅ VINTA`, `❌ PERSA`) e stampa un riepilogo di crediti puntati, vincite ed esposizione aperta.
- **Comandi:**
```bash
  node scripts/list_bets.js --active                  # make bets-active (solo in corso)
  node scripts/list_bets.js --all                     # make bets-all (tutte le schedine)
  node scripts/list_bets.js --all --round=15          # filtra per giornata di lega
  node scripts/list_bets.js --active --user=mario     # filtra per nome o email utente
```

### 🏟️ 9. Modifica logo o colori squadra

* **Quando eseguirlo:** Se viene aggiornata l'immagine di un logo in `public/`.
* **Comando:**
```bash
node scripts/gen_team_colors.js
```
*Output:* `src/data/team_colors.json`.
