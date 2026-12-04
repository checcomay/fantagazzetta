import fs from 'fs/promises';
import path from 'path';
import { fileURLToPath } from 'url';
import { recordDataUpdate } from './utils/update_tracker.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// ==================== PERCORSI FILE ====================
const CALENDAR_PATH = path.resolve(__dirname, '../src/data/calendar.json');
const XFMS_PATH = path.resolve(__dirname, '../src/data/xFMs.json');
const LAST_UPDATES_PATH = path.resolve(__dirname, '../src/data/last_updates.json');
const BETTING_WINDOW_PATH = path.resolve(__dirname, '../src/data/betting_window.json');
const OUTPUT_PATH = path.resolve(__dirname, '../src/data/antepost.json');

// ==================== PARAMETRI MODELLO ====================
const SIMULATIONS = 10000;       // 10.000 campionati simulati lato server per stabilità elevata
const PRIOR_WEIGHT_GAMES = 6;    // Peso Shrinkage Bayesiano verso la media di lega
const SCORE_FLOOR = 48.0;        // Pavimento fisiologico per la Gamma Traslata
const XFM_MAX_AGE_DAYS = 4;      // Età massima (giorni) di xFMs.json per considerarlo valido

// ==================== UTILITY LETTURA FILE ====================
async function readJsonSafe(filePath, fallback = null) {
  try {
    const raw = await fs.readFile(filePath, 'utf-8');
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

// ==================== VERIFICA VALIDITÀ xFM PER LA PROSSIMA GIORNATA ====================
/**
 * Verifica che xFMs.json si riferisca effettivamente alla prossima giornata da giocare
 * e non alla giornata appena calcolata/registrata in calendar.json.
 */
function validateXfmForNextRound(xFMsData, lastUpdates, bettingWindow, nextRoundObj) {
  if (!Array.isArray(xFMsData) || xFMsData.length === 0) {
    return { valid: false, reason: 'xFMs.json assente o vuoto' };
  }

  if (!nextRoundObj) {
    return { valid: false, reason: 'Campionato concluso (nessuna giornata residua)' };
  }

  const xfmTs = lastUpdates?.xfm ? new Date(lastUpdates.xfm).getTime() : NaN;
  const oddsTs = lastUpdates?.odds ? new Date(lastUpdates.odds).getTime() : NaN;
  const calTs = lastUpdates?.calendar ? new Date(lastUpdates.calendar).getTime() : NaN;

  // Controllo 1: Timestamp xFM mancante in last_updates.json
  if (isNaN(xfmTs)) {
    return { valid: false, reason: 'Timestamp xfm assente in last_updates.json' };
  }

  // Controllo 2: xFM o Quote generati PRIMA dell'ultimo aggiornamento del calendario
  // (Caso tipico del martedì: calendar.json contiene i nuovi risultati, ma xFMs.json è del weekend precedente)
  if (!isNaN(calTs) && xfmTs < calTs) {
    return {
      valid: false,
      reason: `xFMs.json (${lastUpdates.xfm}) è precedente all'ultimo aggiornamento calendario (${lastUpdates.calendar}): riferito alla giornata appena giocata`
    };
  }
  if (!isNaN(calTs) && !isNaN(oddsTs) && oddsTs < calTs) {
    return {
      valid: false,
      reason: `Le quote API (${lastUpdates.odds}) sono precedenti all'ultimo aggiornamento calendario (${lastUpdates.calendar})`
    };
  }

  // Controllo 3: Finestra betting già iniziata o scaduta (se betting_window.json è presente)
  if (bettingWindow?.first_kickoff) {
    const firstKickoffMs = new Date(bettingWindow.first_kickoff).getTime();
    if (!isNaN(firstKickoffMs) && firstKickoffMs < Date.now()) {
      return {
        valid: false,
        reason: `La finestra di betting di xFMs.json è già iniziata/passata (first_kickoff: ${bettingWindow.first_kickoff})`
      };
    }
  }

  // Controllo 4: Dati xFM più vecchi di XFM_MAX_AGE_DAYS giorni
  const ageDays = (Date.now() - xfmTs) / (1000 * 60 * 60 * 24);
  if (ageDays >= XFM_MAX_AGE_DAYS) {
    return {
      valid: false,
      reason: `xFMs.json obsoleto (${Math.floor(ageDays)} giorni fa, soglia max ${XFM_MAX_AGE_DAYS} giorni)`
    };
  }

  return {
    valid: true,
    reason: `xFMs.json valido e aggiornato per la ${nextRoundObj.round}ª giornata`
  };
}

// ==================== CAMPIONAMENTO GAMMA TRASLATA (MARSAGLIA-TSANG) ====================
function randomNormal() {
  const u1 = Math.random() || 1e-9;
  const u2 = Math.random();
  return Math.sqrt(-2.0 * Math.log(u1)) * Math.cos(2.0 * Math.PI * u2);
}

function sampleGamma(shape, scale) {
  if (shape < 1) {
    const u = Math.random() || 1e-9;
    return sampleGamma(shape + 1, scale) * Math.pow(u, 1.0 / shape);
  }
  const d = shape - 1.0 / 3.0;
  const c = 1.0 / Math.sqrt(9.0 * d);
  while (true) {
    const x = randomNormal();
    let v = 1.0 + c * x;
    if (v <= 0) continue;
    v = v * v * v;
    const u = Math.random() || 1e-9;
    if (u < 1.0 - 0.0331 * (x * x) * (x * x)) {
      return d * v * scale;
    }
    if (Math.log(u) < 0.5 * x * x + d * (1.0 - v + Math.log(v))) {
      return d * v * scale;
    }
  }
}

function sampleFantaScore(mean, std, floor = SCORE_FLOOR) {
  const shiftedMean = Math.max(5.0, mean - floor);
  const variance = Math.max(9.0, std * std);
  const shape = (shiftedMean * shiftedMean) / variance;
  const scale = variance / shiftedMean;
  return floor + sampleGamma(shape, scale);
}

function fantaPointsToGoals(score) {
  if (score < 66) return 0;
  return Math.floor((score - 60) / 6);
}

// ==================== CONVERSIONE PROBABILITÀ -> QUOTA ANTEPOST ====================
function probToAntepostOdd(prob, hasRemainingRounds = true) {
  if (prob <= 0) return hasRemainingRounds ? '1000' : '—';
  if (prob <= 0.001) return '1000';
  if (prob >= 0.995) return '1.01';

  const marginedProb = Math.min(0.985, Math.max(0.002, prob * 1.08));
  const rawOdd = 1 / marginedProb;

  let step;
  if (rawOdd < 2.0) step = 0.01;
  else if (rawOdd < 3.0) step = 0.05;
  else if (rawOdd < 6.0) step = 0.1;
  else if (rawOdd < 12.0) step = 0.25;
  else if (rawOdd < 25.0) step = 0.5;
  else if (rawOdd < 100.0) step = 1;
  else step = 5;

  const rounded = Math.round(rawOdd / step) * step;
  return String(Number(rounded.toFixed(2)));
}

// ==================== MAIN ====================
async function main() {
  console.log(`🏆 Avvio simulazione quote Antepost (${SIMULATIONS} campionati Monte Carlo)...`);

  const [calendarData, xFMsData, lastUpdates, bettingWindow] = await Promise.all([
    readJsonSafe(CALENDAR_PATH),
    readJsonSafe(XFMS_PATH, []),
    readJsonSafe(LAST_UPDATES_PATH, {}),
    readJsonSafe(BETTING_WINDOW_PATH, null)
  ]);

  if (!calendarData || !Array.isArray(calendarData.rounds) || calendarData.rounds.length === 0) {
    console.error('❌ Errore: calendar.json mancante o non valido.');
    process.exit(1);
  }

  const allRounds = calendarData.rounds;
  const playedRounds = allRounds.filter((r) => r.matches.some((m) => m.played));
  const remainingRounds = allRounds.filter((r) => r.matches.some((m) => !m.played));
  const nextRoundObj = remainingRounds[0] || null;

  // 1. VALIDAZIONE xFM
  const xfmCheck = validateXfmForNextRound(xFMsData, lastUpdates, bettingWindow, nextRoundObj);
  if (xfmCheck.valid) {
    console.log(`✅ Validazione xFM superata: ${xfmCheck.reason}`);
  } else {
    console.warn(`⚠️ xFM NON utilizzato (fallback storico puro): ${xfmCheck.reason}`);
  }

  // 2. RACCOLTA SQUADRE E STATISTICHE REALI DA calendar.json
  const teamNamesSet = new Set();
  for (const r of allRounds) {
    for (const m of r.matches) {
      if (m.home) teamNamesSet.add(m.home.trim());
      if (m.away) teamNamesSet.add(m.away.trim());
    }
  }
  const teamNames = Array.from(teamNamesSet);
  const numTeams = teamNames.length;

  const teamXfmMap = new Map();
  if (xfmCheck.valid) {
    for (const t of xFMsData) {
      if (t.fantasy_team && typeof t.projected_top11_score === 'number') {
        teamXfmMap.set(t.fantasy_team.toLowerCase().trim(), t.projected_top11_score);
      }
    }
  }

  const currentStats = {};
  for (const name of teamNames) {
    currentStats[name] = {
      name,
      points: 0,
      totalFantaPoints: 0,
      scores: []
    };
  }

  const allLeagueScores = [];

  for (const r of playedRounds) {
    for (const m of r.matches) {
      if (!m.played) continue;

      const home = currentStats[m.home.trim()];
      const away = currentStats[m.away.trim()];
      if (!home || !away) continue;

      const hPts = Number(m.home_points) || 0;
      const aPts = Number(m.away_points) || 0;

      if (hPts > 0) {
        home.scores.push(hPts);
        home.totalFantaPoints += hPts;
        allLeagueScores.push(hPts);
      }
      if (aPts > 0) {
        away.scores.push(aPts);
        away.totalFantaPoints += aPts;
        allLeagueScores.push(aPts);
      }

      if (m.score && m.score.includes('-')) {
        const [hGoals, aGoals] = m.score.split('-').map(Number);
        if (hGoals > aGoals) home.points += 3;
        else if (aGoals > hGoals) away.points += 3;
        else {
          home.points += 1;
          away.points += 1;
        }
      }
    }
  }

  const leagueMean =
    allLeagueScores.length > 0
      ? allLeagueScores.reduce((a, b) => a + b, 0) / allLeagueScores.length
      : 72.0;

  const leagueStd =
    allLeagueScores.length > 5
      ? Math.sqrt(
          allLeagueScores.reduce((acc, s) => acc + Math.pow(s - leagueMean, 2), 0) /
            allLeagueScores.length
        )
      : 8.2;

  // 3. COSTRUZIONE PROFILO STATISTICO PER SQUADRA (Shrinkage Bayesiano + xFM solo se valido)
  const teamModels = {};
  for (const name of teamNames) {
    const st = currentStats[name];
    const n = st.scores.length;
    const rawMean = n > 0 ? st.totalFantaPoints / n : leagueMean;

    const shrunkHistoricalMean =
      (n * rawMean + PRIOR_WEIGHT_GAMES * leagueMean) / (n + PRIOR_WEIGHT_GAMES);

    let shrunkStd = leagueStd;
    if (n >= 4) {
      const teamVar = st.scores.reduce((acc, s) => acc + Math.pow(s - rawMean, 2), 0) / n;
      const teamStd = Math.sqrt(teamVar);
      shrunkStd = (n * teamStd + PRIOR_WEIGHT_GAMES * leagueStd) / (n + PRIOR_WEIGHT_GAMES);
      shrunkStd = Math.max(6.5, Math.min(10.5, shrunkStd));
    }

    const validXfm = xfmCheck.valid ? teamXfmMap.get(name.toLowerCase().trim()) : null;

    // Se xFM è valido per la prossima giornata: usa xFM sul turno immediato e 85/15 sui futuri.
    // Se xFM è obsoleto/assente: usa 100% media storica regolarizzata su tutti i turni.
    const nextRoundMean = validXfm ?? shrunkHistoricalMean;
    const longTermMean = validXfm
      ? shrunkHistoricalMean * 0.85 + validXfm * 0.15
      : shrunkHistoricalMean;

    teamModels[name] = {
      name,
      rawMean: n > 0 ? rawMean : nextRoundMean,
      nextRoundMean,
      longTermMean,
      std: shrunkStd
    };
  }

  // 4. SIMULAZIONE MONTE CARLO SUL CALENDARIO RESIDUO
  const nextRoundNumber = nextRoundObj?.round ?? null;
  const unplayedFixtures = [];
  for (const r of remainingRounds) {
    for (const m of r.matches) {
      if (!m.played && m.home && m.away) {
        unplayedFixtures.push({
          home: m.home.trim(),
          away: m.away.trim(),
          isImmediateNext: r.round === nextRoundNumber
        });
      }
    }
  }

  const simAggregates = {};
  for (const name of teamNames) {
    simAggregates[name] = {
      scudettoCount: 0,
      top3Count: 0,
      lastPlaceCount: 0,
      totalFinalPoints: 0,
      totalFinalRank: 0
    };
  }

  for (let sim = 0; sim < SIMULATIONS; sim++) {
    const simTable = {};
    for (const name of teamNames) {
      simTable[name] = {
        name,
        points: currentStats[name].points,
        fantaTotal: currentStats[name].totalFantaPoints
      };
    }

    for (const fix of unplayedFixtures) {
      const hModel = teamModels[fix.home];
      const aModel = teamModels[fix.away];
      if (!hModel || !aModel) continue;

      const hMean = fix.isImmediateNext ? hModel.nextRoundMean : hModel.longTermMean;
      const aMean = fix.isImmediateNext ? aModel.nextRoundMean : aModel.longTermMean;

      const hScore = sampleFantaScore(hMean, hModel.std);
      const aScore = sampleFantaScore(aMean, aModel.std);

      const hGoals = fantaPointsToGoals(hScore);
      const aGoals = fantaPointsToGoals(aScore);

      simTable[fix.home].fantaTotal += hScore;
      simTable[fix.away].fantaTotal += aScore;

      if (hGoals > aGoals) {
        simTable[fix.home].points += 3;
      } else if (aGoals > hGoals) {
        simTable[fix.away].points += 3;
      } else {
        simTable[fix.home].points += 1;
        simTable[fix.away].points += 1;
      }
    }

    const ranked = Object.values(simTable).sort((a, b) => {
      if (b.points !== a.points) return b.points - a.points;
      return b.fantaTotal - a.fantaTotal;
    });

    ranked.forEach((entry, idx) => {
      const rank = idx + 1;
      const agg = simAggregates[entry.name];
      agg.totalFinalPoints += entry.points;
      agg.totalFinalRank += rank;

      if (rank === 1) agg.scudettoCount++;
      if (rank <= 3) agg.top3Count++;
      if (rank === numTeams) agg.lastPlaceCount++;
    });
  }

  // 5. COSTRUZIONE OUTPUT DETERMINISTICO
  const hasRemaining = remainingRounds.length > 0;
  const teamsOutput = teamNames.map((name) => {
    const agg = simAggregates[name];
    const st = currentStats[name];
    const model = teamModels[name];

    const pScudetto = agg.scudettoCount / SIMULATIONS;
    const pTop3 = agg.top3Count / SIMULATIONS;
    const pLast = agg.lastPlaceCount / SIMULATIONS;

    return {
      team: name,
      currentPoints: st.points,
      avgFantaPoints: Number(model.rawMean.toFixed(1)),
      projectedPoints: Number((agg.totalFinalPoints / SIMULATIONS).toFixed(1)),
      expectedRank: Number((agg.totalFinalRank / SIMULATIONS).toFixed(1)),
      probs: {
        scudetto: Number((pScudetto * 100).toFixed(1)),
        top3: Number((pTop3 * 100).toFixed(1)),
        last: Number((pLast * 100).toFixed(1))
      },
      odds: {
        scudetto: probToAntepostOdd(pScudetto, hasRemaining),
        top3: probToAntepostOdd(pTop3, hasRemaining),
        last: probToAntepostOdd(pLast, hasRemaining)
      }
    };
  });

  teamsOutput.sort((a, b) => {
    if (b.probs.scudetto !== a.probs.scudetto) return b.probs.scudetto - a.probs.scudetto;
    return b.projectedPoints - a.projectedPoints;
  });

  const scudettoFavorite = teamsOutput[0] || null;
  const top3Safe = [...teamsOutput].sort((a, b) => b.probs.top3 - a.probs.top3)[0] || null;
  const woodenSpoonRisk = [...teamsOutput].sort((a, b) => b.probs.last - a.probs.last)[0] || null;

  const finalPayload = {
    meta: {
      generated_at: new Date().toISOString(),
      simulations: SIMULATIONS,
      played_rounds: playedRounds.length,
      total_rounds: allRounds.length,
      remaining_rounds: remainingRounds.length,
      next_round: nextRoundNumber,
      num_teams: numTeams,
      league_mean: Number(leagueMean.toFixed(1)),
      league_std: Number(leagueStd.toFixed(1)),
      xfm_used: xfmCheck.valid,
      xfm_validation_reason: xfmCheck.reason
    },
    highlights: {
      scudettoFavorite,
      top3Safe,
      woodenSpoonRisk
    },
    teams: teamsOutput
  };

  await fs.mkdir(path.dirname(OUTPUT_PATH), { recursive: true });
  await fs.writeFile(OUTPUT_PATH, JSON.stringify(finalPayload, null, 2), 'utf-8');
  recordDataUpdate('antepost');

  console.log(`\n✅ Quote Antepost salvate con successo in: ${OUTPUT_PATH}`);
  for (const row of teamsOutput) {
    console.log(
      `   • ${row.team.padEnd(20)} | Pt: ${String(row.currentPoints).padStart(2)} -> ${String(row.projectedPoints).padStart(4)} | Scudetto: ${String(row.probs.scudetto).padStart(4)}% (${row.odds.scudetto}) | Top3: ${String(row.probs.top3).padStart(4)}% (${row.odds.top3}) | Ultimo: ${String(row.probs.last).padStart(4)}% (${row.odds.last})`
    );
  }
}

main();
