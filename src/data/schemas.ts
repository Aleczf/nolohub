/**
 * Nolo Hub — schemas.ts
 *
 * Validazione Zod dei confini di scrittura. Due famiglie:
 *   - schemi AGENTE  (ingest): .strict(), nessun campo punteggio esiste;
 *   - schemi EDITORE (umano): tasting, pubblicazione, correzioni.
 *
 * La validazione è throwing: un payload non conforme interrompe il run
 * (stop-on-doubt), non viene "aggiustato".
 */

import { z } from 'zod';
import {
  CATEGORIES,
  ORIGIN_TYPES,
  FORMATS,
  SAMPLE_ORIGINS,
  AVAILABILITY,
  RETAIL_CHANNELS,
  PRODUCTION_TYPES,
  LOCALES,
} from './taxonomy';

// ---------------------------------------------------------------------------
// Primitive condivise
// ---------------------------------------------------------------------------

const isoDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}(T[\d:.]+Z?)?$/, 'data ISO richiesta');

const slug = z
  .string()
  .min(2)
  .max(120)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'slug non valido');

const httpUrl = z.string().url().startsWith('http');

/** Attore: ogni scrittura dichiara chi la compie. Finisce in audit_log. */
export const Actor = z.union([
  z.custom<`agent:${string}`>((v) => typeof v === 'string' && v.startsWith('agent:')),
  z.custom<`human:${string}`>((v) => typeof v === 'string' && v.startsWith('human:')),
]);
export type Actor = z.infer<typeof Actor>;

// ---------------------------------------------------------------------------
// PRODUCER
// ---------------------------------------------------------------------------

export const ProducerIngest = z
  .object({
    slug,
    name: z.string().min(1).max(200),
    country: z.string().length(2).default('IT'),
    region: z.string().max(120).optional(),
    website: httpUrl.optional(),
    production_type: z.enum(PRODUCTION_TYPES).default('artigianale'),
    founded_year: z.number().int().min(1000).max(2100).optional(),
    export_markets: z.array(z.string().length(2)).max(60).optional(),
    notes: z.string().max(4000).optional(),
  })
  .strict();
export type ProducerIngest = z.infer<typeof ProducerIngest>;

// ---------------------------------------------------------------------------
// PRODUCT — ingest agentico
//
// NOTA STRUTTURALE: qui non esiste nessun campo score/punteggio/voto.
// .strict() rifiuta qualsiasi chiave sconosciuta; guards.assertNoScoreKeys
// aggiunge una difesa esplicita sui payload grezzi PRIMA del parse.
// ---------------------------------------------------------------------------

export const ProductIngest = z
  .object({
    slug,
    producer_slug: slug, // risolto a producer_id dal repository
    name: z.string().min(1).max(240),
    vintage_batch: z.string().max(40).optional(),

    category: z.enum(CATEGORIES),
    origin_type: z.enum(ORIGIN_TYPES),
    format: z.enum(FORMATS),
    volume_ml: z.number().int().positive().max(30_000),

    abv_percent: z.number().min(0).max(8),
    sugar_g_l: z.number().min(0).optional(),
    allergens: z.array(z.string().min(1).max(60)).max(20).optional(),

    // Provenance: l'agente PUÒ proporla; la verifica (abv_verified_at)
    // resta atto umano al Gate 1 e non è accettata da questo schema.
    abv_source: httpUrl.or(z.string().min(3).max(500)).optional(),

    price_indicative_eur: z.number().positive().optional(),
  })
  .strict()
  .superRefine((p, ctx) => {
    // Coerenza tassonomica minima: un dealcolato non nasce da fermentato nativo.
    const dealcolatoCategories = new Set(['vino_dealcolato', 'spumante_dealcolato']);
    if (dealcolatoCategories.has(p.category) && p.origin_type !== 'dealcolato') {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `category=${p.category} richiede origin_type=dealcolato`,
      });
    }
    if (p.category === 'kombucha' && p.origin_type === 'dealcolato') {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'kombucha non può avere origin_type=dealcolato',
      });
    }
  });
export type ProductIngest = z.infer<typeof ProductIngest>;

/** Aggiornamento agentico di una bozza: subset emendabile, sempre strict. */
export const ProductDraftPatch = ProductIngest.innerType()
  .omit({ slug: true, producer_slug: true })
  .partial()
  .strict();
export type ProductDraftPatch = z.infer<typeof ProductDraftPatch>;

// ---------------------------------------------------------------------------
// TASTING — solo console umana. Questo schema NON è esportato verso
// il codice agenti: vive dietro editorRepo.
// ---------------------------------------------------------------------------

export const TastingInput = z
  .object({
    product_id: z.string().startsWith('prd_'),
    score: z.number().int().min(60).max(100),
    tasted_at: isoDate,
    taster: z.string().min(3).default('alessandro.frau'),
    serving_notes: z.string().max(2000).optional(),
    tasting_notes: z.string().max(8000).optional(),
    sample_origin: z.enum(SAMPLE_ORIGINS),
  })
  .strict();
export type TastingInput = z.infer<typeof TastingInput>;

// ---------------------------------------------------------------------------
// PUBBLICAZIONE — il gate stretto, in forma verificabile.
// Replica applicativa del trigger trg_products_publish_gate: fallire qui
// dà un errore leggibile prima di arrivare al DB.
// ---------------------------------------------------------------------------

export const PublicationGate = z
  .object({
    abv_source: z.string().min(3),
    abv_verified_at: isoDate,
    status: z.literal('under_review'),
  })
  .passthrough();

// ---------------------------------------------------------------------------
// OSSERVAZIONI PREZZO / LISTING
// ---------------------------------------------------------------------------

export const PriceObservationInput = z
  .object({
    product_id: z.string().startsWith('prd_'),
    retailer_slug: slug.optional(),
    price_eur: z.number().positive().optional(),
    availability: z.enum(AVAILABILITY).default('in_stock'),
    source_url: httpUrl,
    observed_at: isoDate.optional(),
  })
  .strict()
  .refine((o) => o.price_eur !== undefined || o.availability !== 'in_stock', {
    message: 'osservazione vuota: serve un prezzo oppure uno stato non-in_stock',
  });
export type PriceObservationInput = z.infer<typeof PriceObservationInput>;

export const RetailerIngest = z
  .object({
    slug,
    name: z.string().min(1).max(200),
    url: httpUrl,
    channel: z.enum(RETAIL_CHANNELS).default('online_retail'),
    affiliate: z.boolean().default(false),
  })
  .strict();
export type RetailerIngest = z.infer<typeof RetailerIngest>;

export const ListingInput = z
  .object({
    product_id: z.string().startsWith('prd_'),
    retailer_slug: slug,
    url: httpUrl,
    affiliate: z.boolean().default(false),
  })
  .strict();
export type ListingInput = z.infer<typeof ListingInput>;

// ---------------------------------------------------------------------------
// I18N / CORREZIONI / LICENZE
// ---------------------------------------------------------------------------

export const ProductI18nInput = z
  .object({
    product_id: z.string().startsWith('prd_'),
    locale: z.enum(LOCALES),
    summary: z.string().min(20).max(2000),
    pairing: z.string().max(1000).optional(),
  })
  .strict();
export type ProductI18nInput = z.infer<typeof ProductI18nInput>;

export const CorrectionInput = z
  .object({
    entity_type: z.enum(['product', 'article', 'producer']),
    entity_id: z.string().min(4),
    field: z.string().min(1).max(60),
    old_value: z.string().max(2000).nullable(),
    new_value: z.string().max(2000).nullable(),
    note: z.string().min(5).max(2000),
  })
  .strict();
export type CorrectionInput = z.infer<typeof CorrectionInput>;

export const ScoreLicenseInput = z
  .object({
    tasting_id: z.string().startsWith('tst_'), // solo giudizi già emessi
    licensee: z.string().min(2).max(240),
    scope: z.string().min(2).max(240),
    expires_at: isoDate.optional(),
    notes: z.string().max(2000).optional(),
  })
  .strict();
export type ScoreLicenseInput = z.infer<typeof ScoreLicenseInput>;
