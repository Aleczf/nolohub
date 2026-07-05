/**
 * Nolo Hub — src/inngest/functions.ts
 *
 * Le funzioni durevoli del raccordo. Ogni step è ripetibile e ripristinabile:
 * se il run cade a metà, Inngest riparte dallo step fallito (il «tasto
 * salva-partita»), senza rifare fetch o riscrivere righe già scritte.
 *
 * Flusso completo:
 *   Notion (Alessandro crea pagina, status "In lavorazione")
 *     -> n8n -> evento notion/article.created -> [articleCreated]
 *        crea l'articolo in Turso (origine umana, verificata su Notion)
 *   ... AG-2 appende bozze (tranche Mastra) ...
 *   Notion (Alessandro rifinisce il testo, status "Approvato")
 *     -> n8n -> evento notion/article.approved -> [articleApproved]
 *        legge il testo finale da Notion (identità verificata)
 *        -> revisione 'human:alessandro' -> approveAndPublish
 *        -> Vercel Deploy Hook (rebuild statico)
 */

import { inngest } from './client';
import { fetchArticlePage, fetchPageHeader } from './notion';
import { editorJournal, readJournal } from '../data/journal';

const ACTOR = 'human:alessandro' as const;

async function triggerDeploy(): Promise<string> {
  const url = process.env.VERCEL_DEPLOY_HOOK_URL;
  if (!url) return 'deploy hook non configurato: rebuild manuale necessario';
  const res = await fetch(url, { method: 'POST' });
  if (!res.ok) throw new Error(`Deploy hook fallito: HTTP ${res.status}`);
  return 'rebuild avviato';
}

export const articleCreated = inngest.createFunction(
  { id: 'article-created', retries: 3 },
  { event: 'notion/article.created' },
  async ({ event, step }) => {
    const pageId = event.data.notion_page_id;

    const existing = await step.run('lookup', () => readJournal.getByNotionPage(pageId));
    if (existing) return { skipped: true, article_id: existing.id }; // idempotenza

    // In creazione basta la testata: il corpo arriverà (bozze AG-2 + rifinitura).
    const page = await step.run('fetch-notion-header', () => fetchPageHeader(pageId));

    const articleId = await step.run('create-article', () =>
      editorJournal.createArticle(
        {
          slug: page.slug,
          title: page.title,
          standfirst: page.standfirst,
          disclosure: page.disclosure,
          sponsor: page.sponsor,
          notion_page_id: pageId,
        },
        ACTOR,
      ),
    );
    return { article_id: articleId };
  },
);

export const articleApproved = inngest.createFunction(
  { id: 'article-approved', retries: 3 },
  { event: 'notion/article.approved' },
  async ({ event, step }) => {
    const pageId = event.data.notion_page_id;

    const article = await step.run('lookup', () => readJournal.getByNotionPage(pageId));
    if (!article) {
      throw new Error(
        `Nessun articolo Turso per la pagina Notion ${pageId}: ` +
          `l'evento article.created non è mai arrivato o è fallito.`,
      );
    }
    if (article.status === 'published') return { skipped: true }; // idempotenza

    // Il testo finale è quello che Alessandro ha rifinito in Notion,
    // con identità verificata e hard-fail sui blocchi non convertibili.
    const page = await step.run('fetch-final-text', () => fetchArticlePage(pageId));

    const revisionId = await step.run('append-human-revision', () =>
      editorJournal.appendRevision(
        {
          article_id: article.id,
          body_md: page.bodyMd,
          note: `testo finale da Notion ${pageId} (approvazione)`,
        },
        ACTOR,
      ),
    );

    await step.run('approve-and-publish', () =>
      editorJournal.approveAndPublish(article.id, revisionId, ACTOR),
    );

    const deploy = await step.run('deploy', triggerDeploy);
    return { article_id: article.id, revision_id: revisionId, deploy };
  },
);

export const functions = [articleCreated, articleApproved];
