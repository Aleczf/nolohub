/**
 * FC · verify.ts — Fact-check con verdetto ancorato alla fonte.
 *
 * Il fact-checker che inventa la conferma è peggio del claim sbagliato: dà
 * falsa sicurezza dove serviva un dubbio. Per questo un verdetto 'confermata'
 * o 'smentita' vale SOLO se la citazione a supporto compare LETTERALMENTE nel
 * testo scaricato dalla fonte. Altrimenti degrada d'ufficio a
 * 'verifica inattendibile' — è l'anti-allucinazione della verifica stessa,
 * l'equivalente di stop-on-doubt applicato al giudizio di verità.
 *
 * Zero potere di scrittura: questo agente non importa NULLA dal repository.
 * Legge testo, verifica, produce un rapporto. È il grafo di import più povero
 * del sistema — deliberato.
 *
 * Modulo puro: fetch e generatore vengono iniettati dalla funzione Inngest.
 *
 * Copiato verbatim da nolohub-tranche3/src/agents/fc-factcheck/verify.ts
 * (cowork) — modulo puro, zero dipendenze dal repo, nessun adattamento
 * necessario.
 */

import { z } from "zod";

// ---------------------------------------------------------------------------
// Estrazione dei claim dal testo corrente (la riscrittura di Alessandro)
// ---------------------------------------------------------------------------

export const ClaimsExtractionSchema = z
  .object({
    claims: z
      .array(
        z.object({
          statement: z.string().min(5),
          /** URL della fonte se il testo la cita o la implica; null altrimenti.
           *  I claim senza fonte NON si cercano sul web (non c'è infra di
           *  search nello stack): finiscono in «verifica manuale». */
          source_url: z.string().url().nullable(),
          kind: z.enum(["statistica", "data", "citazione", "gradazione", "fatto"]),
        }),
      )
      .max(60),
  })
  .strict();

export type ExtractedClaim = z.infer<typeof ClaimsExtractionSchema>["claims"][number];

// ---------------------------------------------------------------------------
// Verifica di un singolo claim contro il testo di una fonte
// ---------------------------------------------------------------------------

export const ClaimVerdictSchema = z
  .object({
    verdict: z.enum(["confermata", "smentita", "verifica inattendibile"]),
    /** Frammento LETTERALE della fonte che sostiene il verdetto. Vuoto solo
     *  quando 'verifica inattendibile'. Max 12 parole: si cita per ancorare,
     *  non per riprodurre. */
    supporting_quote: z.string(),
    note: z.string().max(300),
  })
  .strict();

export type ClaimVerdict = z.infer<typeof ClaimVerdictSchema>;

export type Verdict = "confermata" | "smentita" | "verifica inattendibile" | "verifica manuale";

export interface VerifiedClaim {
  statement: string;
  kind: string;
  source_url: string | null;
  verdict: Verdict;
  supporting_quote: string | null;
  note: string;
}

const MAX_QUOTE_WORDS = 12;

/** Normalizzazione per il confronto letterale: spazi, virgolette e trattini
 *  tipografici collassati. Non tocca le cifre — un fact-check che "normalizza"
 *  i numeri non verifica niente. */
export function normalizeForMatch(s: string): string {
  return s
    .toLowerCase()
    .replace(/[«»"“”‘’']/gu, '"')
    .replace(/[—–-]/gu, "-")
    .replace(/\s+/gu, " ")
    .trim();
}

/**
 * La guardia: il verdetto del modello vale solo se ancorato. Se il modello dice
 * 'confermata'/'smentita' ma la citazione non è breve o non compare davvero nel
 * testo della fonte, il verdetto degrada a 'verifica inattendibile'. Il modello
 * propone; la presenza letterale della citazione dispone.
 */
export function anchorVerdict(
  raw: ClaimVerdict,
  sourceText: string,
): { verdict: "confermata" | "smentita" | "verifica inattendibile"; quote: string | null; note: string } {
  if (raw.verdict === "verifica inattendibile")
    return { verdict: "verifica inattendibile", quote: null, note: raw.note };

  const quote = raw.supporting_quote.trim();
  const words = quote.split(/\s+/u).filter(Boolean);

  if (words.length === 0)
    return {
      verdict: "verifica inattendibile",
      quote: null,
      note: `verdetto «${raw.verdict}» senza citazione a supporto → declassato`,
    };

  if (words.length > MAX_QUOTE_WORDS)
    return {
      verdict: "verifica inattendibile",
      quote: null,
      note: `citazione oltre ${MAX_QUOTE_WORDS} parole (${words.length}) → declassato`,
    };

  if (!normalizeForMatch(sourceText).includes(normalizeForMatch(quote)))
    return {
      verdict: "verifica inattendibile",
      quote: null,
      note: `citazione non presente nel testo della fonte → declassato (il verdetto «${raw.verdict}» non è ancorato)`,
    };

  return { verdict: raw.verdict, quote, note: raw.note };
}

// ---------------------------------------------------------------------------
// Prompt di sistema
// ---------------------------------------------------------------------------

export const CLAIMS_EXTRACTION_SYSTEM = `Estrai le affermazioni fattuali VERIFICABILI da un articolo editoriale. Rispondi SOLO con l'oggetto JSON dello schema richiesto.

Un'affermazione verificabile è una che può essere vera o falsa rispetto a una fonte esterna: dati di mercato, date, gradazioni alcoliche, dichiarazioni attribuite, primati («primo in Italia»). NON sono claim: opinioni, giudizi di gusto, tesi interpretative, il punteggio di degustazione (è dato primario di Nolo Hub, non si verifica contro terzi).

Per ogni claim: statement (la frase, sintetica); source_url (l'URL se l'articolo cita o rimanda a una fonte, altrimenti null); kind.`;

export const CLAIM_VERIFICATION_SYSTEM = `Verifica UNA affermazione contro il testo di UNA fonte. Rispondi SOLO con l'oggetto JSON dello schema richiesto.

- verdict: 'confermata' se il testo della fonte sostiene l'affermazione; 'smentita' se la contraddice; 'verifica inattendibile' se il testo non permette di decidere.
- supporting_quote: se confermata o smentita, cita LETTERALMENTE dal testo della fonte il frammento che lo dimostra — massimo 12 parole, copiato esatto. Se inattendibile, stringa vuota.
- note: una riga di spiegazione.

Non dedurre, non integrare con ciò che sai: se la fonte non lo dice, è inattendibile. Una citazione inventata o parafrasata è un errore grave — deve essere copiata parola per parola dal testo fornito.`;
