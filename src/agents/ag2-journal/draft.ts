/**
 * AG-2 · draft.ts — Generazione della prima stesura.
 *
 * Modulo puro: il generatore (harness, tier critical) viene INIETTATO dal
 * chiamante. AG-2 non importa il repository, non importa Notion, non importa
 * nemmeno l'harness: riceve una funzione. Il potere è l'import — qui gli
 * import sono zero, tranne Zod e la voce.
 *
 * Policy di fallimento (asimmetrica, deliberata):
 *   - violazione voce o score      → UN passaggio correttivo, poi DraftValidationError
 *   - confidence < 0.75            → DraftValidationError (rischio flattening)
 *   - claim senza fonte            → NON fallisce: finisce nella lista "da verificare"
 *                                    che lo specchio Notion mette davanti agli occhi
 *                                    dell'editore. La bozza è input a un umano;
 *                                    l'incertezza fattuale è materiale di triage,
 *                                    non un errore del sistema.
 */

import { z } from "zod";
import {
  VOICE_CARD,
  assertVoiceCompliance,
  assertNoUnverifiedScores,
  type VoiceViolation,
} from "./voice";

// ---------------------------------------------------------------------------
// Schema di output — il contratto col modello
// ---------------------------------------------------------------------------

export const DraftOutputSchema = z
  .object({
    standfirst: z.string().min(40).max(300),
    body_markdown: z.string().min(400),
    /** Proposte, mai sostituzioni: il titolo resta una decisione umana. */
    title_alternatives: z.array(z.string().min(5).max(120)).max(3),
    claims: z
      .array(
        z.object({
          statement: z.string().min(5),
          source_url: z.string().url().nullable(),
        }),
      )
      .max(40),
    cited_scores: z
      .array(
        z.object({
          product_slug: z.string().regex(/^[a-z0-9-]+$/),
          score: z.number().int().min(60).max(100),
        }),
      )
      .max(20),
    confidence: z.number().min(0).max(1),
    uncertainties: z.array(z.string()).max(20),
  })
  .strict();

export type DraftOutput = z.infer<typeof DraftOutputSchema>;

const CONFIDENCE_FLOOR = 0.75;
const MAX_CORRECTIVE_PASSES = 1;

// ---------------------------------------------------------------------------
// Contesto e prompt
// ---------------------------------------------------------------------------

/** Scheda-contesto di un prodotto citabile, già verificata a monte dal chiamante
 *  contro le viste pubbliche. È l'UNICA via per cui uno score entra nel prompt. */
export interface ProductContext {
  slug: string;
  name: string;
  producer: string;
  category: string;
  abv: string;
  /** Score corrente pubblicato, se esiste. */
  published_score: number | null;
}

export interface DraftBrief {
  articleSlug: string;
  title: string;
  /** Il brief scritto da Alessandro nella pagina Notion. Mai vuoto: il gate
   *  sta nel chiamante, prima ancora di arrivare qui. */
  briefText: string;
  products: ProductContext[];
}

export function buildPrompt(brief: DraftBrief): string {
  const products =
    brief.products.length === 0
      ? "Nessun prodotto fornito: non citare punteggi di alcun prodotto."
      : brief.products
          .map(
            (p) =>
              `- ${p.name} (${p.producer}) · slug: ${p.slug} · ${p.category} · ABV ${p.abv} · ` +
              (p.published_score !== null
                ? `score pubblicato: ${p.published_score}`
                : "NESSUNO score pubblicato: non citarne"),
          )
          .join("\n");

  return [
    `ARTICOLO: «${brief.title}» (slug: ${brief.articleSlug})`,
    ``,
    `BRIEF DELL'AUTORE (tema, angolo e tesi — non allargare, non sostituire):`,
    brief.briefText.trim(),
    ``,
    `PRODOTTI CITABILI (unica fonte ammessa per i punteggi):`,
    products,
    ``,
    `Produci la prima stesura secondo il contratto di voce e lo schema richiesto.`,
  ].join("\n");
}

// ---------------------------------------------------------------------------
// Generazione con passaggio correttivo unico
// ---------------------------------------------------------------------------

/** Firma del generatore critical iniettato dal chiamante (harness/models.ts,
 *  avvolto in observed()). Deve restituire l'oggetto già parsato o il testo
 *  JSON grezzo; qui viene comunque ripassato dallo schema. */
export type CriticalGenerator = (args: {
  system: string;
  prompt: string;
}) => Promise<unknown>;

export class DraftValidationError extends Error {
  constructor(articleSlug: string, reason: string) {
    super(`STOP-ON-DOUBT [journal:${articleSlug}]: ${reason}`);
    this.name = "DraftValidationError";
  }
}

function formatViolations(v: VoiceViolation[]): string {
  return v.map((x) => `${x.rule} → ${x.detail}`).join("; ");
}

function parseOutput(raw: unknown): DraftOutput {
  const obj =
    typeof raw === "string"
      ? JSON.parse(raw.replace(/^```json\s*/u, "").replace(/```\s*$/u, ""))
      : raw;
  return DraftOutputSchema.parse(obj);
}

/**
 * Genera la bozza e la valida. Una violazione di voce concede un solo
 * passaggio correttivo (le violazioni tornano al modello come feedback);
 * la seconda ferma il run. Score e confidence non concedono nulla.
 */
export async function generateDraft(
  brief: DraftBrief,
  generate: CriticalGenerator,
): Promise<DraftOutput> {
  const verifiedScores = new Map<string, number>(
    brief.products
      .filter((p) => p.published_score !== null)
      .map((p) => [p.slug, p.published_score as number]),
  );

  let prompt = buildPrompt(brief);

  for (let pass = 0; ; pass++) {
    const draft = parseOutput(await generate({ system: VOICE_CARD, prompt }));

    if (draft.confidence < CONFIDENCE_FLOOR)
      throw new DraftValidationError(
        brief.articleSlug,
        `confidence ${draft.confidence} sotto soglia ${CONFIDENCE_FLOOR}` +
          (draft.uncertainties.length
            ? ` — incertezze dichiarate: ${draft.uncertainties.join("; ")}`
            : ""),
      );

    // Invariante score in prosa: nessuna tolleranza, nessun passaggio correttivo.
    // Uno score inventato non è un errore di stile: è il contratto rotto.
    try {
      assertNoUnverifiedScores(draft, verifiedScores);
    } catch (e) {
      throw new DraftValidationError(brief.articleSlug, (e as Error).message);
    }

    const violations = assertVoiceCompliance(draft);
    if (violations.length === 0) return draft;

    if (pass >= MAX_CORRECTIVE_PASSES)
      throw new DraftValidationError(
        brief.articleSlug,
        `contratto di voce violato dopo passaggio correttivo — ${formatViolations(violations)}`,
      );

    prompt =
      buildPrompt(brief) +
      `\n\nLA STESURA PRECEDENTE VIOLAVA IL CONTRATTO DI VOCE. Correggi e rigenera per intero.` +
      `\nViolazioni rilevate:\n` +
      violations.map((x) => `- ${x.rule}: ${x.detail}`).join("\n");
  }
}

/** Claim senza fonte: la lista che lo specchio Notion mette in testa alla bozza. */
export function claimsToVerify(draft: DraftOutput): string[] {
  return draft.claims
    .filter((c) => c.source_url === null)
    .map((c) => c.statement)
    .concat(draft.uncertainties);
}
