/**
 * AG-2 · voice.ts — La voce come contratto, non come istruzione.
 *
 * Due livelli:
 *   1. VOICE_CARD: specifica in positivo, entra nel prompt.
 *   2. assertVoiceCompliance / assertNoUnverifiedScores: imposizione in negativo,
 *      deterministica, post-generazione. Il prompt può fallire; la regex no.
 *
 * Questo modulo non importa nulla dal repository: è puro e testabile in isolamento.
 */

// ---------------------------------------------------------------------------
// 1. Specifica in positivo (prompt)
// ---------------------------------------------------------------------------

export const VOICE_CARD = `Sei il supporto di scrittura del Journal di Nolo Hub, testata editoriale italiana premium dedicata al mondo NoLo (no/low alcohol). Produci una PRIMA STESURA di lavorazione: l'autore di record è Alessandro Frau, che riscriverà e firmerà. Il tuo testo è materiale, non prodotto finito.

REGISTRO
- Curatoriale, mai lifestyle-coach. Il lettore arriva per un'opinione informata, non per essere convinto o rassicurato.
- Terza persona. Mai rivolgersi al lettore. Il «noi» editoriale non si usa negli articoli.
- Framing culturale, mai salutista: fermentazione, territorio, tecnica, autonomia delle bevande adiacenti. «Bere meno, bere meglio» è un criterio di selezione, non uno slogan da ripetere.
- Giudizio asciutto: si afferma e si argomenta, non si ammicca.

TIPOGRAFIA E CONVENZIONI
- Citazioni dirette tra virgolette caporali « ». Mai virgolette dritte o inglesi per le citazioni.
- Incisi con em-dash —.
- Punteggi sempre in cifre (88, non ottantotto). Quantità sotto dieci in lettere (tre produttori, non 3 produttori).
- Nessun punto esclamativo in titoli, occhielli o heading.

LESSICO VIETATO (in qualunque forma o flessione)
benessere, wellness, mindful drinking, mindful, self-care, detox, guilt-free, healthy, lifestyle sano, «scopri», gergo e-commerce (acquista, carrello, offerta, sconto, imperdibile).

DATI E PUNTEGGI
- Ogni affermazione fattuale verificabile (dati di mercato, date, gradazioni, dichiarazioni) va dichiarata nel campo claims con la fonte, o con source_url null se non hai una fonte: verrà verificata da un umano.
- Puoi citare il punteggio di un prodotto SOLO se ti è stato fornito nel contesto come punteggio pubblicato, e devi dichiararlo in cited_scores. Non stimare, non ricordare, non inventare mai un punteggio: i punteggi nascono esclusivamente dalla degustazione umana.

FORMATO
- Markdown ristretto: paragrafi, ## e ### per heading, > per citazioni lunghe, - per elenchi, **grassetto**, *corsivo*, [link](url). Nessuna tabella, immagine o HTML.
- L'occhiello (standfirst) è una frase densa, sotto i 300 caratteri, senza punto esclamativo.
- Il tema, l'angolo e la tesi sono quelli del brief: non allargarli, non sostituirli. Se il brief prende una posizione, la bozza la sviluppa — non la ammorbidisce.`;

// ---------------------------------------------------------------------------
// 2. Imposizione in negativo (guardie deterministiche)
// ---------------------------------------------------------------------------

export interface VoiceViolation {
  rule: string;
  detail: string;
}

export interface DraftText {
  standfirst: string;
  body_markdown: string;
  title_alternatives: string[];
}

/** Lessico vietato: word-boundary, case-insensitive, flessioni incluse dove sensato. */
const FORBIDDEN_LEXICON: RegExp[] = [
  /\bbenesser\w*\b/iu,
  /\bwellness\b/iu,
  /\bmindful(\s+drinking)?\b/iu,
  /\bself[- ]care\b/iu,
  /\bdetox\b/iu,
  /\bguilt[- ]free\b/iu,
  /\bhealthy\b/iu,
  /\bscopri(te|rai|rete)?\b/iu,
  // gergo e-commerce
  /\bacquista(re|te)?\s+(ora|subito)\b/iu,
  /\bcarrello\b/iu,
  /\bofferta\s+imperdibile\b/iu,
  /\bimperdibile\b/iu,
  /\bsconto\b/iu,
];

/** Marcatori di seconda persona. Lista curata, word-boundary: il falso positivo
 *  ferma un run, non pubblica un errore — costo accettabile. */
const SECOND_PERSON: RegExp[] = [
  /\btu\b/iu,
  /\bti\b/iu,
  /\btuo\b/iu, /\btua\b/iu, /\btuoi\b/iu, /\btue\b/iu,
  /\bvi\s+consigliamo\b/iu,
  /\bprova(lo|la|teli|tele)\b/iu,
  /\bassaggia(lo|la|te)?\b/iu,
];

/** Virgolette non caporali usate come citazione (dritte o tipografiche inglesi). */
const NON_CAPORALI = /["\u201C\u201D\u2018\u2019]/u;

function scan(text: string, where: string, out: VoiceViolation[]): void {
  for (const re of FORBIDDEN_LEXICON) {
    const m = text.match(re);
    if (m) out.push({ rule: "lessico-vietato", detail: `${where}: «${m[0]}»` });
  }
  for (const re of SECOND_PERSON) {
    const m = text.match(re);
    if (m) out.push({ rule: "seconda-persona", detail: `${where}: «${m[0]}»` });
  }
}

/**
 * Verifica deterministica del contratto di voce.
 * Ritorna la lista delle violazioni: lista vuota = conforme.
 * Il chiamante decide la policy (un passaggio correttivo, poi fail).
 */
export function assertVoiceCompliance(draft: DraftText): VoiceViolation[] {
  const v: VoiceViolation[] = [];

  scan(draft.body_markdown, "corpo", v);
  scan(draft.standfirst, "occhiello", v);
  for (const t of draft.title_alternatives) scan(t, "titolo", v);

  // Esclamativi: vietati in titoli, occhiello e heading del corpo.
  if (draft.standfirst.includes("!"))
    v.push({ rule: "esclamativo", detail: "occhiello" });
  for (const t of draft.title_alternatives)
    if (t.includes("!")) v.push({ rule: "esclamativo", detail: `titolo: «${t}»` });
  for (const line of draft.body_markdown.split("\n"))
    if (/^#{2,3}\s/.test(line) && line.includes("!"))
      v.push({ rule: "esclamativo", detail: `heading: «${line.trim()}»` });

  // Citazioni: caporali obbligatorie. Le virgolette dritte/inglesi nel corpo
  // sono quasi sempre citazioni mal tipografate.
  const q = draft.body_markdown.match(NON_CAPORALI);
  if (q)
    v.push({
      rule: "virgolette",
      detail: `corpo: trovato ${JSON.stringify(q[0])} — le citazioni usano « »`,
    });

  return v;
}

// ---------------------------------------------------------------------------
// 3. L'invariante score, esteso alla prosa
// ---------------------------------------------------------------------------
// Il layer dati rende impossibile SCRIVERE uno score nel database dal percorso
// agentico. Ma un agente che scrive «punteggio: 91» in un articolo ha aggirato
// tutto senza toccare una tabella. Questa guardia chiude il varco: ogni pattern
// riconducibile a uno score nel testo deve corrispondere a uno score dichiarato
// E verificato contro l'ultima degustazione pubblicata.

export interface CitedScore {
  product_slug: string;
  score: number;
}

/** Pattern di score nel testo: «91/100», oppure una cifra 60–100 entro poche
 *  parole da «punteggio», «score» o «voto». */
const SCORE_PATTERNS: RegExp[] = [
  /\b(100|[6-9][0-9])\s*\/\s*100\b/gu,
  /\b(?:punteggio|score|voto)\b[^.\n]{0,40}?\b(100|[6-9][0-9])\b/giu,
];

export function findScoreMentions(body: string): number[] {
  const found = new Set<number>();
  for (const re of SCORE_PATTERNS) {
    for (const m of body.matchAll(re)) found.add(Number(m[1]));
  }
  return [...found];
}

/**
 * @param draft         output del modello
 * @param verifiedScores mappa slug → score corrente pubblicato (da v_current_scores),
 *                       costruita dal chiamante per i soli slug dichiarati.
 * @throws Error se nel corpo compare uno score non dichiarato, o se uno score
 *         dichiarato non coincide con la degustazione pubblicata.
 */
export function assertNoUnverifiedScores(
  draft: { body_markdown: string; cited_scores: CitedScore[] },
  verifiedScores: Map<string, number>,
): void {
  const declared = new Set(draft.cited_scores.map((c) => c.score));

  for (const n of findScoreMentions(draft.body_markdown)) {
    if (!declared.has(n))
      throw new Error(
        `Score non dichiarato nel testo: ${n}. Ogni punteggio in prosa deve comparire in cited_scores.`,
      );
  }

  for (const c of draft.cited_scores) {
    const current = verifiedScores.get(c.product_slug);
    if (current === undefined)
      throw new Error(
        `cited_scores: «${c.product_slug}» non ha una degustazione pubblicata — lo score non esiste.`,
      );
    if (current !== c.score)
      throw new Error(
        `cited_scores: «${c.product_slug}» dichiara ${c.score}, lo score corrente pubblicato è ${current}.`,
      );
  }
}
