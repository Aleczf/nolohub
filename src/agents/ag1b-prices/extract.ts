/**
 * AG-1b · extract.ts — Estrazione prezzo/disponibilità schema-constrained,
 * con guardie deterministiche all'ingresso.
 *
 * Non c'è Gate 1 umano sulle osservazioni prezzo: qui non passa un editore.
 * Quindi la guardia deterministica È il gate — l'unica cosa fra il web e una
 * serie storica che è l'asset. Le regole applicano al prezzo la stessa
 * disciplina che AG-1 applica all'ABV: evidenza testuale obbligatoria che
 * contiene le cifre, e stop-on-doubt su tutto ciò che non è certo.
 *
 * L'osservazione del prodotto SBAGLIATO è il modo più silenzioso di avvelenare
 * l'asset: un prezzo giusto attribuito alla scheda giusta ma preso dalla pagina
 * di un altro prodotto non è un errore visibile — è rumore che si sedimenta.
 * Per questo il match del prodotto è verificato, non assunto.
 *
 * Adattato da nolohub-tranche3/src/agents/ag1b-prices/extract.ts (cowork):
 * schema, guardia e match-per-token sono portati verbatim (modulo puro, zero
 * dipendenze dal repo). extractPrice() è nuovo: compone runWithFailover +
 * observed + Agent con la stessa forma di ag1-ingest/extract.ts, perché
 * models.ts espone runWithFailover(tier, fn) e non un bulkGenerate già pronto.
 */

import { z } from 'zod';
import { Agent } from '@mastra/core/agent';
import { runWithFailover } from '../harness/models';
import { observed } from '../harness/observability';

// ---------------------------------------------------------------------------
// Schema di output del modello
// ---------------------------------------------------------------------------

export const PriceExtractionSchema = z
  .object({
    availability: z.enum(['in_stock', 'out_of_stock', 'delisted', 'unknown']),
    /** null quando non c'è un prezzo leggibile (out of stock, delisted, o
     *  prezzo assente): l'osservazione di listing si registra comunque. */
    price_eur: z.number().nullable(),
    currency: z.string().nullable(),
    /** Frammento testuale letterale dalla pagina che mostra prezzo e/o stato.
     *  Deve contenere le cifre del prezzo quando price_eur non è null. */
    evidence: z.string().min(3).max(400),
    /** Nome/titolo del prodotto come appare sulla pagina: serve al match. */
    product_on_page: z.string().min(2).max(300),
    confidence: z.number().min(0).max(1),
  })
  .strict();

export type PriceExtraction = z.infer<typeof PriceExtractionSchema>;

// ---------------------------------------------------------------------------
// Soglie e bounds
// ---------------------------------------------------------------------------

const CONFIDENCE_FLOOR = 0.75;
const PRICE_MIN = 1;
const PRICE_MAX = 500; // una bottiglia NoLo sopra i 500€ è quasi certamente un errore di parsing
const STOPWORDS = new Set([
  'di', 'da', 'il', 'lo', 'la', 'le', 'gli', 'un', 'una', 'e', 'con', 'senza',
  'the', 'of', 'and', 'cl', 'ml', 'vol', 'alcohol', 'free', 'analcolico',
  'dealcolato', 'dealcolizzato', 'spumante', 'vino', 'bottiglia', 'bio',
]);

export interface StopOnDoubt {
  ok: false;
  reason: string;
}
export interface Accepted {
  ok: true;
  availability: 'in_stock' | 'out_of_stock' | 'delisted';
  price_eur: number | null;
  evidence: string;
}
export type GuardResult = StopOnDoubt | Accepted;

// ---------------------------------------------------------------------------
// Match del prodotto per token
// ---------------------------------------------------------------------------

function tokenize(s: string): Set<string> {
  return new Set(
    s
      .toLowerCase()
      .normalize('NFD')
      .replace(/\p{Diacritic}/gu, '')
      .replace(/[^a-z0-9\s]/gu, ' ')
      .split(/\s+/u)
      .filter((t) => t.length >= 3 && !STOPWORDS.has(t)),
  );
}

/**
 * Il prodotto sulla pagina deve condividere abbastanza token distintivi con la
 * scheda. Richiede almeno due token in comune, o uno se la scheda ne ha uno
 * solo di distintivo. Soglia volutamente prudente: un match mancato ferma un
 * run (coda di triage), un match falso inquina la serie per sempre.
 */
export function productMatches(
  productName: string,
  producer: string,
  onPage: string,
): { matched: boolean; shared: string[] } {
  const ref = tokenize(`${productName} ${producer}`);
  const page = tokenize(onPage);
  const shared = [...ref].filter((t) => page.has(t));
  const need = ref.size <= 2 ? 1 : 2;
  return { matched: shared.length >= need, shared };
}

// ---------------------------------------------------------------------------
// La guardia
// ---------------------------------------------------------------------------

/** Cifre presenti nel prezzo, per il controllo evidence-contiene-cifre. */
function priceDigits(price: number): string[] {
  const intPart = String(Math.floor(price));
  const twoDec = price.toFixed(2);
  const commaDec = twoDec.replace('.', ',');
  return [intPart, twoDec, commaDec];
}

export function validatePriceExtraction(
  ext: PriceExtraction,
  ctx: { product_name: string; producer: string },
): GuardResult {
  const stop = (reason: string): StopOnDoubt => ({ ok: false, reason });

  if (ext.confidence < CONFIDENCE_FLOOR)
    return stop(`confidence ${ext.confidence} sotto soglia ${CONFIDENCE_FLOOR}`);

  if (ext.availability === 'unknown')
    return stop("disponibilità 'unknown': stato della pagina non determinabile");

  // Match del prodotto: prima di tutto. Un prezzo giusto sul prodotto sbagliato
  // è peggio di nessun prezzo.
  const m = productMatches(ctx.product_name, ctx.producer, ext.product_on_page);
  if (!m.matched)
    return stop(
      `prodotto non corrisponde: pagina «${ext.product_on_page.slice(0, 60)}» vs scheda «${ctx.product_name}» (token comuni: ${m.shared.join(', ') || 'nessuno'})`,
    );

  // Se non c'è prezzo, l'osservazione di listing è comunque valida:
  // out_of_stock e delisted senza prezzo sono dati legittimi.
  if (ext.price_eur === null) {
    if (ext.availability === 'in_stock')
      return stop('in_stock senza prezzo leggibile: incoerente, meglio ritriare');
    return { ok: true, availability: ext.availability, price_eur: null, evidence: ext.evidence };
  }

  // Da qui: c'è un prezzo. Valuta, bounds, decimali, evidenza.
  if (ext.currency !== null && !/^eur$|^€$/iu.test(ext.currency.trim()))
    return stop(`valuta non EUR: «${ext.currency}»`);

  if (!Number.isFinite(ext.price_eur) || ext.price_eur < PRICE_MIN || ext.price_eur > PRICE_MAX)
    return stop(`prezzo fuori range [${PRICE_MIN}, ${PRICE_MAX}]: ${ext.price_eur}`);

  if (Math.round(ext.price_eur * 100) !== ext.price_eur * 100)
    return stop(`prezzo con più di due decimali: ${ext.price_eur}`);

  // Evidenza deve contenere le cifre del prezzo: se il modello estrae 24,90 ma
  // l'evidenza non lo mostra, il numero non ha una fonte testuale.
  const digits = priceDigits(ext.price_eur);
  if (!digits.some((d) => ext.evidence.includes(d)))
    return stop(
      `evidenza non contiene le cifre del prezzo ${ext.price_eur} (attesi uno di: ${digits.join(' / ')})`,
    );

  return {
    ok: true,
    availability: ext.availability,
    price_eur: ext.price_eur,
    evidence: ext.evidence.trim(),
  };
}

export const PRICE_EXTRACTION_SYSTEM = `Estrai il prezzo e la disponibilità di UN prodotto dalla pagina di un retailer. Rispondi SOLO con l'oggetto JSON dello schema richiesto, senza altro testo.

Regole:
- price_eur: il prezzo in euro come numero (es. 24.90). null se non c'è un prezzo chiaramente leggibile, o se il prodotto è esaurito/rimosso.
- currency: la valuta mostrata ("EUR", "€"). null se assente.
- availability: 'in_stock' se acquistabile ora; 'out_of_stock' se esaurito ma ancora in pagina; 'delisted' se la pagina non è più quella del prodotto (404, redirect, prodotto rimosso); 'unknown' se non riesci a determinarlo — non indovinare.
- evidence: cita LETTERALMENTE il frammento della pagina che mostra prezzo e/o stato. Deve contenere le cifre del prezzo se price_eur non è null.
- product_on_page: il nome del prodotto come appare sulla pagina.
- confidence: quanto sei certo dell'estrazione (0–1).

Nel dubbio su qualunque campo, usa 'unknown' o null: un'osservazione mancata si recupera al run successivo, un'osservazione sbagliata inquina una serie storica.`;

// ---------------------------------------------------------------------------
// Chiamata modello — stessa forma di ag1-ingest/extract.ts (tier bulk,
// failover cross-provider: non è voce, il cross-provider è ammesso).
// ---------------------------------------------------------------------------

export async function extractPrice(
  pageText: string,
  ctx: { retailer: string; url: string; productName: string; producer: string },
  runId?: string,
): Promise<PriceExtraction> {
  return observed(
    { runId, agent: 'AG-1b', tier: 'bulk', action: 'price.extract' },
    { url: ctx.url, chars: pageText.length },
    async () => {
      let modelLabel = '';
      const result = await runWithFailover('bulk', async (model, label) => {
        modelLabel = label;
        const agent = new Agent({
          name: 'ag1b-price-extractor',
          instructions: PRICE_EXTRACTION_SYSTEM,
          model,
        });
        const res = await agent.generate(
          [
            {
              role: 'user',
              content: `RETAILER: ${ctx.retailer}\nURL: ${ctx.url}\nPRODOTTO ATTESO: ${ctx.productName} (${ctx.producer})\n\nCONTENUTO PAGINA:\n${pageText.slice(0, 24_000)}`,
            },
          ],
          { output: PriceExtractionSchema },
        );
        return PriceExtractionSchema.parse(res.object);
      });
      return { result, modelLabel };
    },
  );
}
