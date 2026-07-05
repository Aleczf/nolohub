-- ============================================================================
-- Nolo Hub — 0002_articles.sql
-- Journal: articoli firmati, revisioni append-only, gate Art. 50.
--
-- Modello di co-autorialità (blueprint, slide 23-24):
--   - l'origine è umana: gli articoli si CREANO solo dal percorso editore;
--   - gli agenti (AG-2) APPENDONO revisioni di bozza, mai altro;
--   - il testo pubblicato è una revisione IMMUTABILE prodotta da un umano;
--   - il diff Art. 50 = ultima revisione agente vs revisione pubblicata,
--     ricostruibile in ogni momento perché le revisioni non si toccano.
-- ============================================================================

PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS articles (
  id                    TEXT PRIMARY KEY,          -- 'art_<uuid>'
  slug                  TEXT NOT NULL UNIQUE,
  title                 TEXT NOT NULL,
  standfirst            TEXT,                      -- occhiello/sommario
  author                TEXT NOT NULL DEFAULT 'alessandro.frau',
  disclosure            TEXT NOT NULL DEFAULT 'none'
                        CHECK (disclosure IN ('none','sponsored','affiliate')),
  sponsor               TEXT,
  status                TEXT NOT NULL DEFAULT 'draft'
                        CHECK (status IN ('draft','published','retired')),
  published_revision_id TEXT REFERENCES article_revisions(id),
  approved_by           TEXT,                      -- 'human:<id>'
  approved_at           TEXT,
  published_at          TEXT,
  created_at            TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at            TEXT NOT NULL DEFAULT (datetime('now')),
  -- Codice del Consumo: un contenuto sponsorizzato dichiara lo sponsor.
  CHECK (disclosure <> 'sponsored' OR sponsor IS NOT NULL)
);

CREATE INDEX IF NOT EXISTS idx_articles_status ON articles(status, published_at);

-- ----------------------------------------------------------------------------
-- ARTICLE_REVISIONS — APPEND-ONLY. Ogni versione del testo, con paternità.
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS article_revisions (
  id          TEXT PRIMARY KEY,                    -- 'rev_<uuid>'
  article_id  TEXT NOT NULL REFERENCES articles(id),
  body_md     TEXT NOT NULL,
  produced_by TEXT NOT NULL                        -- 'agent:AG-2b' | 'human:alessandro'
              CHECK (produced_by LIKE 'agent:%' OR produced_by LIKE 'human:%'),
  note        TEXT,                                -- es. 'bozza iniziale', 'fact-check'
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_revisions_article ON article_revisions(article_id, created_at);

CREATE TRIGGER IF NOT EXISTS trg_revisions_no_update
BEFORE UPDATE ON article_revisions FOR EACH ROW
BEGIN SELECT RAISE(ABORT, 'article_revisions: append-only'); END;

CREATE TRIGGER IF NOT EXISTS trg_revisions_no_delete
BEFORE DELETE ON article_revisions FOR EACH ROW
BEGIN SELECT RAISE(ABORT, 'article_revisions: append-only'); END;

-- ----------------------------------------------------------------------------
-- GATE DI PUBBLICAZIONE — la firma è umana o non si pubblica.
-- Tre condizioni: revisione designata; approvatore umano; revisione
-- pubblicata prodotta da un umano (l'autore possiede la voce: la bozza
-- agentica è input, il testo che va online è un atto umano).
-- ----------------------------------------------------------------------------
CREATE TRIGGER IF NOT EXISTS trg_articles_publish_gate
BEFORE UPDATE OF status ON articles
FOR EACH ROW
WHEN NEW.status = 'published' AND (
     NEW.published_revision_id IS NULL
  OR NEW.approved_by IS NULL
  OR NEW.approved_by NOT LIKE 'human:%'
  OR (SELECT produced_by FROM article_revisions WHERE id = NEW.published_revision_id)
     NOT LIKE 'human:%'
)
BEGIN
  SELECT RAISE(ABORT, 'articles publication_gate: serve revisione umana approvata da un umano');
END;

CREATE TRIGGER IF NOT EXISTS trg_articles_touch
AFTER UPDATE ON articles
FOR EACH ROW
BEGIN
  UPDATE articles SET updated_at = datetime('now') WHERE id = NEW.id;
END;

-- ----------------------------------------------------------------------------
-- ARTICLE_PRODUCTS — collegamento articolo <-> schede citate
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS article_products (
  article_id TEXT NOT NULL REFERENCES articles(id),
  product_id TEXT NOT NULL REFERENCES products(id),
  PRIMARY KEY (article_id, product_id)
);

-- ----------------------------------------------------------------------------
-- VISTA PUBBLICA — solo pubblicati, con il corpo della revisione approvata
-- ----------------------------------------------------------------------------
CREATE VIEW IF NOT EXISTS v_articles_public AS
SELECT a.id, a.slug, a.title, a.standfirst, a.author,
       a.disclosure, a.sponsor, a.published_at,
       r.body_md, r.id AS revision_id
FROM articles a
JOIN article_revisions r ON r.id = a.published_revision_id
WHERE a.status = 'published';
