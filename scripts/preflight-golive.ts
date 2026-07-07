/**
 * Tranche 4 · preflight-golive.ts — Verifica di pre-lancio. Sola lettura.
 *
 * «Provato, non promesso» applicato al deploy: prima di puntare il DNS, questo
 * script verifica che l'ambiente sia davvero quello che il sistema si aspetta.
 * Tre famiglie di controlli:
 *
 *   ENV      presenza e conformità (EDITOR_TOKEN ≥ 24 caratteri — la console
 *            si spegne sotto soglia; nessun valore viene mai stampato)
 *   TURSO    schema v2 applicato davvero: tabelle, viste, trigger append-only
 *   NOTION   token valido e utente editor esistente (la verifica d'identità
 *            di articleApproved/AG-2/FC dipende da quell'id)
 *
 * Esecuzione: `npx tsx scripts/preflight-golive.ts` con le env di produzione
 * caricate (vercel env pull). Exit 0 = si va; exit 1 = rapporto dei fallimenti.
 *
 * Nota sul confine uomo/macchina: questo script è operativo, lanciato a mano
 * da Alessandro — legge la PRESENZA di EDITOR_TOKEN, mai il valore, e non vive
 * nel mondo agentico (nessuna funzione Inngest lo importa).
 *
 * Adattato da nolohub-tranche4/scripts/preflight-golive.ts (cowork) allo
 * schema v2 e all'harness REALI integrati in questo branch:
 *   - LLM_ENV_ANY allineato a harness/models.ts: il tier critical è sempre
 *     Anthropic (ANTHROPIC_API_KEY, obbligatoria — nessuna alternativa: la
 *     voce non ha un vice); bulk/medium hanno failover cross-provider
 *     (Google Gemini via GOOGLE_GEMINI_KEY / GOOGLE_GENERATIVE_AI_API_KEY,
 *     OpenAI via OPENAI_API_KEY) — Anthropic conta già per quei tier tramite
 *     la stessa chiave critical, quindi qui basta ALMENO UN provider
 *     alternativo perché il failover abbia senso.
 *   - EXPECTED_TABLES/VIEWS/TRIGGER_PREFIXES presi da db/schema-v2.sql +
 *     db/migrations-v2/0002_articles.sql, non dalla migrazione 0004 (price_
 *     watchlist/listing_observations, MAI applicata: tranche 3 adatta AG-1b
 *     allo schema esistente — vedi src/agents/ag1b-prices/extract.ts).
 *   - L'osservabilità Langfuse è degradata a no-op se assente (vedi
 *     harness/observability.ts): qui è un controllo NON bloccante
 *     (informativo), non conta nell'exit code.
 */

import { createClient } from '@libsql/client';

// ---------------------------------------------------------------------------
// Definizione dei controlli (pura, testabile)
// ---------------------------------------------------------------------------

export interface CheckResult {
  family: 'ENV' | 'TURSO' | 'NOTION' | 'INFO';
  name: string;
  ok: boolean;
  detail: string;
}

const REQUIRED_ENV = [
  'TURSO_DATABASE_URL',
  'TURSO_AUTH_TOKEN',
  'NOTION_TOKEN',
  'NOTION_EDITOR_USER_ID',
  'INNGEST_EVENT_KEY',
  'INNGEST_SIGNING_KEY',
  'ANTHROPIC_API_KEY',
  'EDITOR_TOKEN',
] as const;

/** Il tier critical (harness/models.ts) è Anthropic per contratto — nessuna
 *  alternativa, la voce non ha un vice: ANTHROPIC_API_KEY è già in
 *  REQUIRED_ENV, non ripetuta qui. Bulk/medium hanno failover cross-provider:
 *  basta ALMENO UN provider oltre Anthropic perché il failover sia reale. */
const LLM_ENV_ANY: Record<string, string[]> = {
  'provider alternativo bulk/medium (almeno uno)': [
    'GOOGLE_GEMINI_KEY',
    'GOOGLE_GENERATIVE_AI_API_KEY',
    'OPENAI_API_KEY',
  ],
};

/** Non bloccante: harness/observability.ts degrada a no-op se assente. */
const OPTIONAL_ENV = ['LANGFUSE_PUBLIC_KEY', 'LANGFUSE_SECRET_KEY'];

export const EXPECTED_TABLES = [
  'producers',
  'products',
  'product_i18n',
  'tastings',
  'retailers',
  'listings',
  'price_observations',
  'corrections',
  'score_licenses',
  'audit_log',
  'articles',
  'article_revisions',
  'article_products',
];

export const EXPECTED_VIEWS = [
  'v_current_scores',
  'v_products_public',
  'v_tasting_history',
  'v_articles_public',
];

/** I trigger che rendono vera la disciplina append-only/immutabilità/gate:
 *  se mancano, il sistema è formalmente in piedi ma il contratto no. */
export const EXPECTED_TRIGGER_PREFIXES = [
  'trg_products_publish_gate',
  'trg_products_touch',
  'trg_tastings_immutable_core',
  'trg_tastings_no_unpublish',
  'trg_tastings_no_delete',
  'trg_obs_no_update',
  'trg_obs_no_delete',
  'trg_corrections_no_update',
  'trg_corrections_no_delete',
  'trg_audit_no_update',
  'trg_audit_no_delete',
  'trg_revisions_no_update',
  'trg_revisions_no_delete',
  'trg_articles_publish_gate',
  'trg_articles_touch',
];

export function checkEnv(env: Record<string, string | undefined>): CheckResult[] {
  const out: CheckResult[] = [];

  for (const k of REQUIRED_ENV) {
    const present = typeof env[k] === 'string' && env[k]!.trim().length > 0;
    out.push({ family: 'ENV', name: k, ok: present, detail: present ? 'presente' : 'ASSENTE' });
  }

  const et = env.EDITOR_TOKEN ?? '';
  if (et.trim().length > 0)
    out.push({
      family: 'ENV',
      name: 'EDITOR_TOKEN ≥ 24 caratteri',
      ok: et.length >= 24,
      detail: et.length >= 24 ? 'conforme' : `SOLO ${et.length} caratteri — la console si spegne sotto 24`,
    });

  for (const [label, candidates] of Object.entries(LLM_ENV_ANY)) {
    const found = candidates.find((c) => typeof env[c] === 'string' && env[c]!.trim().length > 0);
    out.push({
      family: 'ENV',
      name: label,
      ok: Boolean(found),
      detail: found ? `presente (${found})` : `ASSENTE (attesi uno di: ${candidates.join(', ')})`,
    });
  }

  for (const k of OPTIONAL_ENV) {
    const present = typeof env[k] === 'string' && env[k]!.trim().length > 0;
    out.push({
      family: 'INFO',
      name: `${k} (osservabilità, non bloccante)`,
      ok: true, // sempre ok: non conta nell'exit code, solo informativo
      detail: present ? 'presente' : 'assente — Langfuse degrada a no-op, nessun run fallisce per questo',
    });
  }

  return out;
}

export function checkSchema(rows: { type: string; name: string }[]): CheckResult[] {
  const out: CheckResult[] = [];
  const names = new Set(rows.map((r) => `${r.type}:${r.name}`));

  for (const t of EXPECTED_TABLES)
    out.push({
      family: 'TURSO',
      name: `tabella ${t}`,
      ok: names.has(`table:${t}`),
      detail: names.has(`table:${t}`) ? 'presente' : 'MANCANTE — schema v2 non applicato',
    });

  for (const v of EXPECTED_VIEWS)
    out.push({
      family: 'TURSO',
      name: `vista ${v}`,
      ok: names.has(`view:${v}`),
      detail: names.has(`view:${v}`) ? 'presente' : 'MANCANTE',
    });

  const triggerNames = rows.filter((r) => r.type === 'trigger').map((r) => r.name);
  for (const p of EXPECTED_TRIGGER_PREFIXES) {
    const found = triggerNames.some((n) => n === p || n.startsWith(p));
    out.push({
      family: 'TURSO',
      name: `trigger ${p}`,
      ok: found,
      detail: found ? 'presente' : 'MANCANTE — il contratto append-only/immutabilità/gate non è attivo',
    });
  }

  return out;
}

// ---------------------------------------------------------------------------
// Esecuzione (I/O)
// ---------------------------------------------------------------------------

async function main(): Promise<void> {
  const results: CheckResult[] = [];

  results.push(...checkEnv(process.env as Record<string, string | undefined>));

  // TURSO — solo se le env ci sono; altrimenti il fallimento è già registrato.
  if (process.env.TURSO_DATABASE_URL && process.env.TURSO_AUTH_TOKEN) {
    try {
      const db = createClient({
        url: process.env.TURSO_DATABASE_URL,
        authToken: process.env.TURSO_AUTH_TOKEN,
      });
      const res = await db.execute(
        "SELECT type, name FROM sqlite_master WHERE type IN ('table','view','trigger')",
      );
      results.push(...checkSchema(res.rows as unknown as { type: string; name: string }[]));
    } catch (e) {
      results.push({
        family: 'TURSO',
        name: 'connessione',
        ok: false,
        detail: `FALLITA: ${(e as Error).message.slice(0, 120)}`,
      });
    }
  }

  // NOTION — token valido + utente editor esistente.
  if (process.env.NOTION_TOKEN) {
    const headers = {
      Authorization: `Bearer ${process.env.NOTION_TOKEN}`,
      'Notion-Version': '2022-06-28',
    };
    try {
      const me = await fetch('https://api.notion.com/v1/users/me', { headers });
      results.push({
        family: 'NOTION',
        name: 'token integrazione',
        ok: me.ok,
        detail: me.ok ? 'valido' : `RIFIUTATO (${me.status})`,
      });
      if (process.env.NOTION_EDITOR_USER_ID) {
        const ed = await fetch(
          `https://api.notion.com/v1/users/${process.env.NOTION_EDITOR_USER_ID}`,
          { headers },
        );
        results.push({
          family: 'NOTION',
          name: 'utente editor (verifica identità)',
          ok: ed.ok,
          detail: ed.ok ? 'esiste' : `NON TROVATO (${ed.status}) — articleApproved/AG-2/FC fallirebbero sempre`,
        });
      }
    } catch (e) {
      results.push({
        family: 'NOTION',
        name: 'raggiungibilità API',
        ok: false,
        detail: `FALLITA: ${(e as Error).message.slice(0, 120)}`,
      });
    }
  }

  report(results);
  process.exit(results.every((r) => r.ok) ? 0 : 1);
}

export function report(results: CheckResult[]): void {
  let family = '';
  for (const r of results) {
    if (r.family !== family) {
      family = r.family;
      console.log(`\n── ${family} ──`);
    }
    console.log(`${r.ok ? 'ok  ' : 'FAIL'}  ${r.name} — ${r.detail}`);
  }
  const fails = results.filter((r) => !r.ok).length;
  console.log(
    fails === 0
      ? '\nPreflight superato: si va.'
      : `\nPreflight NON superato: ${fails} controlli falliti su ${results.length}.`,
  );
}

// Esegui solo se lanciato direttamente (non quando importato dai test).
if (process.argv[1]?.endsWith('preflight-golive.ts')) {
  main();
}
