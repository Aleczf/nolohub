# Nolo Hub — Sito

Testata editoriale italiana sul mondo NoLo. Sito statico Astro, deploy su Vercel.

## Struttura

```
nolohub/
├── astro.config.mjs        # output statico + adapter Vercel (per /api/subscribe)
├── db/
│   └── schema.sql          # schema Turso della proiezione pubblica
├── public/
│   └── favicon.svg
└── src/
    ├── styles/
    │   └── colors_and_type.css   # design system: token --nv-*, unica fonte dei colori
    ├── lib/
    │   ├── schemas.ts      # Zod .strict(); invariante score umano 60–100
    │   ├── db.ts           # lettura Turso al build time, fallback seed
    │   └── format.ts       # date/prezzi it-IT, label tassonomia
    ├── data/
    │   ├── schede.seed.json      # dati di sviluppo (stessi schemi di Turso)
    │   └── articoli.seed.json
    ├── layouts/
    │   └── Base.astro
    ├── components/
    │   ├── Header.astro / Footer.astro
    │   ├── Score.astro     # elemento firma: quadrato arancio, cifra, "voto umano"
    │   ├── SchedaCard.astro / ArticoloCard.astro
    │   └── NewsletterCTA.astro
    └── pages/
        ├── index.astro           # homepage
        ├── journal/index.astro   # archivio
        ├── journal/[slug].astro  # articolo + schede citate
        ├── database/index.astro  # inversione cream-on-dark, filtri sui 3 assi
        ├── database/[slug].astro # scheda prodotto
        ├── newsletter.astro
        ├── about.astro           # incl. trasparenza Art. 50
        └── api/subscribe.ts      # unica route on-demand → Beehiiv
```

## Setup locale

```bash
npm install
npm run dev        # senza .env usa i seed di src/data
```

Node ≥ 22.12 richiesto da Astro 5.

## Dati

Il sito legge da **Turso al build time** (`src/lib/db.ts`), solo record
`status = 'published'`. In assenza delle variabili Turso usa i seed locali —
stessi schemi Zod, stessa validazione. Per inizializzare il database:

```bash
turso db shell nolohub < db/schema.sql
```

**Rebuild:** quando una scheda viene approvata (Notion → n8n → Turso),
il webhook chiama il Deploy Hook di Vercel e il sito si rigenera. Da creare
in Vercel → Settings → Git → Deploy Hooks e aggiungere come step finale
nel flusso n8n.

## Invarianti non negoziabili

1. **Score umano.** `score` (60–100, nullable) è di sola lettura in questa
   codebase. Lo schema Zod è `.strict()`: campi imprevisti fanno fallire il
   build. Nessun percorso di scrittura esiste nel sito.
2. **Fonte visibile.** Ogni scheda espone `fonte`; il campo è NOT NULL a
   livello di schema SQL e obbligatorio in Zod.
3. **Design system.** Tutti i colori passano dai token `--nv-*` in
   `colors_and_type.css`. Niente ombre, gradienti, blur; radius ≤ 4px.
   Inversione ammessa: cream-on-dark (blocco Database).
4. **Autore di record.** `autore` è sempre una firma umana; il sito non
   pubblica contenuti anonimi o attribuiti a sistemi.

## Deploy su Vercel

1. Push su GitHub (`Aleczf/nolohub`), import in Vercel: framework Astro,
   rilevato automaticamente.
2. Variabili d'ambiente: `TURSO_DATABASE_URL`, `TURSO_AUTH_TOKEN`,
   `BEEHIIV_API_KEY`, `BEEHIIV_PUBLICATION_ID`.
3. Il sito è statico; solo `/api/subscribe` gira come funzione serverless.

## Cosa NON c'è (per scelta)

- Backend agenti (Mastra/Inngest): progetto separato.
- Autenticazione, admin dashboard (si usa Notion), GA4 (post-lancio).
- Framework CSS o JS: solo CSS con token e vanilla TS per i filtri.
