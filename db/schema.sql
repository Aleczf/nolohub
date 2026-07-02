-- ============================================================
-- NOLO HUB — schema Turso (proiezione pubblica)
-- Questo è lo schema della proiezione THIN letta dal sito al
-- build time. Lo store canonico append-only (observation stream,
-- raw_payload, guardian memory, audit log) vive a monte e NON è
-- parte di questa codebase.
--
-- Invarianti:
--  * score è di origine umana. Nessun processo automatico ha la
--    chiave di scrittura su questa colonna (enforcement a livello
--    di credenziali + Zod .strict() lato applicazione).
--  * il sito legge solo status = 'published' (gate largo in
--    ingresso, stretto in pubblicazione).
-- ============================================================

CREATE TABLE IF NOT EXISTS schede (
  slug              TEXT PRIMARY KEY,
  nome              TEXT NOT NULL,
  produttore        TEXT NOT NULL,
  category          TEXT NOT NULL CHECK (category IN (
                      'vino-dealcolato','birra','spirit-alternativo','proxy',
                      'kombucha','fermentato','botanico','shrub')),
  origin_type       TEXT NOT NULL CHECK (origin_type IN ('dealcolato','nativo')),
  format            TEXT NOT NULL CHECK (format IN ('bottiglia','lattina','ready-to-drink')),
  abv               REAL NOT NULL CHECK (abv >= 0 AND abv <= 1.2),
  prezzo_eur        REAL CHECK (prezzo_eur IS NULL OR prezzo_eur > 0),
  shelf_life        TEXT NOT NULL,
  body_compensation TEXT NOT NULL,
  profilo           TEXT NOT NULL,
  abbinamenti       TEXT NOT NULL DEFAULT '[]',  -- JSON array
  fonte             TEXT NOT NULL,
  score             INTEGER CHECK (score IS NULL OR (score >= 60 AND score <= 100)),
  tasting_note      TEXT,
  subcategory       TEXT,                        -- riservata: backfill futuro da raw_payload
  status            TEXT NOT NULL DEFAULT 'under_review'
                      CHECK (status IN ('under_review','published','retired')),
  published_at      TEXT
);

CREATE TABLE IF NOT EXISTS articoli (
  slug              TEXT PRIMARY KEY,
  titolo            TEXT NOT NULL,
  occhiello         TEXT NOT NULL,
  autore            TEXT NOT NULL,               -- autore di record, sempre umano
  body_html         TEXT NOT NULL,
  schede_correlate  TEXT NOT NULL DEFAULT '[]',  -- JSON array di slug
  status            TEXT NOT NULL DEFAULT 'under_review'
                      CHECK (status IN ('under_review','published','retired')),
  published_at      TEXT
);

CREATE INDEX IF NOT EXISTS idx_schede_status ON schede(status, published_at DESC);
CREATE INDEX IF NOT EXISTS idx_articoli_status ON articoli(status, published_at DESC);
