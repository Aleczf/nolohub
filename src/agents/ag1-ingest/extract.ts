/**
 * Nolo Hub — src/agents/ag1-ingest/extract.ts
 *
 * AG-1: da testo sorgente a proposta di scheda strutturata.
 *
 * Least-privilege a livello di IMPORT: questo modulo (e tutta la cartella
 * ag1-ingest) importa solo l'harness. La scrittura passa da agentRepo
 * nella funzione Inngest — agentJournal ed editorRepo non sono
 * raggiungibili da qui nemmeno volendo.
 *
 * Failure mode da presidiare: l'ALLUCINAZIONE, non la capacità di scrittura.
 * Quindi: output vincolato a schema Zod; ogni dato sensibile esige evidenza
 * testuale; incertezza dichiarata, non risolta a fantasia (stop-on-doubt
 * applicato a valle, in validateExtraction).
 */

import { z } from 'zod';
import { Agent } from '@mastra/core/agent';
import { runWithFailover, type Tier } from '../harness/models';
import { observed } from '../harness/observability';

// Enum replicati dalla tassonomia (il modulo agenti non importa src/data:
// la parità resta garantita dal test SQL<->TS sul lato dati).
const CATEGORIES = ['vino_dealcolato','spumante_dealcolato','birra','spirit','aperitivo','proxy','kombucha','kefir_acqua','fermentato_altro','infuso_botanico','succo_metodo','rtd'] as const;
const ORIGIN_TYPES = ['dealcolato','fermentato_nativo','infuso','miscelato'] as const;
const FORMATS = ['bottiglia','lattina','bag_in_box','fusto'] as const;

export const Extraction = z.object({
  producer: z.object({
    name: z.string().min(1),
    country: z.string().length(2).default('IT'),
    region: z.string().optional(),
    website: z.string().url().optional(),
  }),
  product: z.object({
    name: z.string().min(1),
    vintage_batch: z.string().optional(),
    category: z.enum(CATEGORIES),
    origin_type: z.enum(ORIGIN_TYPES),
    format: z.enum(FORMATS),
    volume_ml: z.number().int().positive(),
    abv_percent: z.number().min(0).max(8),
    sugar_g_l: z.number().min(0).optional(),
    price_indicative_eur: z.number().positive().optional(),
  }),
  /** Citazione testuale dalla fonte per ogni dato sensibile estratto. */
  evidence: z.object({
    abv: z.string().min(3),
    volume: z.string().min(2).optional(),
    price: z.string().min(2).optional(),
  }),
  /** 0–1: quanto l'estrazione è sostenuta dal testo, non dall'intuito. */
  confidence: z.number().min(0).max(1),
  /** Ogni dubbio dichiarato qui invece che risolto a fantasia. */
  uncertainties: z.array(z.string()).default([]),
});
export type Extraction = z.infer<typeof Extraction>;

const INSTRUCTIONS = `Sei l'estrattore dati di una testata editoriale sul beverage no/low alcohol.
Ricevi il testo di una pagina (scheda produttore, e-commerce, comunicato) e ne estrai UNA scheda prodotto.

Regole non negoziabili:
1. Estrai SOLO ciò che il testo afferma. Nessuna deduzione da conoscenza generale.
2. Per abv_percent è OBBLIGATORIA una citazione testuale in evidence.abv. Se la gradazione non è scritta nel testo, non inventarla: dichiara l'assenza in uncertainties e abbassa confidence.
3. Se un campo obbligatorio non è determinabile dal testo, scegli il valore più difendibile E dichiaralo in uncertainties.
4. category/origin_type: un vino o spumante dealcolato ha origin_type "dealcolato"; kombucha e kefir sono "fermentato_nativo"; un blend di basi analcoliche è "miscelato".
5. Non esprimere MAI giudizi di qualità, punteggi o valutazioni: non è il tuo compito e il sistema li rifiuta.
6. confidence riflette il sostegno testuale complessivo: 1.0 = ogni campo citabile; sotto 0.75 l'ingest verrà fermato per revisione umana.`;

export async function extractProduct(
  sourceText: string,
  sourceUrl: string,
  runId?: string,
  tier: Tier = 'medium',
): Promise<Extraction> {
  return observed(
    { runId, agent: 'AG-1', tier, action: 'product.extract' },
    { sourceUrl, chars: sourceText.length },
    async () => {
      let modelLabel = '';
      const result = await runWithFailover(tier, async (model, label) => {
        modelLabel = label;
        const agent = new Agent({
          name: 'ag1-ingest-extractor',
          instructions: INSTRUCTIONS,
          model,
        });
        const res = await agent.generate(
          [{ role: 'user', content: `FONTE: ${sourceUrl}\n\nTESTO:\n${sourceText.slice(0, 24_000)}` }],
          { output: Extraction },
        );
        return Extraction.parse(res.object);
      });
      return { result, modelLabel };
    },
  );
}

/**
 * Stop-on-doubt, reso deterministico. Un run fermato qui non è un fallimento:
 * è il sistema che preferisce una coda di revisione a una riga inquinata.
 */
export function validateExtraction(x: Extraction): { ok: true } | { ok: false; reason: string } {
  if (x.confidence < 0.75) {
    return { ok: false, reason: `confidence ${x.confidence} sotto soglia 0.75. Dubbi: ${x.uncertainties.join(' | ') || 'non dichiarati'}` };
  }
  const abvInEvidence = /\d/.test(x.evidence.abv);
  if (!abvInEvidence) {
    return { ok: false, reason: `evidenza ABV senza cifre ("${x.evidence.abv}"): probabile assenza del dato nella fonte.` };
  }
  const critical = x.uncertainties.filter((u) => /abv|gradaz|categoria|origin/i.test(u));
  if (critical.length > 0) {
    return { ok: false, reason: `incertezze su campi critici: ${critical.join(' | ')}` };
  }
  return { ok: true };
}
