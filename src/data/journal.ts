/**
 * Nolo Hub — journal.ts
 *
 * Layer Journal, stesso patto del layer prodotti:
 *
 *   agentJournal   può SOLO appendere revisioni di bozza a un articolo
 *                  esistente in stato draft. Non crea articoli (l'origine
 *                  — tema, angolo, tesi — è dell'autore), non approva,
 *                  non pubblica. Nessun percorso di publish esiste qui.
 *
 *   editorJournal  crea, revisiona, approva e pubblica. La pubblicazione
 *                  designa una revisione umana e registra in audit il
 *                  riferimento al diff Art. 50 (ultima bozza agente vs
 *                  testo pubblicato), ricostruibile per sempre perché
 *                  le revisioni sono append-only.
 *
 *   readJournal    letture per Astro e per l'archivio.
 */

import { z } from 'zod';
import { db, newId } from './client';
import { assertNoScoreKeys, assertAgentActor, assertHumanActor } from './guards';
import type { Actor } from './schemas';
import type { InStatement } from '@libsql/client';

// ---------------------------------------------------------------------------
// Schemi
// ---------------------------------------------------------------------------

const slug = z.string().min(2).max(120).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);

export const ArticleCreate = z
  .object({
    slug,
    title: z.string().min(3).max(240),
    standfirst: z.string().max(500).optional(),
    author: z.string().min(3).default('alessandro.frau'),
    disclosure: z.enum(['none', 'sponsored', 'affiliate']).default('none'),
    sponsor: z.string().min(2).max(240).optional(),
    notion_page_id: z.string().min(8).max(64).optional(),
  })
  .strict()
  .refine((a) => a.disclosure !== 'sponsored' || !!a.sponsor, {
    message: 'contenuto sponsorizzato senza sponsor dichiarato',
  });
export type ArticleCreate = z.infer<typeof ArticleCreate>;

export const RevisionInput = z
  .object({
    article_id: z.string().startsWith('art_'),
    body_md: z.string().min(50),
    note: z.string().max(300).optional(),
  })
  .strict();
export type RevisionInput = z.infer<typeof RevisionInput>;

// ---------------------------------------------------------------------------
// Helper audit (stesso contratto di repository.ts)
// ---------------------------------------------------------------------------

function auditStmt(entry: {
  actor: string;
  action: string;
  entityId: string;
  diff?: unknown;
  runId?: string;
}): InStatement {
  return {
    sql: `INSERT INTO audit_log (id, run_id, actor, action, entity_type, entity_id, diff)
          VALUES (?, ?, ?, 'article', ?, ?, ?)`,
    args: [
      newId('aud'),
      entry.runId ?? null,
      entry.actor,
      entry.action,
      entry.entityId,
      entry.diff !== undefined ? JSON.stringify(entry.diff) : null,
    ],
  };
}

async function getArticle(id: string) {
  const rs = await db().execute({ sql: 'SELECT * FROM articles WHERE id = ?', args: [id] });
  if (rs.rows.length === 0) throw new Error(`Articolo inesistente: ${id}`);
  return rs.rows[0] as unknown as { id: string; status: string };
}

// ---------------------------------------------------------------------------
// AGENT JOURNAL — solo bozze, solo su draft
// ---------------------------------------------------------------------------

export const agentJournal = {
  async appendDraftRevision(raw: unknown, actor: Actor, runId?: string): Promise<string> {
    assertAgentActor(actor);
    assertNoScoreKeys(raw); // un articolo agentico non veicola punteggi impliciti
    const input = RevisionInput.parse(raw);

    const article = await getArticle(input.article_id);
    if (article.status !== 'draft') {
      throw new Error(`Revisione agentica su articolo ${article.status}: non consentito.`);
    }

    const revId = newId('rev');
    await db().batch(
      [
        {
          sql: `INSERT INTO article_revisions (id, article_id, body_md, produced_by, note)
                VALUES (?, ?, ?, ?, ?)`,
          args: [revId, input.article_id, input.body_md, actor, input.note ?? null],
        },
        auditStmt({
          actor, runId, action: 'article.revision.agent', entityId: input.article_id,
          diff: { revision_id: revId, chars: input.body_md.length, note: input.note ?? null },
        }),
      ],
      'write',
    );
    return revId;
  },
};

// ---------------------------------------------------------------------------
// EDITOR JOURNAL — atti umani
// ---------------------------------------------------------------------------

export const editorJournal = {
  /** L'origine è umana: tema, angolo, titolo nascono qui. */
  async createArticle(raw: unknown, actor: Actor): Promise<string> {
    assertHumanActor(actor);
    const input = ArticleCreate.parse(raw);

    const id = newId('art');
    await db().batch(
      [
        {
          sql: `INSERT INTO articles (id, slug, title, standfirst, author, disclosure, sponsor, notion_page_id)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          args: [
            id, input.slug, input.title, input.standfirst ?? null,
            input.author, input.disclosure, input.sponsor ?? null,
            input.notion_page_id ?? null,
          ],
        },
        auditStmt({ actor, action: 'article.create', entityId: id, diff: { after: input } }),
      ],
      'write',
    );
    return id;
  },

  /** Revisione umana: la versione che potrà essere pubblicata. */
  async appendRevision(raw: unknown, actor: Actor): Promise<string> {
    assertHumanActor(actor);
    const input = RevisionInput.parse(raw);
    await getArticle(input.article_id);

    const revId = newId('rev');
    await db().batch(
      [
        {
          sql: `INSERT INTO article_revisions (id, article_id, body_md, produced_by, note)
                VALUES (?, ?, ?, ?, ?)`,
          args: [revId, input.article_id, input.body_md, actor, input.note ?? null],
        },
        auditStmt({
          actor, action: 'article.revision.human', entityId: input.article_id,
          diff: { revision_id: revId, chars: input.body_md.length },
        }),
      ],
      'write',
    );
    return revId;
  },

  /**
   * Approvazione + pubblicazione in un atto. Registra in audit il
   * riferimento Art. 50: revisione pubblicata + ultima revisione agente,
   * così il diff «bozza vs pubblicato» è ricostruibile per sempre.
   */
  async approveAndPublish(articleId: string, revisionId: string, actor: Actor): Promise<void> {
    assertHumanActor(actor);

    const rev = await db().execute({
      sql: 'SELECT produced_by FROM article_revisions WHERE id = ? AND article_id = ?',
      args: [revisionId, articleId],
    });
    if (rev.rows.length === 0) throw new Error(`Revisione ${revisionId} non trovata per ${articleId}`);
    if (!String(rev.rows[0].produced_by).startsWith('human:')) {
      throw new Error('Si pubblica solo una revisione umana: la bozza agentica è input, non output.');
    }

    const lastAgentRev = await db().execute({
      sql: `SELECT id FROM article_revisions
            WHERE article_id = ? AND produced_by LIKE 'agent:%'
            ORDER BY created_at DESC LIMIT 1`,
      args: [articleId],
    });

    await db().batch(
      [
        {
          sql: `UPDATE articles
                SET status = 'published',
                    published_revision_id = ?,
                    approved_by = ?,
                    approved_at = datetime('now'),
                    published_at = COALESCE(published_at, datetime('now'))
                WHERE id = ?`,
          args: [revisionId, actor, articleId],
        },
        auditStmt({
          actor, action: 'article.publish', entityId: articleId,
          diff: {
            published_revision_id: revisionId,
            last_agent_revision_id: (lastAgentRev.rows[0]?.id as string) ?? null,
          },
        }),
      ],
      'write',
    );
  },

  async retireArticle(articleId: string, actor: Actor, note: string): Promise<void> {
    assertHumanActor(actor);
    await db().batch(
      [
        { sql: `UPDATE articles SET status = 'retired' WHERE id = ?`, args: [articleId] },
        auditStmt({ actor, action: 'article.retire', entityId: articleId, diff: { note } }),
      ],
      'write',
    );
  },

  async linkProducts(articleId: string, productIds: string[], actor: Actor): Promise<void> {
    assertHumanActor(actor);
    const stmts: InStatement[] = productIds.map((pid) => ({
      sql: `INSERT OR IGNORE INTO article_products (article_id, product_id) VALUES (?, ?)`,
      args: [articleId, pid],
    }));
    stmts.push(auditStmt({ actor, action: 'article.link_products', entityId: articleId, diff: { productIds } }));
    await db().batch(stmts, 'write');
  },
};

// ---------------------------------------------------------------------------
// READ JOURNAL
// ---------------------------------------------------------------------------

export const readJournal = {
  async listPublished() {
    const rs = await db().execute(
      'SELECT slug, title, standfirst, author, disclosure, sponsor, published_at FROM v_articles_public ORDER BY published_at DESC',
    );
    return rs.rows;
  },

  async getBySlug(slugValue: string) {
    const rs = await db().execute({
      sql: 'SELECT * FROM v_articles_public WHERE slug = ?',
      args: [slugValue],
    });
    return rs.rows[0] ?? null;
  },

  /** Ricostruzione Art. 50: bozza agente e testo pubblicato, affiancati. */
  async getArt50Pair(articleId: string) {
    const rs = await db().execute({
      sql: `SELECT a.published_revision_id,
                   (SELECT body_md FROM article_revisions WHERE id = a.published_revision_id) AS published_body,
                   (SELECT body_md FROM article_revisions
                    WHERE article_id = a.id AND produced_by LIKE 'agent:%'
                    ORDER BY created_at DESC LIMIT 1) AS last_agent_body
            FROM articles a WHERE a.id = ?`,
      args: [articleId],
    });
    return rs.rows[0] ?? null;
  },

  /** Raccordo n8n/Inngest: risolve la pagina Notion nell'articolo Turso. */
  async getByNotionPage(notionPageId: string) {
    const rs = await db().execute({
      sql: 'SELECT id, slug, status FROM articles WHERE notion_page_id = ?',
      args: [notionPageId],
    });
    return (rs.rows[0] as unknown as { id: string; slug: string; status: string }) ?? null;
  },

  /**
   * Alias con più campi per src/inngest/draft-article.ts (AG-2), che oltre a
   * id/slug/status ha bisogno del titolo per costruire il brief del modello.
   * Punto di allineamento esplicito, come segnalato in README-ag2.md.
   */
  async getArticleByNotionPageId(notionPageId: string) {
    const rs = await db().execute({
      sql: 'SELECT id, slug, title, status FROM articles WHERE notion_page_id = ?',
      args: [notionPageId],
    });
    return (rs.rows[0] as unknown as { id: string; slug: string; title: string; status: string }) ?? null;
  },

  async getLinkedProducts(articleId: string) {
    const rs = await db().execute({
      sql: `SELECT p.slug, p.name, v.current_score
            FROM article_products ap
            JOIN products p ON p.id = ap.product_id
            LEFT JOIN v_products_public v ON v.id = p.id
            WHERE ap.article_id = ?`,
      args: [articleId],
    });
    return rs.rows;
  },
};
