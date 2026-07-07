/**
 * Nolo Hub — repository.ts
 *
 * Tre superfici, tre poteri:
 *
 *   agentRepo   scrive bozze, osservazioni, listing. Non contiene — non
 *               importa nemmeno — funzioni che tocchino tastings. Ogni
 *               payload passa da assertNoScoreKeys prima del parse Zod.
 *
 *   editorRepo  atti umani: degustazioni, pubblicazione, correzioni,
 *               licenze. Richiede attore 'human:*'.
 *
 *   readRepo    letture per Astro (build-time) e per i report B2B.
 *
 * Ogni scrittura è un batch transazionale che include la riga di audit_log:
 * o entrano entrambe, o nessuna (Art. 50 by construction).
 */

import { db, newId } from './client';
import { assertNoScoreKeys, assertAgentActor, assertHumanActor } from './guards';
import {
  ProducerIngest,
  ProductIngest,
  ProductDraftPatch,
  TastingInput,
  PublicationGate,
  PriceObservationInput,
  RetailerIngest,
  ListingInput,
  ProductI18nInput,
  CorrectionInput,
  ScoreLicenseInput,
  type Actor,
} from './schemas';
import type { InStatement } from '@libsql/client';

// ---------------------------------------------------------------------------
// Helpers interni
// ---------------------------------------------------------------------------

function auditStmt(entry: {
  actor: string;
  action: string;
  entityType: string;
  entityId: string;
  diff?: unknown;
  runId?: string;
}): InStatement {
  return {
    sql: `INSERT INTO audit_log (id, run_id, actor, action, entity_type, entity_id, diff)
          VALUES (?, ?, ?, ?, ?, ?, ?)`,
    args: [
      newId('aud'),
      entry.runId ?? null,
      entry.actor,
      entry.action,
      entry.entityType,
      entry.entityId,
      entry.diff !== undefined ? JSON.stringify(entry.diff) : null,
    ],
  };
}

async function requireOne<T = Record<string, unknown>>(
  sql: string,
  args: (string | number)[],
  notFound: string,
): Promise<T> {
  const rs = await db().execute({ sql, args });
  if (rs.rows.length === 0) throw new Error(notFound);
  return rs.rows[0] as T;
}

// ---------------------------------------------------------------------------
// AGENT REPO — l'unica superficie di scrittura esposta ai workflow agentici
// ---------------------------------------------------------------------------

export const agentRepo = {
  /** Ingest largo: il prodotto entra come bozza (under_review). Idempotente su slug. */
  async ingestProduct(raw: unknown, actor: Actor, runId?: string): Promise<{ id: string; created: boolean }> {
    assertAgentActor(actor);
    assertNoScoreKeys(raw); // firewall PRIMA del parse: intercetta anche chiavi ignote
    const input = ProductIngest.parse(raw);

    const producer = await requireOne<{ id: string }>(
      'SELECT id FROM producers WHERE slug = ?',
      [input.producer_slug],
      `Produttore inesistente: ${input.producer_slug}. Ingest del produttore prima del prodotto.`,
    );

    const existing = await db().execute({
      sql: 'SELECT id, status FROM products WHERE slug = ?',
      args: [input.slug],
    });

    if (existing.rows.length > 0) {
      const row = existing.rows[0] as unknown as { id: string; status: string };
      if (row.status !== 'under_review') {
        // Gli agenti non toccano prodotti pubblicati: le modifiche post-
        // pubblicazione passano da editorRepo.applyCorrection.
        throw new Error(
          `Prodotto ${input.slug} in stato ${row.status}: modifica agentica non consentita.`,
        );
      }
      return { id: row.id, created: false };
    }

    const id = newId('prd');
    await db().batch(
      [
        {
          sql: `INSERT INTO products
                  (id, slug, producer_id, name, vintage_batch, category, origin_type,
                   format, volume_ml, abv_percent, sugar_g_l, allergens, abv_source,
                   price_indicative_eur, status)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'under_review')`,
          args: [
            id, input.slug, producer.id, input.name, input.vintage_batch ?? null,
            input.category, input.origin_type, input.format, input.volume_ml,
            input.abv_percent, input.sugar_g_l ?? null,
            input.allergens ? JSON.stringify(input.allergens) : null,
            input.abv_source ?? null, input.price_indicative_eur ?? null,
          ],
        },
        auditStmt({ actor, runId, action: 'product.ingest', entityType: 'product', entityId: id, diff: { after: input } }),
      ],
      'write',
    );
    return { id, created: true };
  },

  /** Patch di una bozza. Rifiutata su prodotti non under_review. */
  async patchDraft(productId: string, raw: unknown, actor: Actor, runId?: string): Promise<void> {
    assertAgentActor(actor);
    assertNoScoreKeys(raw);
    const patch = ProductDraftPatch.parse(raw);
    if (Object.keys(patch).length === 0) return;

    const current = await requireOne<Record<string, unknown>>(
      'SELECT * FROM products WHERE id = ?',
      [productId],
      `Prodotto inesistente: ${productId}`,
    );
    if (current.status !== 'under_review') {
      throw new Error(`patchDraft su prodotto ${current.status as string}: non consentito.`);
    }

    const cols = Object.keys(patch);
    const sets = cols.map((c) => `${c} = ?`).join(', ');
    const vals = cols.map((c) => {
      const v = (patch as Record<string, unknown>)[c];
      return Array.isArray(v) ? JSON.stringify(v) : (v as string | number | null);
    });

    await db().batch(
      [
        { sql: `UPDATE products SET ${sets} WHERE id = ?`, args: [...vals, productId] },
        auditStmt({
          actor, runId, action: 'product.patch_draft', entityType: 'product', entityId: productId,
          diff: { before: Object.fromEntries(cols.map((c) => [c, current[c]])), after: patch },
        }),
      ],
      'write',
    );
  },

  async ingestProducer(raw: unknown, actor: Actor, runId?: string): Promise<{ id: string; created: boolean }> {
    assertAgentActor(actor);
    assertNoScoreKeys(raw);
    const input = ProducerIngest.parse(raw);

    const existing = await db().execute({
      sql: 'SELECT id FROM producers WHERE slug = ?',
      args: [input.slug],
    });
    if (existing.rows.length > 0) {
      return { id: (existing.rows[0] as unknown as { id: string }).id, created: false };
    }

    const id = newId('pdr');
    await db().batch(
      [
        {
          sql: `INSERT INTO producers
                  (id, slug, name, country, region, website, production_type, founded_year, export_markets, notes)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          args: [
            id, input.slug, input.name, input.country, input.region ?? null,
            input.website ?? null, input.production_type, input.founded_year ?? null,
            input.export_markets ? JSON.stringify(input.export_markets) : null,
            input.notes ?? null,
          ],
        },
        auditStmt({ actor, runId, action: 'producer.ingest', entityType: 'producer', entityId: id, diff: { after: input } }),
      ],
      'write',
    );
    return { id, created: true };
  },

  async ingestRetailer(raw: unknown, actor: Actor, runId?: string): Promise<{ id: string; created: boolean }> {
    assertAgentActor(actor);
    assertNoScoreKeys(raw);
    const input = RetailerIngest.parse(raw);

    const existing = await db().execute({ sql: 'SELECT id FROM retailers WHERE slug = ?', args: [input.slug] });
    if (existing.rows.length > 0) {
      return { id: (existing.rows[0] as unknown as { id: string }).id, created: false };
    }

    const id = newId('rtl');
    await db().batch(
      [
        {
          sql: `INSERT INTO retailers (id, slug, name, url, channel, affiliate) VALUES (?, ?, ?, ?, ?, ?)`,
          args: [id, input.slug, input.name, input.url, input.channel, input.affiliate ? 1 : 0],
        },
        auditStmt({ actor, runId, action: 'retailer.ingest', entityType: 'retailer', entityId: id, diff: { after: input } }),
      ],
      'write',
    );
    return { id, created: true };
  },

  /**
   * Osservazione di prezzo/disponibilità: SEMPRE una riga nuova.
   * Non esiste un percorso di aggiornamento: la storia non si riscrive.
   */
  async recordPriceObservation(raw: unknown, actor: Actor, runId?: string): Promise<string> {
    assertAgentActor(actor);
    assertNoScoreKeys(raw);
    const input = PriceObservationInput.parse(raw);

    let retailerId: string | null = null;
    if (input.retailer_slug) {
      retailerId = (
        await requireOne<{ id: string }>(
          'SELECT id FROM retailers WHERE slug = ?',
          [input.retailer_slug],
          `Retailer inesistente: ${input.retailer_slug}`,
        )
      ).id;
    }

    const id = newId('obs');
    await db().batch(
      [
        {
          sql: `INSERT INTO price_observations
                  (id, product_id, retailer_id, price_eur, availability, source_url, observed_at, observed_by)
                VALUES (?, ?, ?, ?, ?, ?, COALESCE(?, datetime('now')), ?)`,
          args: [
            id, input.product_id, retailerId, input.price_eur ?? null,
            input.availability, input.source_url, input.observed_at ?? null, actor,
          ],
        },
        auditStmt({ actor, runId, action: 'price.observe', entityType: 'product', entityId: input.product_id, diff: { after: input } }),
      ],
      'write',
    );
    return id;
  },

  /** Listing corrente (link per il sito). Upsert su (product, retailer). */
  async upsertListing(raw: unknown, actor: Actor, runId?: string): Promise<string> {
    assertAgentActor(actor);
    assertNoScoreKeys(raw);
    const input = ListingInput.parse(raw);

    const retailer = await requireOne<{ id: string }>(
      'SELECT id FROM retailers WHERE slug = ?',
      [input.retailer_slug],
      `Retailer inesistente: ${input.retailer_slug}`,
    );

    const id = newId('lst');
    await db().batch(
      [
        {
          sql: `INSERT INTO listings (id, product_id, retailer_id, url, affiliate)
                VALUES (?, ?, ?, ?, ?)
                ON CONFLICT (product_id, retailer_id) DO UPDATE SET
                  url = excluded.url,
                  affiliate = excluded.affiliate,
                  active = 1,
                  last_seen_at = datetime('now')`,
          args: [id, input.product_id, retailer.id, input.url, input.affiliate ? 1 : 0],
        },
        auditStmt({ actor, runId, action: 'listing.upsert', entityType: 'product', entityId: input.product_id, diff: { after: input } }),
      ],
      'write',
    );
    return id;
  },
};

// ---------------------------------------------------------------------------
// EDITOR REPO — atti umani. Nessuna di queste funzioni è raggiungibile
// dai workflow agentici: il modulo agenti importa solo agentRepo.
// ---------------------------------------------------------------------------

export const editorRepo = {
  /** Gate 1: verifica umana del dato sensibile (ABV) con fonte. */
  async verifyAbv(
    productId: string,
    source: string,
    actor: Actor,
  ): Promise<void> {
    assertHumanActor(actor);
    await db().batch(
      [
        {
          sql: `UPDATE products SET abv_source = ?, abv_verified_at = datetime('now') WHERE id = ?`,
          args: [source, productId],
        },
        auditStmt({ actor, action: 'product.verify_abv', entityType: 'product', entityId: productId, diff: { source } }),
      ],
      'write',
    );
  },

  /** Gate stretto di pubblicazione. Fallisce in applicativo E nel trigger. */
  async publishProduct(productId: string, actor: Actor): Promise<void> {
    assertHumanActor(actor);
    const current = await requireOne<Record<string, unknown>>(
      'SELECT * FROM products WHERE id = ?',
      [productId],
      `Prodotto inesistente: ${productId}`,
    );
    PublicationGate.parse(current); // errore leggibile prima del RAISE SQL

    await db().batch(
      [
        {
          sql: `UPDATE products SET status = 'published', published_at = datetime('now') WHERE id = ?`,
          args: [productId],
        },
        auditStmt({ actor, action: 'product.publish', entityType: 'product', entityId: productId }),
      ],
      'write',
    );
  },

  async retireProduct(productId: string, actor: Actor, note: string): Promise<void> {
    assertHumanActor(actor);
    await db().batch(
      [
        { sql: `UPDATE products SET status = 'retired' WHERE id = ?`, args: [productId] },
        auditStmt({ actor, action: 'product.retire', entityType: 'product', entityId: productId, diff: { note } }),
      ],
      'write',
    );
  },

  /**
   * L'ATTO. Inserimento della degustazione dalla console umana.
   * Nasce non pubblicata: publishTasting la rende visibile.
   */
  async recordTasting(raw: unknown, actor: Actor): Promise<string> {
    assertHumanActor(actor);
    const input = TastingInput.parse(raw);

    await requireOne('SELECT id FROM products WHERE id = ?', [input.product_id], `Prodotto inesistente: ${input.product_id}`);

    const id = newId('tst');
    await db().batch(
      [
        {
          sql: `INSERT INTO tastings
                  (id, product_id, score, taster, tasted_at, serving_notes, tasting_notes, sample_origin, entry_channel)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'human_console')`,
          args: [
            id, input.product_id, input.score, input.taster, input.tasted_at,
            input.serving_notes ?? null, input.tasting_notes ?? null, input.sample_origin,
          ],
        },
        auditStmt({ actor, action: 'tasting.record', entityType: 'tasting', entityId: id, diff: { after: { ...input } } }),
      ],
      'write',
    );
    return id;
  },

  async publishTasting(tastingId: string, actor: Actor): Promise<void> {
    assertHumanActor(actor);
    await db().batch(
      [
        { sql: `UPDATE tastings SET published = 1 WHERE id = ?`, args: [tastingId] },
        auditStmt({ actor, action: 'tasting.publish', entityType: 'tasting', entityId: tastingId }),
      ],
      'write',
    );
  },

  /**
   * Correzione post-pubblicazione: applica il cambiamento E registra
   * l'errata corrige pubblico nella stessa transazione. I campi del
   * giudizio non sono correggibili da qui (il trigger li protegge comunque).
   */
  async applyCorrection(raw: unknown, actor: Actor): Promise<string> {
    assertHumanActor(actor);
    const input = CorrectionInput.parse(raw);

    const CORRECTABLE: Record<string, Set<string>> = {
      product: new Set([
        'name', 'vintage_batch', 'volume_ml', 'abv_percent', 'sugar_g_l',
        'allergens', 'abv_source', 'price_indicative_eur',
      ]),
      producer: new Set(['name', 'country', 'region', 'website', 'production_type', 'founded_year']),
      article: new Set([]), // le correzioni articolo vivono nel contenuto, qui solo il log
    };
    const allowed = CORRECTABLE[input.entity_type];
    const table = input.entity_type === 'product' ? 'products' : input.entity_type === 'producer' ? 'producers' : null;

    const stmts: InStatement[] = [];
    if (table) {
      if (!allowed.has(input.field)) {
        throw new Error(`Campo non correggibile via correction: ${input.entity_type}.${input.field}`);
      }
      stmts.push({
        sql: `UPDATE ${table} SET ${input.field} = ? WHERE id = ?`,
        args: [input.new_value, input.entity_id],
      });
    }

    const id = newId('cor');
    stmts.push({
      sql: `INSERT INTO corrections (id, entity_type, entity_id, field, old_value, new_value, note, corrected_by)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      args: [id, input.entity_type, input.entity_id, input.field, input.old_value, input.new_value, input.note, actor],
    });
    stmts.push(
      auditStmt({ actor, action: 'correction.apply', entityType: input.entity_type, entityId: input.entity_id, diff: input }),
    );

    await db().batch(stmts, 'write');
    return id;
  },

  /** Layer inglese: descrittivo, mai il giudizio. */
  async upsertI18n(raw: unknown, actor: Actor): Promise<void> {
    assertHumanActor(actor);
    const input = ProductI18nInput.parse(raw);
    await db().batch(
      [
        {
          sql: `INSERT INTO product_i18n (product_id, locale, summary, pairing)
                VALUES (?, ?, ?, ?)
                ON CONFLICT (product_id, locale) DO UPDATE SET
                  summary = excluded.summary,
                  pairing = excluded.pairing,
                  updated_at = datetime('now')`,
          args: [input.product_id, input.locale, input.summary, input.pairing ?? null],
        },
        auditStmt({ actor, action: 'product.i18n', entityType: 'product', entityId: input.product_id, diff: { after: input } }),
      ],
      'write',
    );
  },

  /** Licenza d'uso commerciale di un giudizio GIÀ emesso. */
  async grantScoreLicense(raw: unknown, actor: Actor): Promise<string> {
    assertHumanActor(actor);
    const input = ScoreLicenseInput.parse(raw);

    const tasting = await requireOne<{ published: number }>(
      'SELECT published FROM tastings WHERE id = ?',
      [input.tasting_id],
      `Degustazione inesistente: ${input.tasting_id}`,
    );
    if (tasting.published !== 1) {
      throw new Error('Si licenzia solo un giudizio pubblicato.');
    }

    const id = newId('lic');
    await db().batch(
      [
        {
          sql: `INSERT INTO score_licenses (id, tasting_id, licensee, scope, expires_at, notes)
                VALUES (?, ?, ?, ?, ?, ?)`,
          args: [id, input.tasting_id, input.licensee, input.scope, input.expires_at ?? null, input.notes ?? null],
        },
        auditStmt({ actor, action: 'license.grant', entityType: 'tasting', entityId: input.tasting_id, diff: input }),
      ],
      'write',
    );
    return id;
  },
};

// ---------------------------------------------------------------------------
// READ REPO — build Astro e report B2B
// ---------------------------------------------------------------------------

export const readRepo = {
  async listPublishedProducts() {
    const rs = await db().execute('SELECT * FROM v_products_public ORDER BY published_at DESC');
    return rs.rows;
  },

  async getProductBySlug(slug: string) {
    const rs = await db().execute({ sql: 'SELECT * FROM v_products_public WHERE slug = ?', args: [slug] });
    return rs.rows[0] ?? null;
  },

  /** Storia dei giudizi affiancati (scheda prodotto, sezione valutazioni). */
  async getTastingHistory(productId: string) {
    const rs = await db().execute({
      sql: 'SELECT * FROM v_tasting_history WHERE product_id = ?',
      args: [productId],
    });
    return rs.rows;
  },

  /** Serie storica prezzi/disponibilità: il dato B2B. */
  async getPriceSeries(productId: string, sinceIso?: string) {
    const rs = await db().execute({
      sql: `SELECT o.observed_at, o.price_eur, o.availability, o.source_url, r.name AS retailer
            FROM price_observations o
            LEFT JOIN retailers r ON r.id = o.retailer_id
            WHERE o.product_id = ? AND (? IS NULL OR o.observed_at >= ?)
            ORDER BY o.observed_at ASC`,
      args: [productId, sinceIso ?? null, sinceIso ?? null],
    });
    return rs.rows;
  },

  async getActiveListings(productId: string) {
    const rs = await db().execute({
      sql: `SELECT l.url, l.affiliate, r.name AS retailer, r.slug AS retailer_slug
            FROM listings l JOIN retailers r ON r.id = l.retailer_id
            WHERE l.product_id = ? AND l.active = 1`,
      args: [productId],
    });
    return rs.rows;
  },

  /**
   * Tutti i listing attivi, con il contesto prodotto che serve alla guardia
   * di match (AG-1b, tranche 3): il cron settimanale fa fan-out su questa
   * lista invece di una tabella di config separata — `listings.active` È
   * la watchlist. Aggiungere un URL da monitorare = agentRepo.upsertListing
   * (già esistente); disattivarlo = UPDATE listings SET active = 0 (nessuna
   * funzione dedicata ancora: una tantum via console SQL finché non serve
   * una superficie editoriale).
   */
  async listActiveListingsForWatch(): Promise<
    Array<{
      product_id: string;
      product_slug: string;
      product_name: string;
      producer_name: string;
      retailer_slug: string;
      retailer_name: string;
      url: string;
    }>
  > {
    const rs = await db().execute(
      `SELECT l.product_id, p.slug AS product_slug, p.name AS product_name,
              pr.name AS producer_name, r.slug AS retailer_slug, r.name AS retailer_name,
              l.url
         FROM listings l
         JOIN products  p  ON p.id = l.product_id
         JOIN producers pr ON pr.id = p.producer_id
         JOIN retailers r  ON r.id = l.retailer_id
        WHERE l.active = 1 AND p.status = 'published'
        ORDER BY l.product_id, r.slug`,
    );
    return rs.rows as unknown as Array<{
      product_id: string;
      product_slug: string;
      product_name: string;
      producer_name: string;
      retailer_slug: string;
      retailer_name: string;
      url: string;
    }>;
  },

  async getVisibleCorrections(entityType: string, entityId: string) {
    const rs = await db().execute({
      sql: `SELECT field, old_value, new_value, note, corrected_at
            FROM corrections
            WHERE entity_type = ? AND entity_id = ? AND visible = 1
            ORDER BY corrected_at DESC`,
      args: [entityType, entityId],
    });
    return rs.rows;
  },

  /** Coda di lavoro editoriale: bozze in attesa (superficie Notion la specchia). */
  async listDrafts() {
    const rs = await db().execute(
      `SELECT id, slug, name, category, abv_percent, abv_source, abv_verified_at, first_seen_at
       FROM products WHERE status = 'under_review' ORDER BY first_seen_at ASC`,
    );
    return rs.rows;
  },

  /**
   * Contesto prodotti citabili per AG-2 (src/inngest/draft-article.ts).
   * Unico canale per cui uno score pubblicato entra nel prompt del
   * generatore critical: legge solo dalla vista pubblica, mai da tastings
   * direttamente, così un prodotto non pubblicato non produce mai contesto.
   */
  async getPublicProductsBySlugs(slugs: string[]): Promise<
    Array<{
      slug: string;
      name: string;
      producer: string;
      category: string;
      abv: string;
      published_score: number | null;
    }>
  > {
    if (slugs.length === 0) return [];
    const placeholders = slugs.map(() => '?').join(', ');
    const rs = await db().execute({
      sql: `SELECT slug, name, producer_name, category, abv_percent, current_score
            FROM v_products_public WHERE slug IN (${placeholders})`,
      args: slugs,
    });
    return rs.rows.map((r: any) => ({
      slug: String(r.slug),
      name: String(r.name),
      producer: String(r.producer_name),
      category: String(r.category),
      abv: `${r.abv_percent}%`,
      published_score: r.current_score === null || r.current_score === undefined ? null : Number(r.current_score),
    }));
  },
};
