/**
 * FC · report-mirror.ts — Specchio del rapporto di fact-check verso Notion.
 *
 * Come il mirror di AG-2: append-only, hard-fail sul non convertibile, verifica
 * d'identità sul brief. Ma qui non si specchia prosa — si specchia un rapporto
 * strutturato: un blocco per verdetto, raggruppato per esito, con la citazione
 * di ancoraggio quando c'è. La sezione si apre col conteggio degli esiti, così
 * il triage inizia dal numero: quanti «da verificare manualmente», quanti
 * «smentita». Quelli sono le due righe che Alessandro guarda per prime.
 *
 * Riusa lo stesso client Notion e la stessa disciplina di identità di AG-2.
 *
 * Copiato verbatim da nolohub-tranche3/src/agents/fc-factcheck/report-mirror.ts
 * (cowork) — combacia già col pattern di src/agents/ag2-journal/notion-mirror.ts
 * (client Notion locale, assertLastEditorIsHuman, stessa forma), nessun
 * adattamento necessario.
 */

const NOTION_API = "https://api.notion.com/v1";
const NOTION_VERSION = "2022-06-28";
const MAX_TEXT = 1800;

type Block = Record<string, unknown>;

export interface ReportEntry {
  statement: string;
  kind: string;
  verdict: "confermata" | "smentita" | "verifica inattendibile" | "verifica manuale";
  supporting_quote: string | null;
  source_url: string | null;
  note: string;
}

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
  if (!res.ok) throw new Error(`Notion ${method} ${path} → ${res.status}: ${await res.text()}`);
  return res.json();
}

/** Stessa verifica d'identità di AG-2 e di articleApproved. */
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
 * Legge il testo CORRENTE da fact-checkare: tutto il contenuto testuale della
 * pagina prima del primo divider (le sezioni AG-2 e i rapporti FC vivono sotto
 * i divider). È la riscrittura di Alessandro — il testo che sta per approvare,
 * non la bozza AG-2 di settimane prima.
 */
export async function readCurrentText(pageId: string): Promise<string> {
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
// Costruzione del rapporto
// ---------------------------------------------------------------------------

const VERDICT_COLOR: Record<ReportEntry["verdict"], string> = {
  confermata: "green_background",
  smentita: "red_background",
  "verifica inattendibile": "yellow_background",
  "verifica manuale": "orange_background",
};

const VERDICT_LABEL: Record<ReportEntry["verdict"], string> = {
  confermata: "Confermata",
  smentita: "Smentita",
  "verifica inattendibile": "Inattendibile",
  "verifica manuale": "Da verificare a mano",
};

function txt(content: string): { type: "text"; text: { content: string } } {
  return { type: "text", text: { content: content.slice(0, MAX_TEXT) } };
}

function entryBlock(e: ReportEntry): Block {
  const lines: any[] = [txt(`[${VERDICT_LABEL[e.verdict]}] ${e.statement}`)];
  if (e.supporting_quote) lines.push(txt(`\n  Fonte: «${e.supporting_quote}»`));
  if (e.source_url) lines.push({ type: "text", text: { content: `\n  ${e.source_url}`, link: { url: e.source_url } } });
  if (e.note) lines.push(txt(`\n  ${e.note}`));
  return {
    object: "block",
    type: "callout",
    callout: { rich_text: lines, color: VERDICT_COLOR[e.verdict] },
  };
}

export interface FactCheckReport {
  pageId: string;
  runNumber: number;
  entries: ReportEntry[];
}

export async function mirrorReportToNotion(r: FactCheckReport): Promise<void> {
  const stamp = new Date().toISOString().slice(0, 16).replace("T", " ");
  const count = (v: ReportEntry["verdict"]) => r.entries.filter((e) => e.verdict === v).length;

  const summary =
    `Confermate ${count("confermata")} · ` +
    `Smentite ${count("smentita")} · ` +
    `Inattendibili ${count("verifica inattendibile")} · ` +
    `Da verificare a mano ${count("verifica manuale")}`;

  const children: Block[] = [
    { object: "block", type: "divider", divider: {} },
    {
      object: "block",
      type: "heading_2",
      heading_2: { rich_text: [txt(`Fact-check — run ${r.runNumber} — ${stamp}`)] },
    },
    { object: "block", type: "paragraph", paragraph: { rich_text: [txt(summary)] } },
  ];

  // Ordine di lettura: prima ciò che richiede azione (smentite, poi manuali,
  // poi inattendibili), le confermate in fondo.
  const order: ReportEntry["verdict"][] = [
    "smentita",
    "verifica manuale",
    "verifica inattendibile",
    "confermata",
  ];
  const sorted = [...r.entries].sort((a, b) => order.indexOf(a.verdict) - order.indexOf(b.verdict));
  for (const e of sorted) children.push(entryBlock(e));

  for (let i = 0; i < children.length; i += 90)
    await notion(`/blocks/${r.pageId}/children`, "PATCH", { children: children.slice(i, i + 90) });
}

export async function setStatusFactCheckPronto(pageId: string): Promise<void> {
  await notion(`/pages/${pageId}`, "PATCH", {
    properties: { Status: { status: { name: "Fact-check pronto" } } },
  });
}
