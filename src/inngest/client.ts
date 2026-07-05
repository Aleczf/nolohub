/**
 * Nolo Hub — src/inngest/client.ts
 * Contratto eventi Notion -> n8n -> Inngest per articoli (tranche data
 * layer v2), ingest prodotto (AG-1) e bozze agentiche (AG-2).
 */

import { Inngest, EventSchemas } from 'inngest';

type Events = {
  'notion/article.created': { data: { notion_page_id: string } };
  'notion/article.approved': { data: { notion_page_id: string } };
  /** AG-1: richiesta di ingest da una fonte. Emessa a mano, da n8n
   *  (es. form Notion "Segnala prodotto") o da un futuro agente scout. */
  'ingest/product.requested': { data: { source_url: string; hint?: string } };
  /** AG-2: richiesta di bozza agentica su un articolo esistente in draft.
   *  Emessa da n8n su status Notion -> «Bozza richiesta». */
  'journal/draft.requested': { data: { notion_page_id: string } };
};

export const inngest = new Inngest({
  id: 'nolo-hub',
  schemas: new EventSchemas().fromRecord<Events>(),
});
