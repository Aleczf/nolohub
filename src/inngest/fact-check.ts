/**
 * FC · fact-check.ts — Funzione durevole su `journal/factcheck.requested`.
 *
 * Il punto di composizione dell'agente più povero del sistema: legge testo da
 * Notion, verifica claim contro le loro fonti, specchia un rapporto. NON importa
 * NULLA dal repository — non ha, né deve avere, alcun percorso di scrittura sui
 * dati. La sua unica «scrittura» è un rapporto in Notion, che è testo per un
 * umano, non stato del sistema.
 *
 * Verifica il TESTO CORRENTE della pagina (la riscrittura di Alessandro), non
 * la bozza AG-2: il fact-check utile è su ciò che sta per essere pubblicato.
 *
 * Tier: medium (il fact-check non è voce → failover cross-provider ammesso).
 * I claim senza URL non si cercano sul web: vanno in «verifica manuale».
 *
 * Adattato da nolohub-tranche3/src/inngest/fact-check.ts (cowork) ai firmatari
 * REALI dell'harness, esattamente come già fatto per draft-article.ts:
 *   - harness/models.ts espone `runWithFailover(tier, fn)`, non un
 *     `mediumGenerate` già pronto: entrambe le chiamate modello (estrazione
 *     claim e verifica per-claim) sono composte qui con `Agent` + output
 *     zod-vincolato, stessa forma di ag1-ingest/extract.ts e draft-article.ts.
 *   - `observed(meta, input, fn)` ha 3 argomenti e richiede `meta.action`.
 *   - non esiste un `fetchSourceText` condiviso in `agents/ag1-ingest/fetch`:
 *     ogni modulo Inngest duplica localmente il proprio fetch text-first
 *     (stesso pattern di ingest-product.ts e watch-prices.ts); qui ritorna
 *     una stringa, non `{ text }`.
 */

import { Agent } from '@mastra/core/agent';
import { NonRetriableError } from 'inngest';
import { inngest } from './client';
import { runWithFailover } from '../agents/harness/models';
import { observed } from '../agents/harness/observability';
import {
  ClaimsExtractionSchema,
  ClaimVerdictSchema,
  anchorVerdict,
  CLAIMS_EXTRACTION_SYSTEM,
  CLAIM_VERIFICATION_SYSTEM,
  type ExtractedClaim,
  type VerifiedClaim,
} from '../agents/fc-factcheck/verify';
import {
  assertLastEditorIsHuman,
  readCurrentText,
  mirrorReportToNotion,
  setStatusFactCheckPronto,
  type ReportEntry,
} from '../agents/fc-factcheck/report-mirror';

const AGENT = 'fc-factcheck';
const MIN_TEXT_CHARS = 200;
const MAX_SOURCES = 20; // un fetch per fonte distinta; oltre, il rapporto è già abbastanza

/** Fetch minimale text-first, stesso approccio di ingest-product.ts e
 *  watch-prices.ts: nessun modulo condiviso, ogni funzione Inngest duplica
 *  questo helper localmente. */
async function fetchSourceText(url: string): Promise<string> {
  const res = await fetch(url, { headers: { accept: 'text/html' } });
  if (!res.ok) throw new Error(`Fonte non raggiungibile: HTTP ${res.status}`);
  const html = await res.text();
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Chiamata modello tier medium, forma comune a entrambi gli usi di questo
 *  file: Agent + output zod-vincolato + observed a 3 argomenti. */
async function generateStructured<T>(
  action: string,
  system: string,
  prompt: string,
  schema: { parse: (v: unknown) => T },
  runId: string | undefined,
): Promise<T> {
  return observed(
    { runId, agent: AGENT, tier: 'medium', action },
    { promptChars: prompt.length },
    async () => {
      let modelLabel = '';
      const result = await runWithFailover('medium', async (model, label) => {
        modelLabel = label;
        const agent = new Agent({ name: `${AGENT}-${action}`, instructions: system, model });
        const res = await agent.generate([{ role: 'user', content: prompt }], { output: schema as never });
        return schema.parse(res.object);
      });
      return { result, modelLabel };
    },
  );
}

export const factCheck = inngest.createFunction(
  { id: 'fc-fact-check', retries: 2, concurrency: { limit: 2 } },
  { event: 'journal/factcheck.requested' },
  async ({ event, step, runId }) => {
    const pageId: string | undefined = event.data?.notion_page_id;
    if (!pageId) throw new NonRetriableError('journal/factcheck.requested senza notion_page_id.');
    const runNumber: number = event.data?.run_number ?? 1;

    // 1 · Identità + testo corrente. Fact-check su testo di ignota provenienza
    //     non ha senso: la disciplina d'identità è la stessa di articleApproved.
    const text = await step.run('read-current-text', async () => {
      await assertLastEditorIsHuman(pageId);
      const t = await readCurrentText(pageId);
      if (t.length < MIN_TEXT_CHARS)
        throw new NonRetriableError(
          `Testo insufficiente per il fact-check (${t.length} caratteri): niente da verificare.`,
        );
      return t;
    });

    // 2 · Estrazione claim (medium). Nessun claim = rapporto vuoto ma valido:
    //     un articolo di sola opinione non ha nulla da verificare, ed è un esito.
    const claims = await step.run('extract-claims', async () => {
      const parsed = await generateStructured(
        'factcheck.extract',
        CLAIMS_EXTRACTION_SYSTEM,
        text,
        ClaimsExtractionSchema,
        runId,
      );
      return parsed.claims;
    });

    if (claims.length === 0) {
      await step.run('mirror-empty', () =>
        mirrorReportToNotion({ pageId, runNumber, entries: [] }),
      );
      await step.run('set-status', () => setStatusFactCheckPronto(pageId));
      return { verificati: 0, manuali: 0, smentite: 0 };
    }

    // 3 · Fetch delle fonti distinte, una volta ciascuna. I claim senza URL
    //     non si cercano: la ricerca web non è nello stack, e non la si aggiunge
    //     di straforo qui. Vanno diretti in «verifica manuale».
    const withUrl = claims.filter((c: ExtractedClaim) => c.source_url !== null);
    const sourceUrls = [...new Set(withUrl.map((c) => c.source_url as string))].slice(0, MAX_SOURCES);

    const sources = await step.run('fetch-sources', async () => {
      const out: Record<string, string | null> = {};
      for (const url of sourceUrls) {
        try {
          out[url] = await fetchSourceText(url);
        } catch {
          out[url] = null; // fonte irraggiungibile → claim declassato a inattendibile
        }
      }
      return out;
    });

    // 4 · Verifica claim per claim, con la guardia di ancoraggio. Un solo step
    //     per claim: idempotenza per costruzione se Inngest ritenta.
    const entries: ReportEntry[] = [];
    for (let i = 0; i < claims.length; i++) {
      const c = claims[i];
      const entry = await step.run(`verify-${i}`, async (): Promise<ReportEntry> => {
        if (c.source_url === null)
          return {
            statement: c.statement,
            kind: c.kind,
            verdict: 'verifica manuale',
            supporting_quote: null,
            source_url: null,
            note: 'nessuna fonte citata nel testo — verifica a mano',
          };

        const sourceText = sources[c.source_url];
        if (!sourceText)
          return {
            statement: c.statement,
            kind: c.kind,
            verdict: 'verifica inattendibile',
            supporting_quote: null,
            source_url: c.source_url,
            note: 'fonte irraggiungibile al momento del run',
          };

        const parsed = await generateStructured(
          'factcheck.verify',
          CLAIM_VERIFICATION_SYSTEM,
          `AFFERMAZIONE: ${c.statement}\n\nTESTO DELLA FONTE:\n${sourceText.slice(0, 12_000)}`,
          ClaimVerdictSchema,
          runId,
        );

        // La guardia: il verdetto vale solo se la citazione è nella fonte.
        const anchored = anchorVerdict(parsed, sourceText);
        return {
          statement: c.statement,
          kind: c.kind,
          verdict: anchored.verdict,
          supporting_quote: anchored.quote,
          source_url: c.source_url,
          note: anchored.note,
        };
      });
      entries.push(entry);
    }

    // 5 · Specchio del rapporto, ordinato per azione richiesta.
    await step.run('mirror-report', () => mirrorReportToNotion({ pageId, runNumber, entries }));
    await step.run('set-status', () => setStatusFactCheckPronto(pageId));

    const tally = (v: VerifiedClaim['verdict']) => entries.filter((e) => e.verdict === v).length;
    return {
      verificati: entries.length,
      smentite: tally('smentita'),
      manuali: tally('verifica manuale'),
      inattendibili: tally('verifica inattendibile'),
    };
  },
);
