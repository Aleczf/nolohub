/**
 * Nolo Hub — src/inngest/ingest-product.ts
 *
 * AG-1 end-to-end: evento -> fetch fonte -> estrazione -> stop-on-doubt
 * -> ingest come bozza (under_review) con provenance proposta.
 *
 * Confini rispettati:
 *  - questo file importa SOLO agentRepo dal layer dati: le funzioni umane
 *    non sono raggiungibili;
 *  - la bozza entra dal gate largo; la pubblicazione resta un atto umano
 *    in console (verifica ABV -> publish);
 *  - un run fermato da stop-on-doubt fallisce in modo PARLANTE: la
 *    dashboard Inngest è la coda di triage, non un log da archeologia.
 */

import { inngest } from './client';
import { agentRepo } from '../data/repository';
import { extractProduct, validateExtraction } from '../agents/ag1-ingest/extract';

const ACTOR = 'agent:AG-1' as const;

function slugify(s: string): string {
  return s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 120);
}

/** Fetch minimale text-first. Il layer di scraping serio è un'altra tranche. */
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

export const ingestProduct = inngest.createFunction(
  { id: 'ag1-ingest-product', retries: 2, concurrency: { limit: 2 } },
  { event: 'ingest/product.requested' },
  async ({ event, step, runId }) => {
    const { source_url } = event.data;

    const text = await step.run('fetch-source', () => fetchSourceText(source_url));
    if (text.length < 300) {
      throw new Error(`Fonte troppo povera (${text.length} caratteri): probabile pagina JS-only o vuota.`);
    }

    const extraction = await step.run('extract', () =>
      extractProduct(text, source_url, runId),
    );

    // Stop-on-doubt: fermarsi è il comportamento corretto, e deve dirlo chiaro.
    const verdict = validateExtraction(extraction);
    if (!verdict.ok) {
      throw new Error(`STOP-ON-DOUBT [${source_url}]: ${verdict.reason}`);
    }

    const producer = await step.run('ingest-producer', () =>
      agentRepo.ingestProducer(
        {
          slug: slugify(extraction.producer.name),
          name: extraction.producer.name,
          country: extraction.producer.country,
          region: extraction.producer.region,
          website: extraction.producer.website,
        },
        ACTOR,
        runId,
      ),
    );

    const product = await step.run('ingest-product', () =>
      agentRepo.ingestProduct(
        {
          slug: slugify(`${extraction.producer.name} ${extraction.product.name}`),
          producer_slug: slugify(extraction.producer.name),
          name: extraction.product.name,
          vintage_batch: extraction.product.vintage_batch,
          category: extraction.product.category,
          origin_type: extraction.product.origin_type,
          format: extraction.product.format,
          volume_ml: extraction.product.volume_ml,
          abv_percent: extraction.product.abv_percent,
          sugar_g_l: extraction.product.sugar_g_l,
          // Provenance PROPOSTA: l'URL fonte + evidenza. La VERIFICA
          // (abv_verified_at) resta atto umano al Gate 1 in console.
          abv_source: `${source_url} — «${extraction.evidence.abv}»`,
          price_indicative_eur: extraction.product.price_indicative_eur,
        },
        ACTOR,
        runId,
      ),
    );

    if (extraction.product.price_indicative_eur && product.created) {
      await step.run('record-price', () =>
        agentRepo.recordPriceObservation(
          {
            product_id: product.id,
            price_eur: extraction.product.price_indicative_eur,
            source_url,
          },
          ACTOR,
          runId,
        ),
      );
    }

    return {
      product_id: product.id,
      created: product.created,
      producer_created: producer.created,
      confidence: extraction.confidence,
      uncertainties: extraction.uncertainties,
    };
  },
);
