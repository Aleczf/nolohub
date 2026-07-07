/**
 * Nolo Hub — src/pages/api/inngest.ts
 * Endpoint di servizio Inngest (firma verificata via INNGEST_SIGNING_KEY,
 * già configurata su Vercel dall'integrazione nativa Inngest<->Vercel).
 * Da registrare una volta nella dashboard Inngest puntando a
 * https://nolohub.it/api/inngest
 */

export const prerender = false;

import { serve } from 'inngest/astro';
import { inngest } from '../../inngest/client';
import { functions as notionFunctions } from '../../inngest/functions';
import { ingestProduct } from '../../inngest/ingest-product';
import { draftArticle } from '../../inngest/draft-article';
import { scheduleWatchPrices, observeWatchPrice } from '../../inngest/watch-prices';
import { factCheck } from '../../inngest/fact-check';

const functions = [
  ...notionFunctions,
  ingestProduct,
  draftArticle,
  scheduleWatchPrices,
  observeWatchPrice,
  factCheck,
];

export const { GET, POST, PUT } = serve({ client: inngest, functions });
