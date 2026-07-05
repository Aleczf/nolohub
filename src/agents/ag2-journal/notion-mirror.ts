/**
 * AG-2 · notion-mirror.ts — Lo specchio verso la superficie HITL.
 *
 * Filosofia identica ad articleApproved, in direzione opposta: là i blocchi
 * Notion diventano testo e un blocco non convertibile ferma il run; qui il
 * markdown della bozza diventa blocchi e un costrutto non convertibile ferma
 * il run. Meglio fermarsi che specchiare un testo mutilato.
 *
 * Regole:
 *   - APPEND-ONLY anche su Notion: ogni run aggiunge una sezione
 *     «Bozza AG-2 — rev N» sotto un divider. Mai toccare il brief né le
 *     sezioni precedenti.
 *   - I claim senza fonte aprono la sezione in un callout «Da verificare»:
 *     l'incertezza sta DAVANTI alla bozza, non in un log.
 *   - Il markdown ammesso è quello imposto dal contratto di voce: paragrafi,
 *     ## ###, > citazioni, - elenchi, **grassetto**, *corsivo*, [link](url).
 *
 * Env: NOTION_TOKEN, NOTION_EDITOR_USER_ID. EDITOR_TOKEN non esiste in questo
 * mondo e non deve mai esistervi.
 */

const NOTION_API = "https://api.notion.com/v1";
const NOTION_VERSION = "2022-06-28";
const MAX_TEXT_PER_BLOCK = 1800; // limite API 2000; margine per il rich text

type RichText = {
  type: "text";
  text: { content: string; link?: { url: string } | null };
  annotations?: { bold?: boolean; italic?: boolean };
};

type Block = Record<string, unknown>;

export class MirrorConversionError extends Error {
  constructor(line: string, reason: string) {
    super(`Specchio Notion: riga non convertibile — ${reason}: «${line.slice(0, 80)}»`);
    this.name = "MirrorConversionError";
  }
}

// ---------------------------------------------------------------------------
// Rich text inline: **bold**, *italic*, [testo](url). Hard-fail sul resto.
// ---------------------------------------------------------------------------

const INLINE =
  /(\*\*[^*]+\*\*|\*[^*]+\*|\[[^\]]+\]\([^) ]+\))/gu;
const UNSUPPORTED_INLINE = /(!\[|<[a-z/][^>]*>|`)/iu;

function inlineToRichText(text: string): RichText[] {
  if (UNSUPPORTED_INLINE.test(text))
    throw new MirrorConversionError(text, "inline non supportato (immagine, HTML o code)");

  const out: RichText[] = [];
  let last = 0;
  for (const m of text.matchAll(INLINE)) {
    const idx = m.index ?? 0;
    if (idx > last) out.push({ type: "text", text: { content: text.slice(last, idx) } });
    const tok = m[0];
    if (tok.startsWith("**"))
      out.push({ type: "text", text: { content: tok.slice(2, -2) }, annotations: { bold: true } });
    else if (tok.startsWith("["))
      out.push({
        type: "text",
        text: {
          content: tok.slice(1, tok.indexOf("]")),
          link: { url: tok.slice(tok.indexOf("(") + 1, -1) },
        },
      });
    else
      out.push({ type: "text", text: { content: tok.slice(1, -1) }, annotations: { italic: true } });
    last = idx + tok.length;
  }
  if (last < text.length) out.push({ type: "text", text: { content: text.slice(last) } });
  return out;
}

function chunk(text: string): string[] {
  if (text.length <= MAX_TEXT_PER_BLOCK) return [text];
  const parts: string[] = [];
  let rest = text;
  while (rest.length > MAX_TEXT_PER_BLOCK) {
    let cut = rest.lastIndexOf(" ", MAX_TEXT_PER_BLOCK);
    if (cut < MAX_TEXT_PER_BLOCK / 2) cut = MAX_TEXT_PER_BLOCK;
    parts.push(rest.slice(0, cut));
    rest = rest.slice(cut).trimStart();
  }
  parts.push(rest);
  return parts;
}

function textBlock(type: string, text: string): Block[] {
  return chunk(text).map((part) => ({
    object: "block",
    type,
    [type]: { rich_text: inlineToRichText(part) },
  }));
}

// ---------------------------------------------------------------------------
// Markdown → blocchi. Hard-fail su ciò che non è nel contratto.
// ---------------------------------------------------------------------------

export function markdownToNotionBlocks(md: string): Block[] {
  const blocks: Block[] = [];
  const lines = md.replace(/\r\n/gu, "\n").split("\n");

  let paragraph: string[] = [];
  const flush = () => {
    if (paragraph.length) {
      blocks.push(...textBlock("paragraph", paragraph.join(" ").trim()));
      paragraph = [];
    }
  };

  for (const raw of lines) {
    const line = raw.trimEnd();

    if (line.trim() === "") { flush(); continue; }

    if (/^#\s/.test(line))
      throw new MirrorConversionError(line, "heading di primo livello non ammesso (il titolo è umano)");
    if (/^\s*(\||```|!\[)/.test(line))
      throw new MirrorConversionError(line, "tabelle, code fence e immagini non sono nel contratto");
    if (/^\s*\d+\.\s/.test(line))
      throw new MirrorConversionError(line, "elenchi numerati non ammessi — usare elenchi puntati");

    if (/^##\s/.test(line)) { flush(); blocks.push(...textBlock("heading_2", line.slice(3).trim())); continue; }
    if (/^###\s/.test(line)) { flush(); blocks.push(...textBlock("heading_3", line.slice(4).trim())); continue; }
    if (/^>\s?/.test(line)) { flush(); blocks.push(...textBlock("quote", line.replace(/^>\s?/u, ""))); continue; }
    if (/^-\s/.test(line)) { flush(); blocks.push(...textBlock("bulleted_list_item", line.slice(2).trim())); continue; }

    paragraph.push(line.trim());
  }
  flush();
  return blocks;
}

// ---------------------------------------------------------------------------
// Client Notion minimale
// ---------------------------------------------------------------------------

async function notion(path: string, method: string, body?: unknown): Promise<any> {
  const token = process.env.NOTION_TOKEN;
  if (!token) throw new Error("NOTION_TOKEN assente: lo specchio non può operare.");
  const res = await fetch(`${NOTION_API}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      "Notion-Version": NOTION_VERSION,
      "Content-Type": "application/json",
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok)
    throw new Error(`Notion ${method} ${path} → ${res.status}: ${await res.text()}`);
  return res.json();
}

/**
 * Verifica d'identità, stessa disciplina di articleApproved: la pagina da cui
 * si legge il brief deve avere come ultimo editor l'utente Notion di Alessandro.
 * Un brief toccato da altre mani (o da un'integrazione) non è un brief.
 */
export async function assertLastEditorIsHuman(pageId: string): Promise<void> {
  const expected = process.env.NOTION_EDITOR_USER_ID;
  if (!expected) throw new Error("NOTION_EDITOR_USER_ID assente.");
  const page = await notion(`/pages/${pageId}`, "GET");
  const editor = page?.last_edited_by?.id;
  if (editor !== expected)
    throw new Error(
      `Verifica identità fallita: ultimo editor ${editor ?? "sconosciuto"}, atteso ${expected}. Run fermato.`,
    );
}

/**
 * Legge il brief: tutto il contenuto testuale della pagina PRIMA del primo
 * divider (le sezioni AG-2 vivono sotto i divider). Paragrafi, heading, elenchi
 * e citazioni concorrono al brief; i blocchi non testuali vengono ignorati in
 * lettura — il brief è materia prima, non output.
 */
export async function readBrief(pageId: string): Promise<string> {
  const parts: string[] = [];
  let cursor: string | undefined;
  outer: do {
    const qs = cursor ? `?start_cursor=${cursor}&page_size=100` : "?page_size=100";
    const res = await notion(`/blocks/${pageId}/children${qs}`, "GET");
    for (const b of res.results ?? []) {
      if (b.type === "divider") break outer;
      const rt = b[b.type]?.rich_text;
      if (Array.isArray(rt) && rt.length)
        parts.push(rt.map((r: any) => r?.plain_text ?? "").join(""));
    }
    cursor = res.has_more ? res.next_cursor : undefined;
  } while (cursor);
  return parts.join("\n").trim();
}

// ---------------------------------------------------------------------------
// Lo specchio vero e proprio
// ---------------------------------------------------------------------------

export interface MirrorPayload {
  pageId: string;
  revisionNumber: number;
  standfirst: string;
  bodyMarkdown: string;
  titleAlternatives: string[];
  toVerify: string[];
}

export async function mirrorDraftToNotion(p: MirrorPayload): Promise<void> {
  const stamp = new Date().toISOString().slice(0, 16).replace("T", " ");
  const children: Block[] = [
    { object: "block", type: "divider", divider: {} },
    ...textBlock("heading_2", `Bozza AG-2 — rev ${p.revisionNumber} — ${stamp}`),
  ];

  if (p.toVerify.length) {
    children.push({
      object: "block",
      type: "callout",
      callout: {
        rich_text: [
          { type: "text", text: { content: `Da verificare (${p.toVerify.length}):` }, annotations: { bold: true } },
        ],
        color: "orange_background",
        children: p.toVerify.slice(0, 30).map((s) => ({
          object: "block",
          type: "bulleted_list_item",
          bulleted_list_item: { rich_text: [{ type: "text", text: { content: s.slice(0, MAX_TEXT_PER_BLOCK) } }] },
        })),
      },
    });
  }

  children.push(...textBlock("paragraph", `*Occhiello proposto:* ${p.standfirst}`));
  if (p.titleAlternatives.length)
    children.push(
      ...textBlock("paragraph", "*Titoli alternativi (proposte, il titolo resta una decisione umana):*"),
      ...p.titleAlternatives.flatMap((t) => textBlock("bulleted_list_item", t)),
    );

  children.push(...markdownToNotionBlocks(p.bodyMarkdown));

  // L'API accetta max 100 blocchi per chiamata: append a lotti, in ordine.
  for (let i = 0; i < children.length; i += 90)
    await notion(`/blocks/${p.pageId}/children`, "PATCH", { children: children.slice(i, i + 90) });
}

/** Nuovo valore di status nel contratto Notion↔n8n: «Bozza pronta».
 *  Additivo rispetto a Titolo/Slug/Occhiello/Disclosure/Sponsor/Status — da ratificare. */
export async function setStatusBozzaPronta(pageId: string): Promise<void> {
  await notion(`/pages/${pageId}`, "PATCH", {
    properties: { Status: { status: { name: "Bozza pronta" } } },
  });
}
