-- ============================================================================
-- Nolo Hub — schema-v2.sql
--
-- NON ANCORA APPLICATO al database Turso di produzione ("nolohub").
-- Il sito live usa oggi lo schema semplice in db/schema.sql (tabelle
-- schede/articoli). Questo file è il target della migrazione v2 (serie
-- storica append-only, score solo umano, provenance obbligatoria) che
-- sblocca AG-1/AG-2. Applicarlo richiede una decisione esplicita più uno
-- script di migrazione dei dati esistenti (vedi scripts/migrate-seed.ts):
-- non è stato eseguito per non rompere il sito live.
--
-- Turso / libSQL (SQLite dialect)
-- Principio: il database è una serie storica, non un catalogo.
-- Quattro tabelle sono APPEND-ONLY con enforcement via trigger:
--   tastings, price_observations, corrections, audit_log.
-- Lo score NON esiste su products: vive in tastings (solo umano).
-- ============================================================================

PRAGMA foreign_keys = ON;

-- ----------------------------------------------------------------------------
-- PRODUCERS — entità di prima classe (asset B2B: directory produttori)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS producers (
  id              TEXT PRIMARY KEY,                -- 'pdr_<uuid>'
  slug            TEXT NOT NULL UNIQUE,
  name            TEXT NOT NULL,
  country         TEXT NOT NULL DEFAULT 'IT',      -- ISO 3166-1 alpha-2
  region          TEXT,                            -- es. 'Veneto'
  website         TEXT,
  production_type TEXT NOT NULL DEFAULT 'artigianale'
                  CHECK (production_type IN ('artigianale','industriale','cantina','birrificio','importatore')),
  founded_year    INTEGER CHECK (founded_year IS NULL OR founded_year BETWEEN 1000 AND 2100),
  export_markets  TEXT,                            -- JSON array di ISO country codes, es. '["US","DE"]'
  notes           TEXT,
  created_at      TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at      TEXT NOT NULL DEFAULT (datetime('now'))
);

-- ----------------------------------------------------------------------------
-- PRODUCTS — stato corrente del prodotto. NESSUNA colonna score, by design.
-- Gate largo in ingresso (status DEFAULT 'under_review'), gate stretto in
-- pubblicazione (trigger trg_products_publish_gate).
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS products (
  id              TEXT PRIMARY KEY,                -- 'prd_<uuid>'
  slug            TEXT NOT NULL UNIQUE,
  producer_id     TEXT NOT NULL REFERENCES producers(id),
  name            TEXT NOT NULL,
  vintage_batch   TEXT,                            -- annata o lotto, se rilevante

  -- Tassonomia: tre assi congelati. La coerenza nel tempo È il prodotto B2B.
  -- I valori ammessi sono replicati in src/data/taxonomy.ts; il test
  -- tests/taxonomy-parity.test.ts garantisce la parità SQL <-> TS.
  category        TEXT NOT NULL CHECK (category IN (
                    'vino_dealcolato','spumante_dealcolato','birra','spirit',
                    'aperitivo','proxy','kombucha','kefir_acqua',
                    'fermentato_altro','infuso_botanico','succo_metodo','rtd'
                  )),
  origin_type     TEXT NOT NULL CHECK (origin_type IN (
                    'dealcolato','fermentato_nativo','infuso','miscelato'
                  )),
  format          TEXT NOT NULL CHECK (format IN (
                    'bottiglia','lattina','bag_in_box','fusto'
                  )),
  volume_ml       INTEGER NOT NULL CHECK (volume_ml > 0 AND volume_ml <= 30000),

  -- Dati sensibili (soglie legali). abv_percent copre no + low alcohol.
  abv_percent     REAL NOT NULL CHECK (abv_percent >= 0 AND abv_percent <= 8.0),
  sugar_g_l       REAL CHECK (sugar_g_l IS NULL OR sugar_g_l >= 0),
  allergens       TEXT,                            -- JSON array, es. '["solfiti"]'

  -- Provenance del dato sensibile: obbligatoria per la pubblicazione.
  abv_source      TEXT,                            -- URL o riferimento (etichetta, scheda tecnica)
  abv_verified_at TEXT,                            -- ISO date della verifica umana (Gate 1)

  price_indicative_eur REAL CHECK (price_indicative_eur IS NULL OR price_indicative_eur > 0),

  status          TEXT NOT NULL DEFAULT 'under_review'
                  CHECK (status IN ('under_review','published','retired')),
  first_seen_at   TEXT NOT NULL DEFAULT (datetime('now')),
  published_at    TEXT,
  created_at      TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at      TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_products_status   ON products(status);
CREATE INDEX IF NOT EXISTS idx_products_taxonomy ON products(category, origin_type, format);
CREATE INDEX IF NOT EXISTS idx_products_producer ON products(producer_id);

-- Publication gate: un prodotto non diventa pubblico senza provenance
-- verificata sul dato legalmente sensibile. Enforcement nel DB, non nel prompt.
CREATE TRIGGER IF NOT EXISTS trg_products_publish_gate
BEFORE UPDATE OF status ON products
FOR EACH ROW
WHEN NEW.status = 'published'
 AND (NEW.abv_source IS NULL OR NEW.abv_verified_at IS NULL)
BEGIN
  SELECT RAISE(ABORT, 'publication_gate: abv senza fonte o data di verifica');
END;

CREATE TRIGGER IF NOT EXISTS trg_products_touch
AFTER UPDATE ON products
FOR EACH ROW
BEGIN
  UPDATE products SET updated_at = datetime('now') WHERE id = NEW.id;
END;

-- ----------------------------------------------------------------------------
-- PRODUCT_I18N — layer descrittivo multilingua (buyer esteri).
-- Solo campi descrittivi: il giudizio autoriale non si traduce qui.
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS product_i18n (
  product_id  TEXT NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  locale      TEXT NOT NULL CHECK (locale IN ('en')),
  summary     TEXT NOT NULL,                       -- descrizione neutra del prodotto
  pairing     TEXT,
  updated_at  TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (product_id, locale)
);

-- ----------------------------------------------------------------------------
-- TASTINGS — APPEND-ONLY. L'unico luogo dove esiste lo score.
--
-- Invariante Nolo Hub: lo score nasce da una degustazione umana e da
-- nessun'altra fonte. Tre livelli di enforcement:
--   1. schema: il campo non esiste su products;
--   2. applicativo: agentRepo non importa le funzioni di scrittura tastings
--      + guardia assertNoScoreKeys su ogni payload agente;
--   3. database: entry_channel vincolato a 'human_console' + trigger
--      di immutabilità sul nucleo del giudizio.
--
-- Correzione punteggi: NON si corregge. Si ridegusta e la nuova riga si
-- affianca alla precedente (promessa pubblica della pagina Metodo).
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS tastings (
  id            TEXT PRIMARY KEY,                  -- 'tst_<uuid>'
  product_id    TEXT NOT NULL REFERENCES products(id),
  score         INTEGER NOT NULL CHECK (score BETWEEN 60 AND 100),
  taster        TEXT NOT NULL DEFAULT 'alessandro.frau',  -- pronto per multi-firma
  tasted_at     TEXT NOT NULL,                     -- ISO date della degustazione
  serving_notes TEXT,                              -- condizioni di servizio
  tasting_notes TEXT,                              -- prosa autoriale (emendabile: refusi)
  sample_origin TEXT NOT NULL CHECK (sample_origin IN (
                  'acquistato','campione_produttore','degustazione_evento'
                )),
  entry_channel TEXT NOT NULL DEFAULT 'human_console'
                CHECK (entry_channel = 'human_console'),
  published     INTEGER NOT NULL DEFAULT 0 CHECK (published IN (0,1)),
  created_at    TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_tastings_product ON tastings(product_id, published, tasted_at);

-- Nucleo del giudizio immutabile. Emendabili solo le note testuali (refusi)
-- e published nel solo verso 0 -> 1 (trigger successivo).
CREATE TRIGGER IF NOT EXISTS trg_tastings_immutable_core
BEFORE UPDATE ON tastings
FOR EACH ROW
WHEN NEW.score      <> OLD.score
  OR NEW.product_id <> OLD.product_id
  OR NEW.taster     <> OLD.taster
  OR NEW.tasted_at  <> OLD.tasted_at
  OR NEW.sample_origin <> OLD.sample_origin
  OR NEW.entry_channel <> OLD.entry_channel
BEGIN
  SELECT RAISE(ABORT, 'tastings: il giudizio emesso non si modifica; si ridegusta');
END;

CREATE TRIGGER IF NOT EXISTS trg_tastings_no_unpublish
BEFORE UPDATE OF published ON tastings
FOR EACH ROW
WHEN OLD.published = 1 AND NEW.published = 0
BEGIN
  SELECT RAISE(ABORT, 'tastings: un giudizio pubblicato non si ritira; si affianca');
END;

CREATE TRIGGER IF NOT EXISTS trg_tastings_no_delete
BEFORE DELETE ON tastings
FOR EACH ROW
BEGIN
  SELECT RAISE(ABORT, 'tastings: append-only');
END;

-- ----------------------------------------------------------------------------
-- RETAILERS + LISTINGS — puntatori correnti (link affiliati per il sito)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS retailers (
  id        TEXT PRIMARY KEY,                      -- 'rtl_<uuid>'
  slug      TEXT NOT NULL UNIQUE,
  name      TEXT NOT NULL,
  url       TEXT NOT NULL,
  channel   TEXT NOT NULL DEFAULT 'online_retail'
            CHECK (channel IN ('online_retail','gdo','horeca','direct')),
  affiliate INTEGER NOT NULL DEFAULT 0 CHECK (affiliate IN (0,1)),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS listings (
  id            TEXT PRIMARY KEY,                  -- 'lst_<uuid>'
  product_id    TEXT NOT NULL REFERENCES products(id),
  retailer_id   TEXT NOT NULL REFERENCES retailers(id),
  url           TEXT NOT NULL,
  affiliate     INTEGER NOT NULL DEFAULT 0 CHECK (affiliate IN (0,1)),
  active        INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0,1)),
  first_seen_at TEXT NOT NULL DEFAULT (datetime('now')),
  last_seen_at  TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (product_id, retailer_id)
);

-- ----------------------------------------------------------------------------
-- PRICE_OBSERVATIONS — APPEND-ONLY. La serie storica vendibile.
-- Ogni riga: cosa, dove, quanto, quando, con quale fonte. Mai riscritta.
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS price_observations (
  id           TEXT PRIMARY KEY,                   -- 'obs_<uuid>'
  product_id   TEXT NOT NULL REFERENCES products(id),
  retailer_id  TEXT REFERENCES retailers(id),
  price_eur    REAL CHECK (price_eur IS NULL OR price_eur > 0),  -- NULL se solo availability
  availability TEXT NOT NULL DEFAULT 'in_stock'
               CHECK (availability IN ('in_stock','out_of_stock','delisted')),
  source_url   TEXT NOT NULL,
  observed_at  TEXT NOT NULL DEFAULT (datetime('now')),
  observed_by  TEXT NOT NULL                        -- 'agent:AG-1b' | 'human:alessandro'
);

CREATE INDEX IF NOT EXISTS idx_obs_product_time ON price_observations(product_id, observed_at);

CREATE TRIGGER IF NOT EXISTS trg_obs_no_update
BEFORE UPDATE ON price_observations FOR EACH ROW
BEGIN SELECT RAISE(ABORT, 'price_observations: append-only'); END;

CREATE TRIGGER IF NOT EXISTS trg_obs_no_delete
BEFORE DELETE ON price_observations FOR EACH ROW
BEGIN SELECT RAISE(ABORT, 'price_observations: append-only'); END;

-- ----------------------------------------------------------------------------
-- CORRECTIONS — APPEND-ONLY. Errata corrige pubblico, con data.
-- Promessa Metodo: «la scheda viene corretta e la correzione resta visibile».
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS corrections (
  id           TEXT PRIMARY KEY,                   -- 'cor_<uuid>'
  entity_type  TEXT NOT NULL CHECK (entity_type IN ('product','article','producer')),
  entity_id    TEXT NOT NULL,
  field        TEXT NOT NULL,
  old_value    TEXT,
  new_value    TEXT,
  note         TEXT NOT NULL,                      -- spiegazione leggibile
  corrected_by TEXT NOT NULL,                      -- sempre 'human:<id>'
  corrected_at TEXT NOT NULL DEFAULT (datetime('now')),
  visible      INTEGER NOT NULL DEFAULT 1 CHECK (visible IN (0,1))
);

CREATE INDEX IF NOT EXISTS idx_corrections_entity ON corrections(entity_type, entity_id);

CREATE TRIGGER IF NOT EXISTS trg_corrections_no_update
BEFORE UPDATE ON corrections FOR EACH ROW
BEGIN SELECT RAISE(ABORT, 'corrections: append-only'); END;

CREATE TRIGGER IF NOT EXISTS trg_corrections_no_delete
BEFORE DELETE ON corrections FOR EACH ROW
BEGIN SELECT RAISE(ABORT, 'corrections: append-only'); END;

-- ----------------------------------------------------------------------------
-- SCORE_LICENSES — registro licenze d'uso commerciale del punteggio.
-- Non retroattivo per costruzione: la licenza referenzia una degustazione
-- GIÀ emessa (FK su tastings). Nessun percorso lega licenza -> punteggio futuro.
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS score_licenses (
  id          TEXT PRIMARY KEY,                    -- 'lic_<uuid>'
  tasting_id  TEXT NOT NULL REFERENCES tastings(id),
  licensee    TEXT NOT NULL,                       -- ragione sociale
  scope       TEXT NOT NULL,                       -- es. 'etichetta', 'scheda e-commerce'
  granted_at  TEXT NOT NULL DEFAULT (datetime('now')),
  expires_at  TEXT,
  notes       TEXT
);

-- ----------------------------------------------------------------------------
-- AUDIT_LOG — APPEND-ONLY. Art. 50: chi, cosa, quando, diff.
-- Ogni scrittura dei repository passa di qui, nella stessa transazione.
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS audit_log (
  id          TEXT PRIMARY KEY,                    -- 'aud_<uuid>'
  run_id      TEXT,                                -- correlazione Inngest/Mastra
  actor       TEXT NOT NULL,                       -- 'human:alessandro' | 'agent:AG-1b'
  action      TEXT NOT NULL,                       -- es. 'product.ingest', 'tasting.record'
  entity_type TEXT NOT NULL,
  entity_id   TEXT NOT NULL,
  diff        TEXT,                                -- JSON {before, after} o payload
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_audit_entity ON audit_log(entity_type, entity_id);
CREATE INDEX IF NOT EXISTS idx_audit_actor  ON audit_log(actor, created_at);

CREATE TRIGGER IF NOT EXISTS trg_audit_no_update
BEFORE UPDATE ON audit_log FOR EACH ROW
BEGIN SELECT RAISE(ABORT, 'audit_log: append-only'); END;

CREATE TRIGGER IF NOT EXISTS trg_audit_no_delete
BEFORE DELETE ON audit_log FOR EACH ROW
BEGIN SELECT RAISE(ABORT, 'audit_log: append-only'); END;

-- ============================================================================
-- VISTE — superficie di lettura per Astro (build-time) e per i report B2B
-- ============================================================================

-- Score corrente = ultima degustazione pubblicata per prodotto.
CREATE VIEW IF NOT EXISTS v_current_scores AS
SELECT t.product_id,
       t.id        AS tasting_id,
       t.score,
       t.taster,
       t.tasted_at,
       t.sample_origin
FROM tastings t
WHERE t.published = 1
  AND t.tasted_at = (
    SELECT MAX(t2.tasted_at) FROM tastings t2
    WHERE t2.product_id = t.product_id AND t2.published = 1
  );

-- Superficie pubblica: prodotti pubblicati + produttore + score corrente
-- + classificazione claim per mercato (soglie legali codificate una volta).
CREATE VIEW IF NOT EXISTS v_products_public AS
SELECT p.id, p.slug, p.name, p.vintage_batch,
       p.category, p.origin_type, p.format, p.volume_ml,
       p.abv_percent, p.sugar_g_l, p.allergens,
       p.price_indicative_eur, p.published_at, p.first_seen_at,
       pr.id   AS producer_id,
       pr.slug AS producer_slug,
       pr.name AS producer_name,
       pr.country AS producer_country,
       pr.region  AS producer_region,
       cs.score      AS current_score,
       cs.tasted_at  AS scored_at,
       cs.tasting_id AS current_tasting_id,
       cs.sample_origin,
       CASE WHEN p.abv_percent <= 0.05 THEN 1 ELSE 0 END AS claim_alcohol_free_uk,
       CASE WHEN p.abv_percent <= 0.5  THEN 1 ELSE 0 END AS claim_dealcolato_ue,
       CASE WHEN p.abv_percent <= 1.2  THEN 1 ELSE 0 END AS claim_analcolico_it
FROM products p
JOIN producers pr ON pr.id = p.producer_id
LEFT JOIN v_current_scores cs ON cs.product_id = p.id
WHERE p.status = 'published';

-- Storia completa dei giudizi per prodotto (per la scheda: valutazioni affiancate).
CREATE VIEW IF NOT EXISTS v_tasting_history AS
SELECT t.product_id, t.id AS tasting_id, t.score, t.taster,
       t.tasted_at, t.sample_origin, t.tasting_notes
FROM tastings t
WHERE t.published = 1
ORDER BY t.tasted_at DESC;
