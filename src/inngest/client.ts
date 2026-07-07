/**
 * Nolo Hub — src/inngest/client.ts
 * Contratto eventi Notion -> n8n -> Inngest per articoli (tranche data
 * layer v2), ingest prodotto (AG-1), bozze agentiche (AG-2), osservazioni
 * prezzo (AG-1b) e fact-check (FC).
 *
 * Chi emette cosa:
 *   - notion/article.created, notion/article.approved: n8n, su cambi di
 *     status della pagina Notion articolo.
 *   - ingest/product.requested: a mano (form Notion "Segnala prodotto") o
 *     da un futuro agente scout.
 *   - journal/draft.requested: n8n, su status -> «Bozza richiesta».
 *   - journal/factcheck.requested: n8n, su status -> «Fact-check richiesto»
 *     (tranche 3/4). «Bozza pronta» e «Fact-check pronto» sono SEGNALI DI
 *     RITORNO scritti dalle funzioni stesse (setStatusBozzaPronta,
 *     setStatusFactCheckPronto) — non generano branch nello switch n8n.
 *   - price/watch.requested: interno, generato dal cron scheduleWatchPrices
 *     (AG-1b, tranche 3) in fan-out su listings.active — non passa da n8n.
 *     Payload con product_id/retailer_slug/url (non un watch_id numerico:
 *     lo schema v2 non ha una tabella watchlist dedicata, la watchlist È
 *     `listings.active = 1`).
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
  /** FC: richiesta di fact-check sul testo corrente di un articolo.
   *  Emessa da n8n su status Notion -> «Fact-check richiesto». */
  'journal/factcheck.requested': { data: { notion_page_id: string; run_number?: number } };
  /** AG-1b: osservazione prezzo su un singolo listing attivo. Interno:
   *  fan-out settimanale da scheduleWatchPrices, mai da n8n. */
  'price/watch.requested': { data: { product_id: string; retailer_slug: string; url: string } };
};

export const inngest = new Inngest({
  id: 'nolo-hub',
  schemas: new EventSchemas().fromRecord<Events>(),
});
