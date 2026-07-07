# Nolo Hub — Runbook go-live

**Tranche 4 (cowork), adattato all'integrazione tranche 3/4 in questo repo — 7 luglio 2026.**

Il sito è **già in produzione** su nolohub.it (sezioni 1–2 già completate in un deploy precedente: dominio, DNS, env base, harness AG-1/AG-2). Questa versione del runbook copre cosa resta per portare vivo anche AG-1b (osservazioni prezzo) e FC (fact-check), aggiunti con tranche 3/4. Il preflight (`npm run preflight`, cioè `tsx scripts/preflight-golive.ts`) si lancia con le env di produzione caricate, prima dello smoke test finale.

## 1. Dominio e DNS

Già fatto. `nolohub.it` è live, canonical apex, `astro.config.mjs` punta a `https://nolohub.it`.

## 2. Env di produzione su Vercel

Le env base (Turso, Notion, Inngest, harness LLM, Langfuse) sono già impostate. Nessuna env nuova richiesta da tranche 3/4 — AG-1b e FC riusano le stesse credenziali Notion/Turso/LLM già in produzione.

| Env | Serve a | Note |
|---|---|---|
| `TURSO_DATABASE_URL` / `TURSO_AUTH_TOKEN` | build + funzioni, incl. AG-1b | già impostate |
| `NOTION_TOKEN` / `NOTION_EDITOR_USER_ID` | articleApproved, AG-2, FC | FC usa la stessa verifica d'identità di AG-2 |
| `INNGEST_EVENT_KEY` / `INNGEST_SIGNING_KEY` | eventi + firma endpoint | usata anche da n8n (sezione 4) |
| `EDITOR_TOKEN` | console `/console` | **≥ 24 caratteri**, mai in n8n |
| `ANTHROPIC_API_KEY` | tier critical (AG-2) | il critical non ha un vice |
| `GOOGLE_GEMINI_KEY` / `OPENAI_API_KEY` | tier bulk/medium (AG-1, AG-1b, FC) | almeno una presente perché il failover sia reale |
| `LANGFUSE_SECRET_KEY` (+ public/host) | osservabilità | mai bloccante |

Verificare con `vercel env pull .env.production.local` + `npm run preflight`: le sezioni ENV e TURSO devono essere verdi.

## 3. Inngest

1. Deploy su Vercel con `/api/inngest` esteso (tranche 3/4: +3 funzioni).
2. Inngest Cloud → Apps → re-sync (`curl -X PUT https://nolohub.it/api/inngest` o bottone in dashboard).
3. Verificare che compaiano **sette funzioni** (id reali, non quelli ipotizzati dalla tranche originale):

   | Funzione | id | Trigger |
   |---|---|---|
   | Notion → articolo creato | `article-created` | evento `notion/article.created` |
   | Notion → articolo approvato | `article-approved` | evento `notion/article.approved` |
   | AG-1 ingest prodotto | `ag1-ingest-product` | evento `ingest/product.requested` |
   | AG-2 bozza | `ag2-draft-article` | evento `journal/draft.requested` |
   | AG-1b schedulazione | `ag1b-schedule-watch-prices` | cron `0 6 * * 1` Europe/Rome |
   | AG-1b osservazione | `ag1b-observe-watch-price` | evento `price/watch.requested` (interno, emesso dal cron) |
   | FC fact-check | `fc-fact-check` | evento `journal/factcheck.requested` |

4. Il cron di AG-1b appare nella scheda della funzione appena sincronizzata: non serve attivarlo a mano. Finché nessun `listings` è `active = 1`, il fan-out emette zero eventi — innocuo.
5. Dopo ogni deploy che tocca le funzioni: re-sync.

## 4. n8n — spec del workflow (al nodo)

Lo switch che avevamo già costruito («Nolo Hub — Notion to Inngest») ha **tre** case (creato/approvato/bozza richiesta). Aggiungerne un **quarto** per il fact-check:

| Status | Evento da emettere |
|---|---|
| *(pagina appena creata)* | `notion/article.created` |
| «Approvato» | `notion/article.approved` |
| «Bozza richiesta» | `journal/draft.requested` |
| «Fact-check richiesto» | `journal/factcheck.requested` |

`«Bozza pronta»` e `«Fact-check pronto»` li scrivono le funzioni stesse come segnale di ritorno (`setStatusBozzaPronta`, `setStatusFactCheckPronto`): non generano branch nello switch.

HTTP Request per il nuovo case: `POST https://inn.gs/e/{INNGEST_EVENT_KEY}` con body:
```json
{ "name": "journal/factcheck.requested", "data": { "notion_page_id": "<id pagina>" } }
```
`run_number` è opzionale: non impostarlo da n8n, il default è 1.

`price/watch.requested` **non passa da n8n**: è interno, emesso solo dal cron `ag1b-schedule-watch-prices`.

**`EDITOR_TOKEN` non entra in n8n. Mai.**

## 5. Watchlist iniziale (AG-1b)

Non esiste una tabella `price_watchlist` dedicata: la watchlist **è** `listings.active = 1` (schema v2, già in produzione). Per aggiungere un listing da monitorare, via script una tantum in locale con env di produzione:

```ts
import { agentRepo } from "../src/data/repository";
await agentRepo.upsertListing(
  { product_id: "prd_...", retailer_slug: "...", url: "https://...", active: true },
  "human:alessandro",
);
```

Per disattivarne uno: `UPDATE listings SET active = 0 WHERE product_id = ? AND retailer_id = ?` via console SQL — non esiste ancora una funzione dedicata (una tantum finché non serve una superficie editoriale, nota in `readRepo.listActiveListingsForWatch`).

Nota di aspettativa: sui retailer che renderizzano i prezzi lato client, AG-1b fallirà il fetch in modo parlante finché non esiste un layer di scraping con rendering (fuori da questa tranche). I run falliti in dashboard sono il comportamento corretto, non un bug.

## 6. Smoke test end-to-end (nell'ordine)

1. **Preflight completo verde** (`npm run preflight` con env di produzione).
2. **Sito**: `https://nolohub.it` risponde, `/manifesto` e `/metodo` pubblicati (già live, non toccati da questa tranche).
3. **Console**: `/console` chiede il token; con token corto la console è spenta.
4. **Fact-check**: su un articolo con brief e testo già presenti, riscrivere due paragrafi con un claim con URL → status «Fact-check richiesto» → run `fc-fact-check` verde in Inngest → rapporto in pagina con conteggio esiti, status «Fact-check pronto».
5. **Identità FC**: da un utente Notion diverso, toccare la pagina e rilanciare → il run DEVE fallire con verifica d'identità. Un fallimento qui è il test superato.
6. **AG-1b** (dopo aver popolato almeno un listing attivo): trigger manuale di `ag1b-schedule-watch-prices` dalla dashboard Inngest → nuove righe in `price_observations` (via `agentRepo.recordPriceObservation`) o run falliti parlanti (`STOP-ON-DOUBT [...]`) per i retailer client-rendered.
7. Pulizia: usare slug/pagine palesemente di prova (`smoke-test-…`); le righe restano (append-only), semplicemente non pubblicarle/non renderle visibili in produzione.

## 7. Cosa NON è in questa tranche

- Il JSON importabile n8n: il nodo va aggiunto a mano nel workflow già costruito, seguendo la spec sopra.
- Un layer di scraping con rendering JS per i retailer client-side (AG-1b fallisce in modo parlante su quei retailer, per ora).
- Una superficie editoriale per gestire `listings.active` (oggi: script una tantum o console SQL).
- Qualsiasi cosa dello scout.
- Tranche 5 (pagine `/manifesto`, `/metodo`): **saltata di proposito**. Il contenuto nella tranche era una versione superata (reintroduceva un riferimento già rimosso, "Seta di Milano", e presupponeva un layout inesistente); le pagine live sono già corrette e non sono state toccate.
