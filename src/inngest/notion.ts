/**
 * Nolo Hub — src/inngest/notion.ts
 *
 * Lettura della pagina Notion come atto verificato:
 *
 *   1. IDENTITÀ — la pagina deve risultare editata per ultimo dall'utente
 *      Notion di Alessandro (NOTION_EDITOR_USER_ID). Non è cosmesi: è ciò
 *      che autorizza la pipeline a scrivere una revisione 'human:*'.
 *      La pipeline è il corriere di un atto umano, non l'autore.
 *
 *   2. HARD-FAIL SUL TESTO — tier editoriale critico: se la pagina contiene
 *      blocchi che il convertitore non sa rendere, il run FALLISCE elencando
 *      i blocchi, invece di pubblicare un testo silenziosamente mutilato.
 *      (Policy failover tier-dependent del blueprint.)
 */

import { Client } from '@notionhq/client';

function env(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`${name} mancante`);
  return v;
}

export function notion(): Client {
  return new Client({ auth: env('NOTION_TOKEN') });
}

export interface NotionArticlePage {
  pageId: string;
  title: string;
  slug: string;
  standfirst?: string;
  disclosure: 'none' | 'sponsored' | 'affiliate';
  sponsor?: string;
  bodyMd: string;
}

/* eslint-disable @typescript-eslint/no-explicit-any */

function richText(rt: any[]): string {
  return (rt ?? [])
    .map((t) => {
      let s: string = t.plain_text ?? '';
      const a = t.annotations ?? {};
      if (a.code) s = '`' + s + '`';
      if (a.bold) s = `**${s}**`;
      if (a.italic) s = `*${s}*`;
      if (t.href) s = `[${s}](${t.href})`;
      return s;
    })
    .join('');
}

const RENDERERS: Record<string, (b: any) => string> = {
  paragraph: (b) => richText(b.paragraph.rich_text),
  heading_1: (b) => `# ${richText(b.heading_1.rich_text)}`,
  heading_2: (b) => `## ${richText(b.heading_2.rich_text)}`,
  heading_3: (b) => `### ${richText(b.heading_3.rich_text)}`,
  bulleted_list_item: (b) => `- ${richText(b.bulleted_list_item.rich_text)}`,
  numbered_list_item: (b) => `1. ${richText(b.numbered_list_item.rich_text)}`,
  quote: (b) => `> ${richText(b.quote.rich_text)}`,
  divider: () => '---',
};

/** Testata (proprietà) con verifica identità. Tollerante sul corpo assente. */
export async function fetchPageHeader(pageId: string): Promise<Omit<NotionArticlePage, 'bodyMd'>> {
  const client = notion();

  const page = (await client.pages.retrieve({ page_id: pageId })) as any;
  const editorId = env('NOTION_EDITOR_USER_ID');
  const lastEditor = page.last_edited_by?.id;
  if (lastEditor !== editorId) {
    throw new Error(
      `Identità non verificata: ultima modifica di ${lastEditor}, atteso l'editore umano. ` +
        `La pubblicazione richiede che l'ultimo tocco sulla pagina sia di Alessandro.`,
    );
  }

  const props = page.properties ?? {};
  const title = richText(props['Titolo']?.title ?? props['Name']?.title ?? []);
  const slug = (props['Slug']?.rich_text?.[0]?.plain_text ?? '').trim();
  const standfirst = richText(props['Occhiello']?.rich_text ?? []) || undefined;
  const disclosure = (props['Disclosure']?.select?.name ?? 'none') as NotionArticlePage['disclosure'];
  const sponsor = props['Sponsor']?.rich_text?.[0]?.plain_text ?? undefined;
  if (!title || !slug) throw new Error('Pagina Notion senza Titolo o Slug: impossibile procedere.');

  return { pageId, title, slug, standfirst, disclosure, sponsor };
}

/** Testata + corpo convertito, con hard-fail. Usata in pubblicazione. */
export async function fetchArticlePage(pageId: string): Promise<NotionArticlePage> {
  const client = notion();
  const header = await fetchPageHeader(pageId);

  // --- blocchi -> markdown, con hard-fail sugli sconosciuti ---
  const lines: string[] = [];
  const unsupported = new Set<string>();
  let cursor: string | undefined;
  do {
    const res = (await client.blocks.children.list({
      block_id: pageId,
      start_cursor: cursor,
      page_size: 100,
    })) as any;
    for (const b of res.results) {
      const render = RENDERERS[b.type];
      if (render) lines.push(render(b));
      else unsupported.add(b.type);
    }
    cursor = res.has_more ? res.next_cursor : undefined;
  } while (cursor);

  if (unsupported.size > 0) {
    throw new Error(
      `Blocchi Notion non convertibili: ${[...unsupported].join(', ')}. ` +
        `Tier editoriale: si ferma qui invece di pubblicare un testo mutilato. ` +
        `Semplifica la pagina o estendi il convertitore.`,
    );
  }

  const bodyMd = lines.join('\n\n').trim();
  if (bodyMd.length < 200) {
    throw new Error(`Corpo troppo breve (${bodyMd.length} caratteri): pagina vuota o non pronta.`);
  }

  return { ...header, bodyMd };
}
