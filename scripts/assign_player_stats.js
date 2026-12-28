import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import axios from 'axios';
import stringSimilarity from 'string-similarity';

import { recordDataUpdate } from './utils/update_tracker.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// ==================== CONFIGURAZIONE ====================
const LEAGUE_ID = '55'; // Serie A su FotMob
const DEFAULT_SEASON_ID = '36072'; // Serie A 2026/2027 (fallback automatico)
const FOTMOB_STATS_PAGE = `https://www.fotmob.com/leagues/${LEAGUE_ID}/stats/serie`;
const FOTMOB_CDN_BASE = `https://data.fotmob.com/stats/${LEAGUE_ID}/season`;

const DATA_DIR = path.join(__dirname, '..', 'src', 'data');
const SQUADS_JSON = path.join(DATA_DIR, 'squads.json');
const OUTPUT_JSON = path.join(DATA_DIR, 'player_stats.json');
const ALIAS_MAP_FILE = path.join(DATA_DIR, 'alias_map.json');

const HTTP_HEADERS = {
    'User-Agent':
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    'Accept': 'application/json, text/html;q=0.9,*/*;q=0.8',
    'Accept-Language': 'it-IT,it;q=0.9,en-US;q=0.8,en;q=0.7'
};

const TEAM_ALIASES = {
    'internazionale': 'inter',
    'inter milan': 'inter',
    'ac milan': 'milan',
    'hellas verona': 'verona',
    'as roma': 'roma',
    'ss lazio': 'lazio',
    'atalanta bc': 'atalanta',
    'juventus fc': 'juventus',
    'como 1907': 'como',
    'ac monza': 'monza',
    'us lecce': 'lecce',
    'parma calcio 1913': 'parma',
    'venezia fc': 'venezia',
    'genoa cfc': 'genoa',
    'cagliari calcio': 'cagliari',
    'empoli fc': 'empoli',
    'udinese calcio': 'udinese',
    'torino fc': 'torino',
    'bologna fc': 'bologna',
    'acf fiorentina': 'fiorentina',
    'ssc napoli': 'napoli',
    'us sassuolo': 'sassuolo',
    'sassuolo calcio': 'sassuolo',
    'frosinone calcio': 'frosinone'
};

// ==================== NORMALIZZAZIONE E UTILITY ====================

function normalize(str) {
    if (!str) return '';
    return str
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '') // Rimuove gli accenti classici
        .toLowerCase()
        .replace(/ø/g, 'o')              // Scandinavi / europei
        .replace(/æ/g, 'ae')
        .replace(/å/g, 'a')
        .replace(/ß/g, 'ss')
        .replace(/ð/g, 'd')              // Es. Albert Guðmundsson
        .replace(/đ/g, 'd')
        .replace(/ł/g, 'l')
        .replace(/þ/g, 'th')
        .replace(/['’`-]/g, ' ')         // Uniforma apostrofi e trattini (es. N'Dicka, Fitz-Jim)
        .replace(/[^a-z0-9\s.]/g, '')
        .replace(/\s+/g, ' ')
        .trim();
}

function stripInitials(str) {
    return normalize(str)
        .replace(/\b[a-z]{1,2}\.(?:\s*[a-z]{1,2}\.)*/g, '')
        .replace(/\./g, '')
        .replace(/\s+/g, ' ')
        .trim();
}

function compact(str) {
    return stripInitials(str).replace(/\s+/g, '');
}

function extractFantaInitial(rawName) {
    if (!rawName) return null;
    const clean = rawName
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .trim();
    const match = clean.match(/\b([a-zA-Z]{1,2})\.(?:\s*[a-zA-Z]{1,2}\.)*$/);
    return match ? match[1].toLowerCase() : null;
}

function normalizeTeam(teamName) {
    const clean = normalize(teamName).replace(/\./g, '');
    return TEAM_ALIASES[clean] || clean;
}

function getSearchKey(name) {
    const clean = stripInitials(name);
    const parts = clean.split(' ').filter(Boolean);
    if (parts.length === 0) return '';
    return parts.reduce((longest, current) => (current.length > longest.length ? current : longest), '');
}

function parseNumber(val) {
    if (typeof val === 'number') return Number.isFinite(val) ? val : 0;
    if (!val) return 0;
    const parsed = parseFloat(String(val).replace(',', '.'));
    return Number.isFinite(parsed) ? parsed : 0;
}

function round2(val) {
    return Number((val || 0).toFixed(2));
}

// ==================== SCRAPING / FETCH FOTMOB ====================

async function resolveSeasonId() {
    // Supporta override manuale opzionale: node scripts/assign_player_stats.js --season=36072
    const argSeason = process.argv.find((a) => a.startsWith('--season='));
    if (argSeason) return argSeason.split('=')[1].trim();
    if (process.env.FOTMOB_SEASON_ID) return process.env.FOTMOB_SEASON_ID.trim();

    try {
        const res = await axios.get(FOTMOB_STATS_PAGE, {
            headers: HTTP_HEADERS,
            timeout: 15000
        });
        const html = typeof res.data === 'string' ? res.data : JSON.stringify(res.data);

        // Cerca il seasonId nei link o in __NEXT_DATA__ (es. /stats/55/season/36072/)
        const match = html.match(new RegExp(`/stats/${LEAGUE_ID}/season/(\\d+)/`));
        if (match && match[1]) {
            console.log(`🔎 Season ID Serie A rilevato automaticamente da FotMob: ${match[1]}`);
            return match[1];
        }
    } catch (err) {
        console.warn(`⚠️ Impossibile rilevare il seasonId da FotMob (${err.message}). Uso default ${DEFAULT_SEASON_ID}.`);
    }

    return DEFAULT_SEASON_ID;
}

async function fetchStatList(seasonId, statSlug) {
    const url = `${FOTMOB_CDN_BASE}/${seasonId}/${statSlug}.json`;
    const res = await axios.get(url, {
        headers: HTTP_HEADERS,
        timeout: 15000
    });

    const topLists = res.data?.TopLists;
    if (!Array.isArray(topLists) || topLists.length === 0) {
        return [];
    }
    return Array.isArray(topLists[0]?.StatList) ? topLists[0].StatList : [];
}

async function fetchFotmobPlayersStats() {
    const seasonId = await resolveSeasonId();
    console.log(`🌐 Scaricamento statistiche Serie A da FotMob (season ${seasonId})...`);

    // expected_goals contiene xG (StatValue) e Gol (SubStatValue)
    // expected_assists contiene xA (StatValue) e Assist (SubStatValue)
    // goals, goal_assist e rating garantiscono la copertura completa di presenze/minuti
    const endpoints = ['expected_goals', 'expected_assists', 'goals', 'goal_assist', 'rating'];

    const results = await Promise.allSettled(
        endpoints.map((slug) => fetchStatList(seasonId, slug))
    );

    const listsBySlug = {};
    endpoints.forEach((slug, idx) => {
        if (results[idx].status === 'fulfilled') {
            listsBySlug[slug] = results[idx].value;
            console.log(`   ✔ ${slug}.json: ${results[idx].value.length} giocatori`);
        } else {
            listsBySlug[slug] = [];
            console.warn(`   ⚠️ ${slug}.json non disponibile: ${results[idx].reason?.message}`);
        }
    });

    const playersById = new Map();

    const ensurePlayer = (item) => {
        // Nota: FotMob usa storicamente il nome campo "ParticiantId" (con refuso)
        const rawId = item.ParticiantId ?? item.ParticipantId;
        const key = rawId
            ? String(rawId)
            : `${normalize(item.ParticipantName)}::${normalizeTeam(item.TeamName)}`;

        if (!playersById.has(key)) {
            playersById.set(key, {
                fotmobId: rawId ? String(rawId) : null,
                player: item.ParticipantName || '',
                team: item.TeamName || '',
                apps: 0,
                min: 0,
                goals: 0,
                assists: 0,
                xG: 0,
                xA: 0
            });
        }

        const p = playersById.get(key);
        const matches = parseInt(item.MatchesPlayed, 10) || 0;
        const minutes = parseInt(item.MinutesPlayed, 10) || 0;
        if (matches > p.apps) p.apps = matches;
        if (minutes > p.min) p.min = minutes;
        if (!p.team && item.TeamName) p.team = item.TeamName;
        return p;
    };

    // 1. xG + Gol (SubStatValue)
    for (const item of listsBySlug.expected_goals) {
        const p = ensurePlayer(item);
        p.xG = parseNumber(item.StatValue);
        const subGoals = parseInt(item.SubStatValue, 10) || 0;
        if (subGoals > p.goals) p.goals = subGoals;
    }

    // 2. xA + Assist (SubStatValue)
    for (const item of listsBySlug.expected_assists) {
        const p = ensurePlayer(item);
        p.xA = parseNumber(item.StatValue);
        const subAssists = parseInt(item.SubStatValue, 10) || 0;
        if (subAssists > p.assists) p.assists = subAssists;
    }

    // 3. Gol ufficiali (backup/conferma)
    for (const item of listsBySlug.goals) {
        const p = ensurePlayer(item);
        const g = parseInt(item.StatValue, 10) || 0;
        if (g > p.goals) p.goals = g;
    }

    // 4. Assist ufficiali (backup/conferma)
    for (const item of listsBySlug.goal_assist) {
        const p = ensurePlayer(item);
        const a = parseInt(item.StatValue, 10) || 0;
        if (a > p.assists) p.assists = a;
    }

    // 5. Rating (cattura eventuali giocatori con presenze/minuti ma 0 in xG/xA)
    for (const item of listsBySlug.rating) {
        ensurePlayer(item);
    }

    const merged = Array.from(playersById.values()).map((p) => {
        const xG = round2(p.xG);
        const xA = round2(p.xA);
        const xG90 = p.min > 0 ? round2((p.xG / p.min) * 90) : 0;
        const xA90 = p.min > 0 ? round2((p.xA / p.min) * 90) : 0;

        return {
            ...p,
            xG,
            xA,
            xG90,
            xA90
        };
    });

    if (merged.length === 0) {
        throw new Error(
            'Nessun dato giocatore recuperato da FotMob. Verifica connessione o passa --season=<id>.'
        );
    }

    console.log(`📦 Totale giocatori unici estratti da FotMob: ${merged.length}`);
    return merged;
}

// ==================== MATCHING GIOCATORI ====================

function findMatchingStat(giocatore, statsData, aliasMap) {
    const normSquadra = normalizeTeam(giocatore.squadraSerieA);
    const normLocalFull = normalize(giocatore.nome);
    const normLocalBase = stripInitials(giocatore.nome);
    const compactLocal = compact(giocatore.nome);
    const localInitial = extractFantaInitial(giocatore.nome);
    const searchKey = getSearchKey(giocatore.nome);

    // Filtra prima per squadra di Serie A (evita omonimie tra squadre diverse)
    const teamCandidates = statsData.filter((stat) => {
        const fmTeam = normalizeTeam(stat.team);
        return fmTeam === normSquadra || fmTeam.includes(normSquadra) || normSquadra.includes(fmTeam);
    });

    if (teamCandidates.length === 0) return null;

    // Verifica compatibilità iniziale (es. "Adams C." vs "Ché Adams" -> OK, vs "Akor Adams" -> NO)
    const isInitialCompatible = (fmName) => {
        if (!localInitial) return true;
        const tokens = normalize(fmName).split(' ').filter(Boolean);
        if (tokens.length <= 1) return true;
        return tokens[0].startsWith(localInitial) || localInitial.startsWith(tokens[0]);
    };

    // 1. Lookup tramite alias_map.json
    const aliasMatch = teamCandidates.find((stat) => {
        const fmNorm = normalize(stat.player);
        const mapped = aliasMap[fmNorm];
        if (!mapped || mapped === '__ignore__') return false;
        return (
            mapped === normLocalFull ||
            stripInitials(mapped) === normLocalBase ||
            compact(mapped) === compactLocal
        );
    });
    if (aliasMatch) return aliasMatch;

    // 2. Match esatto / compatto (risolve "Delprato" vs "Enrico Del Prato", "N'Dicka" vs "Evan Ndicka")
    const exactMatch = teamCandidates.find((stat) => {
        if (!isInitialCompatible(stat.player)) return false;
        const fmNorm = stripInitials(stat.player);
        const fmCompact = compact(stat.player);
        return (
            fmNorm === normLocalBase ||
            fmCompact === compactLocal ||
            (compactLocal.length >= 4 && fmCompact.endsWith(compactLocal))
        );
    });
    if (exactMatch) return exactMatch;

    // 3. Match su token / searchKey
    const tokenCandidates = teamCandidates.filter((stat) => {
        if (!isInitialCompatible(stat.player)) return false;
        const fmNorm = stripInitials(stat.player);
        return searchKey.length >= 4 && fmNorm.includes(searchKey);
    });
    if (tokenCandidates.length === 1) return tokenCandidates[0];

    // 4. Fuzzy match protetto sui soli candidati della stessa squadra di Serie A
    const eligible = teamCandidates.filter((stat) => isInitialCompatible(stat.player));
    if (eligible.length === 0) return null;

    const candidateNames = eligible.map((stat) => {
        const tokens = stripInitials(stat.player).split(' ');
        return tokens.length > 1 ? tokens.slice(1).join(' ') : tokens[0];
    });

    const fuzzy = stringSimilarity.findBestMatch(normLocalBase, candidateNames);
    if (fuzzy.bestMatch.rating >= 0.72) {
        return eligible[fuzzy.bestMatchIndex];
    }

    return null;
}

// ==================== MAIN ====================

async function assignStats() {
    try {
        if (!fs.existsSync(SQUADS_JSON)) {
            throw new Error(`Il file ${SQUADS_JSON} non esiste. Esegui prima create_squads.js`);
        }

        // 1. Lettura dati rose
        const rawJson = fs.readFileSync(SQUADS_JSON, 'utf-8');
        const squadreFanta = JSON.parse(rawJson);

        // 2. Lettura Mappa Alias (se esiste)
        const aliasMap = {};
        if (fs.existsSync(ALIAS_MAP_FILE)) {
            const rawAlias = fs.readFileSync(ALIAS_MAP_FILE, 'utf-8');
            const parsedAlias = JSON.parse(rawAlias);
            for (const [key, value] of Object.entries(parsedAlias)) {
                if (key.startsWith('_')) continue;
                aliasMap[normalize(key)] = normalize(value);
            }
        }

        // 3. Scaricamento statistiche live da FotMob
        const statsData = await fetchFotmobPlayersStats();

        const giocatoriFlat = [];
        let matchedCount = 0;
        const unmatchedPlayers = [];

        // 4. Incrocio dati
        squadreFanta.forEach((team) => {
            team.giocatori.forEach((giocatore) => {
                if (giocatore.ruolo === 'P') return;

                const matchedStat = findMatchingStat(giocatore, statsData, aliasMap);

                let statistiche = { apps: 0, min: 0, goals: 0, assists: 0, xG: 0, xA: 0, xG90: 0, xA90: 0 };

                if (matchedStat) {
                    matchedCount++;
                    statistiche = {
                        apps: matchedStat.apps,
                        min: matchedStat.min,
                        goals: matchedStat.goals,
                        assists: matchedStat.assists,
                        xG: matchedStat.xG,
                        xA: matchedStat.xA,
                        xG90: matchedStat.xG90,
                        xA90: matchedStat.xA90
                    };
                } else {
                    unmatchedPlayers.push(`${giocatore.nome} (${giocatore.squadraSerieA}) - ${team.squadra}`);
                }

                giocatoriFlat.push({
                    id: giocatore.id,
                    nome: giocatore.nome,
                    ruolo: giocatore.ruolo,
                    squadraSerieA: giocatore.squadraSerieA,
                    fantaSquadra: team.squadra,
                    prezzoAcquisto: giocatore.prezzoAcquisto,
                    stats: statistiche
                });
            });
        });

        // 5. Salvataggio e Report
        fs.writeFileSync(OUTPUT_JSON, JSON.stringify(giocatoriFlat, null, 4), 'utf-8');
        recordDataUpdate('stats');

        console.log(`\n=== REPORT ASSEGNAZIONE STATISTICHE (FOTMOB) ===`);
        console.log(`✅ Giocatori abbinati con successo: ${matchedCount}`);

        if (unmatchedPlayers.length > 0) {
            console.log(`\n⚠️ ATTENZIONE: ${unmatchedPlayers.length} giocatori non hanno trovato corrispondenza:`);
            unmatchedPlayers.forEach((p) => console.log(`   - ${p}`));
            console.log(
                `\n(Nota: chi ha 0 minuti giocati in Serie A non compare nelle liste FotMob. Per soprannomi o grafie diverse aggiungi la voce in src/data/alias_map.json).`
            );
        } else {
            console.log(`\n🎉 Ottimo! Tutti i giocatori di movimento hanno trovato corrispondenza.`);
        }

        console.log(`\n💾 Salvataggio completato in: ${OUTPUT_JSON}\n`);
    } catch (error) {
        console.error('❌ Si è verificato un errore:', error.message);
        process.exit(1);
    }
}

assignStats();
