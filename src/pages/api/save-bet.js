import { createClient } from '@supabase/supabase-js';
import { sendEmail } from '../../../scripts/utils/mailer.js';
import oddsPromos from '../../data/odds_promo.json';
import fs from 'node:fs';
import path from 'node:path';

const supabaseUrl = import.meta.env.SUPABASE_URL || process.env.SUPABASE_URL;
const supabaseKey = import.meta.env.SUPABASE_ANON_KEY || process.env.SUPABASE_ANON_KEY;
const supabase = createClient(supabaseUrl, supabaseKey);

export const prerender = false;

export async function POST({ request }) {
  
  const now = new Date();

  let bettingWindow = null;
  try {
    const bwPath = path.resolve(process.cwd(), 'src/data/betting_window.json');
    if (fs.existsSync(bwPath)) {
      bettingWindow = JSON.parse(fs.readFileSync(bwPath, 'utf-8'));
    }
  } catch (e) {
    console.warn('File betting_window.json non trovato nel backend.');
  }

  // 1. Verifica tramite finestra automatica di The Odds API
  if (bettingWindow?.lock_start && bettingWindow?.lock_end) {
    const start = new Date(bettingWindow.lock_start);
    const end = new Date(bettingWindow.lock_end);

    if (now >= start && now <= end) {
      return new Response(
        JSON.stringify({
          error: `Mercato chiuso dalle ${start.toLocaleString('it-IT')} alle ${end.toLocaleString('it-IT')}. Impossibile registrare la schedina.`
        }),
        { status: 403 }
      );
    }
  }

  try {
    const { email, bet, giornata_lega } = await request.json();

    if (!email || !email.includes('@') || !bet || !bet.selections || bet.selections.length === 0) {
      return new Response(JSON.stringify({ error: 'Dati incompleti o schedina vuota.' }), { status: 400 });
    }

    const cleanEmail = email.trim().toLowerCase();
    const stake = Number(bet.puntata) || 10;

    if (isNaN(stake) || stake <= 0) {
      return new Response(JSON.stringify({ error: 'Puntata non valida.' }), { status: 400 });
    }

    // Recupera l'utente
    const { data: userRecord, error: fetchError } = await supabase
      .from('iscritti')
      .select('credits, bets')
      .eq('email', cleanEmail)
      .maybeSingle();

    if (fetchError) throw fetchError;

    // Se l'utente non esiste, parte con 100 crediti
    let currentCredits = userRecord?.credits !== undefined && userRecord?.credits !== null
      ? Number(userRecord.credits)
      : 100;

    // Controllo disponibilità crediti
    if (currentCredits < stake) {
      return new Response(JSON.stringify({
        error: `Crediti insufficienti! Hai a disposizione solo ${currentCredits} crediti.`
      }), { status: 400 });
    }

    // Verifica promozione attiva lato server per la giornata corrente
    const activePromo =
      giornata_lega !== null && giornata_lega !== undefined
        ? (oddsPromos || []).find(
            (p) =>
              p.active === true &&
              Number(p.round) === Number(giornata_lega) &&
              Number(p.multiplier) > 1
          ) || null
        : null;

    const promoMultiplier = activePromo ? Number(activePromo.multiplier) : 1;
    const totalOdd = Number(bet.moltiplicatore_totale) || 1;
    const baseWin = Number((stake * totalOdd).toFixed(2));
    const potentialWin = Number((baseWin * promoMultiplier).toFixed(2));

    // Decurta la puntata
    const newCredits = Number((currentCredits - stake).toFixed(2));
    const currentBets = Array.isArray(userRecord?.bets) ? userRecord.bets : [];

    const newBetEntry = {
      id: crypto.randomUUID(),
      data_giocata: new Date().toISOString(),
      giornata_lega: giornata_lega || null,
      puntata: stake,
      moltiplicatore_totale: totalOdd,
      vincita_base: baseWin,
      potenziale_vincita: potentialWin,
      promo_moltiplicatore: promoMultiplier,
      promo_titolo: activePromo ? (activePromo.title || null) : null,
      status: 'in_corso',
      pagata: false,
      selections: bet.selections
    };

    const updatedBets = [...currentBets, newBetEntry];

    // Salva nel database
    const { error: upsertError } = await supabase
      .from('iscritti')
      .upsert({
        email: cleanEmail,
        credits: newCredits,
        bets: updatedBets
      }, { onConflict: 'email' });

    if (upsertError) throw upsertError;

    // INVIO EMAIL
    const isFirstTime = !userRecord || (currentBets.length === 0);

    const itemsHtml = bet.selections.map(s => `
      <tr style="border-bottom: 1px solid #eee;">
        <td style="padding: 8px 0; font-weight: bold; color: #111;">${s.match}</td>
        <td style="padding: 8px 0; text-align: center; color: #c0392b; font-weight: bold;">${s.pick}</td>
        <td style="padding: 8px 0; text-align: right; color: #555;">${Number(s.odd).toFixed(2)}</td>
      </tr>
    `).join('');

    const welcomeBonusNotice = isFirstTime ? `
      <div style="background-color: #fcf8e3; border: 1px solid #fbeed5; color: #8a6d3b; padding: 12px; border-radius: 6px; margin-bottom: 20px;">
        🎉 <strong>Benvenuto nella Fantagazzetta!</strong> Ti abbiamo accreditato i tuoi <strong>100 crediti omaggio</strong> di benvenuto.
      </div>
    ` : '';

    const promoReceiptNotice = activePromo ? `
      <div style="background-color: #1e272e; border-left: 4px solid #f39c12; color: #fff; padding: 10px 12px; border-radius: 6px; margin-bottom: 14px; font-size: 0.85rem;">
        <span style="background: #f39c12; color: #111; font-weight: bold; padding: 2px 6px; border-radius: 4px; margin-right: 6px;">${activePromo.badge || `🔥 ${promoMultiplier}X`}</span>
        <strong>${activePromo.title || `Promozione ${promoMultiplier}X attiva!`}</strong>
      </div>
    ` : '';

    const payoutRowHtml = activePromo
      ? `
        <div style="color: #27ae60; font-size: 1.05rem; margin-top: 6px;">
          Potenziale vincita:
          <span style="text-decoration: line-through; color: #888; font-size: 0.9rem; margin-right: 6px;">${baseWin.toFixed(2)} cr</span>
          <span style="background: #f39c12; color: #111; font-size: 0.72rem; font-weight: bold; padding: 2px 5px; border-radius: 4px; margin-right: 4px;">${promoMultiplier}X</span>
          <strong>${potentialWin.toFixed(2)} crediti</strong>
        </div>
      `
      : `
        <div style="color: #27ae60; font-size: 1.05rem; margin-top: 4px;">
          Potenziale vincita: <strong>${potentialWin.toFixed(2)} crediti</strong>
        </div>
      `;

    const emailHtml = `
      <div style="font-family: Arial, sans-serif; max-width: 560px; margin: 0 auto; color: #222; border: 1px solid #e0e0e0; border-radius: 8px; padding: 24px;">
        <h2 style="color: #111; margin-top: 0; text-transform: uppercase; border-bottom: 2px solid #111; padding-bottom: 10px;">
          La Fantagazzetta di Macrì
        </h2>
        ${welcomeBonusNotice}
        <p>La tua giocata è stata registrata con successo nel sistema.</p>
        
        <div style="background: #f8f9fa; border: 1px dashed #ccc; border-radius: 6px; padding: 16px; margin: 20px 0;">
          <h3 style="margin-top: 0; font-size: 1rem; color: #444;">RICEVUTA GIOCATA</h3>
          ${promoReceiptNotice}
          <table style="width: 100%; border-collapse: collapse; font-size: 0.9rem;">
            <thead>
              <tr style="border-bottom: 2px solid #ddd; text-align: left; color: #777;">
                <th style="padding-bottom: 6px;">Incontro</th>
                <th style="padding-bottom: 6px; text-align: center;">Esito</th>
                <th style="padding-bottom: 6px; text-align: right;">Quota</th>
              </tr>
            </thead>
            <tbody>
              ${itemsHtml}
            </tbody>
          </table>
          
          <div style="margin-top: 15px; padding-top: 10px; border-top: 1px solid #ddd; font-size: 0.92rem;">
            <div>Puntata: <strong>${stake} crediti</strong></div>
            <div>Quota Totale: <strong>${totalOdd.toFixed(2)}</strong></div>
            ${payoutRowHtml}
          </div>
        </div>

        <p style="font-size: 0.85rem; color: #777;">
          I tuoi crediti residui aggiornati sono: <strong>${newCredits}</strong>.<br/>
          Puoi controllare lo stato delle partite e le vincite in qualsiasi momento nella sezione pronostici.
        </p>
      </div>
    `;

    await sendEmail({
      to: cleanEmail,
      subject: `🎟️ Ricevuta schedina #${newBetEntry.id.slice(0, 8)} - La Fantagazzetta di Macrì`,
      html: emailHtml
    });

    return new Response(JSON.stringify({
      message: 'Schedina giocata con successo!',
      newCredits,
      potenziale_vincita: potentialWin,
      promo_moltiplicatore: promoMultiplier
    }), { status: 200 });

  } catch (err) {
    return new Response(JSON.stringify({ error: err.message }), { status: 500 });
  }
}