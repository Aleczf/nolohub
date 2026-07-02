import { z } from 'zod';

/**
 * INVARIANTE STRUTTURALE
 * ----------------------
 * `score` è l'unico giudizio qualitativo del sistema ed è di origine
 * esclusivamente umana. Il sito lo LEGGE soltanto: nessun percorso di
 * scrittura esiste in questa codebase. Lo schema è `.strict()` — campi
 * non previsti fanno fallire il build, non passano in silenzio.
 * `score` è nullable: una scheda può essere pubblicata prima della
 * degustazione. Un valore fuori da 60–100 fa fallire il build.
 */

export const TAXONOMY = {
  category: [
    'vino-dealcolato',
    'birra',
    'spirit-alternativo',
    'proxy',
    'kombucha',
    'fermentato',
    'botanico',
    'shrub',
  ],
  origin_type: ['dealcolato', 'nativo'],
  format: ['bottiglia', 'lattina', 'ready-to-drink'],
} as const;

export const SchedaSchema = z
  .object({
    slug: z.string().min(1),
    nome: z.string().min(1),
    produttore: z.string().min(1),
    category: z.enum(TAXONOMY.category),
    origin_type: z.enum(TAXONOMY.origin_type),
    format: z.enum(TAXONOMY.format),
    abv: z.number().min(0).max(1.2), // soglia legale NoLo: hardcoded, non prompt
    prezzo_eur: z.number().positive().nullable(),
    shelf_life: z.string().min(1),          // es. «Sei mesi dal confezionamento, in frigo»
    body_compensation: z.string().min(1),   // come il liquido recupera corpo/lunghezza
    profilo: z.string().min(1),
    abbinamenti: z.array(z.string()).default([]),
    fonte: z.string().min(1),               // la fonte del dato è sempre visibile
    score: z.number().int().min(60).max(100).nullable(), // SOLO input umano
    tasting_note: z.string().nullable(),
    published_at: z.string(), // ISO date
  })
  .strict();

export const ArticoloSchema = z
  .object({
    slug: z.string().min(1),
    titolo: z.string().min(1),
    occhiello: z.string().min(1),
    autore: z.string().min(1), // autore di record: sempre una firma umana
    body_html: z.string().min(1),
    schede_correlate: z.array(z.string()).default([]), // slug delle schede
    published_at: z.string(),
  })
  .strict();

export type Scheda = z.infer<typeof SchedaSchema>;
export type Articolo = z.infer<typeof ArticoloSchema>;
