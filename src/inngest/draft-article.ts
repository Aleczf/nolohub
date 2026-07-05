/**
 * AG-2 · draft-article.ts — Funzione durevole su `journal/draft.requested`.
 *
 * Adattato da nolohub-ag2/src/inngest/draft-article.ts (cowork) ai firmatari
 * REALI dell'harness e del data layer v2 integrati in questo branch —
 * esattamente i "punti di allineamento" che README-ag2.md segnalava come
 * da verificare in fase di integrazione:
 *
 *   - harness/models.ts esporta `runWithFailover` + `CriticalTierFailure`,
 *     non un `criticalGenerate` già pronto: il generatore critical per AG-2
 *     (con lo schema Zod di DraftOutputSchema) è composto qui, l'unico file
 *     con potere di I/O completo.
 *   - harness/observability.ts:`observed(meta, input, fn)` ha 3 argomenti
 *     (non 2) e richiede `meta.action`.
 *   - data/journal.ts espone `getArticleByNotionPageId` (alias con `title`
 *     aggiunto in questo branch) invece di un `getArticleByNotionPageId`
 *     preesistente con firma diversa.
 *   - `agentJournal.appendDraftRevision` ritorna l'id della revisione
 *     (stringa), non `{ revisionNumber }`: il numero ordinale per lo
 *     specchio Notion è calcolato qui con una query di conteggio.
 *   - `readRepo.getPublicProductsBySlugs` è stato aggiunto in questo branch
 *     a src/data/repository.ts (non esisteva nel layer v2 originale).
 *
 * Ordine degli step — Turso prima, Notion dopo: la revisione col suo audit
 * è la verità; lo specchio è una proiezione idempotente che può ritentare
 * da sola.
 *
 * Evento (emesso da n8n su status Notion → «Bozza richiesta»):
 *   { name: "journal/draft.requested", data: { notion_page_id: string } }
 */

import { Agent } from '@mastra/core/agent';
import { NonRetriableError } from 'inngest';
import { inngest } from './client';
import { db } from '../data/client';
import { agentJournal, readJournal } from '../data/journal';
import { readRepo } from '../data/repository';
import { runWithFailover } from '../agents/harness/models';
import { observed } from '../agents/harness/observability';
import {
  generateDraft,
  claimsToVerify,
  DraftValidationError,
  DraftOutputSchema,
  type DraftBrief,
  type CriticalGenerator,
} from '../agents/ag2-journal/draft';
import {
  assertLastEditorIsHuman,
  readBrief,
  mirrorDraftToNotion,
  setStatusBozzaPronta,
} from '../agents/ag2-journal/notion-mirror';

const AGENT = 'ag2-journal';
const ACTOR = `agent:${AGENT}` as const;
const MIN_BRIEF_CHARS = 120; // sotto, non è un brief: è un titolo ripetuto

/**
 * Generatore critical iniettato in generateDraft(): un candidato solo
 * (tier critical), osservato, con output vincolato allo schema di AG-2.
 * La voce non ha un vice — CriticalTierFailure propaga ai retry Inngest.
 */
function makeCriticalGenerator(runId: string | undefined): CriticalGenerator {
  return (args) =>
    observed(
      { runId, agent: AGENT, tier: 'critical', action: 'journal.draft' },
      { promptChars: args.prompt.length },
      async () => {
        let modelLabel = '';
        const result = await runWithFailover('critical', async (model, label) => {
          modelLabel = label;
          const agent = new Agent({
            name: 'ag2-draft-generator',
            instructions: args.system,
            model,
          });
          const res = await agent.generate([{ role: 'user', content: args.prompt }], {
            output: DraftOutputSchema,
          });
          return res.object;
        });
        return { result, modelLabel };
      },
    );
}

export const draftArticle = inngest.createFunction(
  { id: 'ag2-draft-article', retries: 2 },
  { event: 'journal/draft.requested' },
  async ({ event, step, runId }) => {
    const pageId: string | undefined = (event.data as { notion_page_id?: string } | undefined)
      ?.notion_page_id;
    if (!pageId) throw new NonRetriableError('journal/draft.requested senza notion_page_id.');

    // 1 · L'articolo deve esistere in Turso, in draft, creato da un umano.
    const article = await step.run('load-article', async () => {
      const a = await readJournal.getArticleByNotionPageId(pageId);
      if (!a) {
        throw new NonRetriableError(
          `Nessun articolo con notion_page_id ${pageId}: l'articolo nasce da editorJournal.createArticle, non da AG-2.`,
        );
      }
      if (a.status !== 'draft') {
        throw new NonRetriableError(
          `STOP-ON-DOUBT [journal:${a.slug}]: articolo in status «${a.status}», le bozze agentiche si appendono solo in draft.`,
        );
      }
      return a;
    });

    // 2 · Identità + brief. Brief vuoto = run fallito.
    const briefText = await step.run('read-brief', async () => {
      await assertLastEditorIsHuman(pageId);
      const brief = await readBrief(pageId);
      if (brief.length < MIN_BRIEF_CHARS) {
        throw new NonRetriableError(
          `STOP-ON-DOUBT [journal:${article.slug}]: brief assente o insufficiente (${brief.length} caratteri). AG-2 non inventa tema, angolo o tesi.`,
        );
      }
      return brief;
    });

    // 3 · Contesto prodotti citabili: direttiva opzionale `prodotti: slug-a, slug-b`.
    const products = await step.run('gather-product-context', async () => {
      const m = briefText.match(/^prodotti:\s*(.+)$/imu);
      if (!m) return [];
      const slugs = m[1].split(',').map((s) => s.trim()).filter(Boolean);
      const found = await readRepo.getPublicProductsBySlugs(slugs);
      const missing = slugs.filter((s) => !found.some((p) => p.slug === s));
      if (missing.length) {
        throw new NonRetriableError(
          `STOP-ON-DOUBT [journal:${article.slug}]: prodotti non pubblicati o inesistenti nel brief: ${missing.join(', ')}.`,
        );
      }
      return found;
    });

    // 4 · Generazione, tier critical. Validazione (voce, score, confidence)
    //     dentro generateDraft; una DraftValidationError è definitiva.
    const draft = await step.run('generate-draft', async () => {
      const brief: DraftBrief = {
        articleSlug: article.slug,
        title: article.title,
        briefText,
        products,
      };
      try {
        return await generateDraft(brief, makeCriticalGenerator(runId));
      } catch (e) {
        if (e instanceof DraftValidationError) throw new NonRetriableError(e.message);
        throw e; // CriticalTierFailure e errori di rete: ai retry di Inngest
      }
    });

    // 5 · La verità prima: revisione append-only in Turso, con audit.
    //     Nessun percorso di publish esiste in agentJournal — per costruzione.
    const revisionNumber = await step.run('count-revisions', async () => {
      const rs = await db().execute({
        sql: 'SELECT COUNT(*) AS n FROM article_revisions WHERE article_id = ?',
        args: [article.id],
      });
      return Number((rs.rows[0] as unknown as { n: number | string }).n) + 1;
    });

    await step.run('append-revision', () =>
      agentJournal.appendDraftRevision(
        {
          article_id: article.id,
          body_md: draft.body_markdown,
          note: `AG-2 rev ${revisionNumber}`,
        },
        ACTOR,
        runId,
      ),
    );

    // 6 · Lo specchio: sezione append-only nella pagina, «Da verificare» in testa.
    await step.run('mirror-to-notion', () =>
      mirrorDraftToNotion({
        pageId,
        revisionNumber,
        standfirst: draft.standfirst,
        bodyMarkdown: draft.body_markdown,
        titleAlternatives: draft.title_alternatives,
        toVerify: claimsToVerify(draft),
      }),
    );

    // 7 · Status «Bozza pronta»: il segnale torna alla superficie HITL.
    await step.run('set-status', () => setStatusBozzaPronta(pageId));

    return {
      article: article.slug,
      revision: revisionNumber,
      daVerificare: claimsToVerify(draft).length,
    };
  },
);
