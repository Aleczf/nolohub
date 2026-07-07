/**
 * AG-1b · watch-prices.ts — Osservazioni prezzi ricorrenti.
 *
 * Due funzioni, per lo stesso motivo per cui AG-1 separa evento e worker:
 * un retailer rotto non deve uccidere il batch.
 *
 *   scheduleWatchPrices  cron lunedì 06:00 → un evento per ogni listing attivo
 *   observeWatchPrice    worker per singolo listing (concurrency 2)
 *
 * Il triage di AG-1b è la dashboard Inngest, non Notion: le osservazioni non
 * passano da una superficie HITL — sono dati, non testo. Un run fermato dalla
 * guardia (`STOP-ON-DOUBT [...]`) è leggibile lì.
 *
 * Adattato da nolohub-tranche3/src/inngest/watch-prices.ts (cowork). La
 * tranche proponeva una tabella di config dedicata (price_watchlist) più una
 * serie separata (listing_observations): lo schema v2 reale copre già lo
 * stesso bisogno con `listings` (config: prodotto+retailer+url+active, già
 * con UNIQUE e upsert via agentRepo.upsertListing) e `price_observations`
 * (serie append-only, già con `availability` nullable sul prezzo per
 * out_of_stock/delisted). Nessuna migrazione nuova: si riusano le tabelle e
 * agentRepo.recordPriceObservation, già esistenti. La watchlist è quindi
 * `listings.active = 1` — l'evento porta product_id/retailer_slug/url invece
 * di un watch_id numerico, perché gli id del layer v2 sono TEXT prefissati.
 */

import { NonRetriableError } from 'inngest';
import { inngest } from './client';
import { agentRepo, readRepo } from '../data/repository';
import { extractPrice, validatePriceExtraction } from '../agents/ag1b-prices/extract';

const ACTOR = 'agent:AG-1b' as const;

/** Fetch minimale text-first — stesso approccio di ingest-product.ts. Il
 *  layer di scraping serio (rendering, rate limiting, robots) è un'altra
 *  tranche: molti retailer renderizzano i prezzi lato client, e su quelli
 *  questo fetch fallisce presto, in modo parlante. */
async function fetchSourceText(url: string): Promise<string> {
  const res = await fetch(url, { headers: { accept: 'text/html' } });
  if (!res.ok) throw new Error(`Fonte non raggiungibile: HTTP ${res.status}`);
  const html = await res.text();
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

// Cron settimanale: fan-out. Ogni listing attivo diventa un evento indipendente.
export const scheduleWatchPrices = inngest.createFunction(
  { id: 'ag1b-schedule-watch-prices' },
  { cron: 'TZ=Europe/Rome 0 6 * * 1' },
  async ({ step }) => {
    const watches = await step.run('list-active-listings', () =>
      readRepo.listActiveListingsForWatch(),
    );
    if (watches.length === 0) return { dispatched: 0 };

    await step.sendEvent(
      'dispatch-watches',
      watches.map((w) => ({
        name: 'price/watch.requested' as const,
        data: {
          product_id: w.product_id,
          retailer_slug: w.retailer_slug,
          url: w.url,
        },
      })),
    );
    return { dispatched: watches.length };
  },
);

// Worker per singolo listing. Concurrency limitata: gentile coi retailer,
// e un fallimento è isolato al suo listing.
export const observeWatchPrice = inngest.createFunction(
  {
    id: 'ag1b-observe-watch-price',
    retries: 2,
    concurrency: { limit: 2 },
  },
  { event: 'price/watch.requested' },
  async ({ event, step, runId }) => {
    const { product_id: productId, retailer_slug: retailerSlug, url } = event.data ?? {};
    if (!productId || !retailerSlug || !url) {
      throw new NonRetriableError(
        'price/watch.requested incompleto: servono product_id, retailer_slug, url.',
      );
    }

    // 1 · Il listing deve esistere ancora ed essere attivo al momento del run
    //     (potrebbe essere stato disattivato tra lo schedule e l'esecuzione).
    const context = await step.run('load-watch-context', async () => {
      const active = await readRepo.listActiveListingsForWatch();
      const w = active.find((x) => x.product_id === productId && x.retailer_slug === retailerSlug);
      if (!w)
        throw new NonRetriableError(
          `Listing ${productId}/${retailerSlug} non più attivo: nessuna osservazione da registrare.`,
        );
      return w;
    });

    // 2 · Fetch text-first. Un 404/redirect è un segnale, non solo un errore:
    //     lo passiamo al modello come possibile 'delisted'.
    const pageText = await step.run('fetch-page', () => fetchSourceText(url));

    // 3 · Estrazione bulk (cross-provider failover, da harness).
    const extraction = await step.run('extract-price', () =>
      extractPrice(
        pageText,
        { retailer: context.retailer_name, url, productName: context.product_name, producer: context.producer_name },
        runId,
      ),
    );

    // 4 · La guardia È il gate: qui non passa un umano. Stop-on-doubt ferma il
    //     run e lo mette in coda di triage; non inquina la serie.
    const guard = validatePriceExtraction(extraction, {
      product_name: context.product_name,
      producer: context.producer_name,
    });
    if (!guard.ok)
      throw new NonRetriableError(`STOP-ON-DOUBT [price:${productId}/${retailerSlug}]: ${guard.reason}`);

    // 5 · Append transazionale: sempre l'osservazione (listing o prezzo),
    //     audit in coda — un'unica scrittura, già transazionale in agentRepo.
    await step.run('record-observation', () =>
      agentRepo.recordPriceObservation(
        {
          product_id: productId,
          retailer_slug: retailerSlug,
          price_eur: guard.price_eur ?? undefined,
          availability: guard.availability,
          source_url: url,
        },
        ACTOR,
        runId,
      ),
    );

    return {
      product: context.product_slug,
      retailer: retailerSlug,
      availability: guard.availability,
      price_eur: guard.price_eur,
    };
  },
);
