import { createClient } from '@supabase/supabase-js';
import { pathToFileURL } from 'url';
import 'dotenv/config';

const supabaseUrl = process.env.SUPABASE_URL || process.env.PUBLIC_SUPABASE_URL;
const supabaseKey =
  process.env.SUPABASE_SERVICE_ROLE_KEY ||
  process.env.SUPABASE_ANON_KEY ||
  process.env.PUBLIC_SUPABASE_ANON_KEY;

function getSupabaseClient() {
  if (!supabaseUrl || !supabaseKey) {
    throw new Error('Variabili SUPABASE_URL o SUPABASE_ANON_KEY mancanti nel file .env');
  }
  return createClient(supabaseUrl, supabaseKey);
}

/**
 * Normalizza e raccoglie le schedine di tutti gli iscritti da Supabase.
 * @param {{ onlyActive?: boolean, round?: number | null, userQuery?: string | null }} options
 */
export async function fetchBets({ onlyActive = false, round = null, userQuery = null } = {}) {
  const supabase = getSupabaseClient();
  const { data: users, error } = await supabase.from('iscritti').select('*');

  if (error) throw error;

  const results = [];
  const normUserQuery = userQuery ? userQuery.toLowerCase().trim() : null;

  for (const user of users || []) {
    if (!Array.isArray(user.bets) || user.bets.length === 0) continue;

    const displayUser = user.nome || user.squadra || user.email || 'Utente sconosciuto';
    if (
      normUserQuery &&
      !displayUser.toLowerCase().includes(normUserQuery) &&
      !(user.email || '').toLowerCase().includes(normUserQuery)
    ) {
      continue;
    }

    for (const bet of user.bets) {
      const status = (bet.status || 'in_corso').toLowerCase();

      if (onlyActive && status !== 'in_corso') continue;
      if (round !== null && Number(bet.giornata_lega) !== Number(round)) continue;

      results.push({
        userEmail: user.email || 'N/A',
        userLabel: displayUser,
        userCredits: Number(user.credits ?? 0),
        id: String(bet.id || 'N/A'),
        giornata_lega: bet.giornata_lega ?? null,
        status,
        pagata: Boolean(bet.pagata),
        puntata: Number(bet.puntata ?? 0),
        moltiplicatore_totale: Number(bet.moltiplicatore_totale ?? 1),
        potenziale_vincita: Number(bet.potenziale_vincita ?? 0),
        created_at: bet.created_at || bet.data || null,
        selections: Array.isArray(bet.selections) ? bet.selections : []
      });
    }
  }

  // Ordina: prima le giornate più recenti, poi le schedine "in_corso" in alto
  const statusOrder = { in_corso: 0, vinta: 1, persa: 2 };
  results.sort((a, b) => {
    const roundDiff = (Number(b.giornata_lega) || 0) - (Number(a.giornata_lega) || 0);
    if (roundDiff !== 0) return roundDiff;
    return (statusOrder[a.status] ?? 9) - (statusOrder[b.status] ?? 9);
  });

  return results;
}

export async function getActiveBets(filters = {}) {
  return fetchBets({ ...filters, onlyActive: true });
}

export async function getAllBets(filters = {}) {
  return fetchBets({ ...filters, onlyActive: false });
}

// ============================================================================
// STAMPA FORMATTATA IN CONSOLE
// ============================================================================
function formatStatusBadge(bet) {
  if (bet.status === 'vinta') {
    return bet.pagata ? '✅ VINTA (Pagata)' : '✅ VINTA (⚠️ Da pagare)';
  }
  if (bet.status === 'persa') return '❌ PERSA';
  return '⏳ IN CORSO';
}

function printBetsReport(bets, { onlyActive, round, userQuery }) {
  const title = onlyActive ? 'SCHEDINE ANCORA IN CORSO' : 'TUTTE LE SCHEDINE';
  const filterNotes = [];
  if (round !== null) filterNotes.push(`Giornata ${round}`);
  if (userQuery) filterNotes.push(`Utente: "${userQuery}"`);
  const filterSuffix = filterNotes.length > 0 ? ` [${filterNotes.join(' | ')}]` : '';

  console.log('\n============================================================================');
  console.log(`🎟️  ${title}${filterSuffix}`);
  console.log('============================================================================');

  if (bets.length === 0) {
    console.log('ℹ️  Nessuna schedina trovata con i criteri selezionati.');
    console.log('============================================================================\n');
    return;
  }

  let totalStaked = 0;
  let totalPotentialActive = 0;
  let totalWonPayout = 0;
  const counts = { in_corso: 0, vinta: 0, persa: 0 };

  for (const bet of bets) {
    counts[bet.status] = (counts[bet.status] || 0) + 1;
    totalStaked += bet.puntata;
    if (bet.status === 'in_corso') totalPotentialActive += bet.potenziale_vincita;
    if (bet.status === 'vinta') totalWonPayout += bet.potenziale_vincita;

    const roundTag = bet.giornata_lega ? `Giornata ${bet.giornata_lega}` : 'Giornata N/D';
    const userTag =
      bet.userLabel !== bet.userEmail ? `${bet.userLabel} (${bet.userEmail})` : bet.userEmail;

    console.log(
      `\n#${bet.id.slice(0, 8)} | ${formatStatusBadge(bet)} | ${roundTag} | 👤 ${userTag}`
    );
    console.log(
      `   💰 Puntata: ${bet.puntata.toFixed(2)} cr | Quota: ${bet.moltiplicatore_totale} | Vincita pot.: ${bet.potenziale_vincita.toFixed(2)} cr`
    );

    for (const sel of bet.selections) {
      const selStatus = (sel.status || 'in_corso').toLowerCase();
      const icon = selStatus === 'vinta' ? '✅' : selStatus === 'persa' ? '❌' : '⏳';
      const score = sel.risultato_reale ? ` [Ris: ${sel.risultato_reale}]` : '';
      const odd = sel.quota || sel.odd ? ` @${sel.quota || sel.odd}` : '';
      console.log(`      ${icon} ${sel.match} ➔ ${sel.pick}${odd}${score}`);
    }
  }

  console.log('\n----------------------------------------------------------------------------');
  console.log(
    `📊 Riepilogo: ${bets.length} schedine totali | ⏳ In corso: ${counts.in_corso} | ✅ Vinte: ${counts.vinta} | ❌ Perse: ${counts.persa}`
  );
  console.log(
    `💵 Totale puntato: ${totalStaked.toFixed(2)} cr | Esposizione aperta: ${totalPotentialActive.toFixed(2)} cr | Vinte: ${totalWonPayout.toFixed(2)} cr`
  );
  console.log('============================================================================\n');
}

// ============================================================================
// ENTRYPOINT CLI
// ============================================================================
async function main() {
  const args = process.argv.slice(2);
  const onlyActive = args.includes('--active') || args.includes('active') || args.includes('in_corso');

  const roundArg = args.find((a) => a.startsWith('--round='));
  const round = roundArg ? Number(roundArg.split('=')[1]) : null;

  const userArg = args.find((a) => a.startsWith('--user='));
  const userQuery = userArg ? userArg.split('=')[1] : null;

  try {
    const bets = onlyActive
      ? await getActiveBets({ round, userQuery })
      : await getAllBets({ round, userQuery });

    printBetsReport(bets, { onlyActive, round, userQuery });
    process.exit(0);
  } catch (err) {
    console.error('❌ Errore durante il recupero delle schedine:', err.message);
    process.exit(1);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
