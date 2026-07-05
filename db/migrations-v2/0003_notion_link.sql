-- ============================================================================
-- Nolo Hub — 0003_notion_link.sql
-- Collega gli articoli alla loro pagina Notion (superficie HITL).
-- Notion è la scrivania; Turso resta l'unica fonte di verità pubblicata.
-- ============================================================================

ALTER TABLE articles ADD COLUMN notion_page_id TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS idx_articles_notion
  ON articles(notion_page_id) WHERE notion_page_id IS NOT NULL;
