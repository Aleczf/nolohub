/**
 * Nolo Hub — taxonomy.ts
 *
 * Single source of truth della tassonomia lato TypeScript.
 * I valori sono replicati nei CHECK di db/schema-v2.sql;
 * tests/taxonomy-parity.test.ts fallisce se i due elenchi divergono.
 *
 * REGOLA: gli assi non si rinominano e i valori non si rimuovono.
 * La coerenza tassonomica nel tempo è ciò che rende vendibile la serie
 * storica. Nuovi valori si AGGIUNGONO (in coda), con migrazione dedicata.
 */

export const CATEGORIES = [
  'vino_dealcolato',
  'spumante_dealcolato',
  'birra',
  'spirit',
  'aperitivo',
  'proxy',
  'kombucha',
  'kefir_acqua',
  'fermentato_altro',
  'infuso_botanico',
  'succo_metodo',
  'rtd',
] as const;
export type Category = (typeof CATEGORIES)[number];

export const ORIGIN_TYPES = [
  'dealcolato',        // prodotto alcolico privato dell'alcol
  'fermentato_nativo', // fermentazione che non produce (o quasi) alcol
  'infuso',            // infusione/macerazione/estrazione
  'miscelato',         // blend di basi analcoliche
] as const;
export type OriginType = (typeof ORIGIN_TYPES)[number];

export const FORMATS = ['bottiglia', 'lattina', 'bag_in_box', 'fusto'] as const;
export type Format = (typeof FORMATS)[number];

export const PRODUCT_STATUSES = ['under_review', 'published', 'retired'] as const;
export type ProductStatus = (typeof PRODUCT_STATUSES)[number];

export const SAMPLE_ORIGINS = [
  'acquistato',
  'campione_produttore',
  'degustazione_evento',
] as const;
export type SampleOrigin = (typeof SAMPLE_ORIGINS)[number];

export const AVAILABILITY = ['in_stock', 'out_of_stock', 'delisted'] as const;
export type Availability = (typeof AVAILABILITY)[number];

export const RETAIL_CHANNELS = ['online_retail', 'gdo', 'horeca', 'direct'] as const;
export type RetailChannel = (typeof RETAIL_CHANNELS)[number];

export const PRODUCTION_TYPES = [
  'artigianale',
  'industriale',
  'cantina',
  'birrificio',
  'importatore',
] as const;
export type ProductionType = (typeof PRODUCTION_TYPES)[number];

export const LOCALES = ['en'] as const;
export type Locale = (typeof LOCALES)[number];

/**
 * Soglie legali di claim per mercato (% vol).
 * Codificate una sola volta: la vista SQL v_products_public le replica;
 * il test di parità copre anche queste.
 */
export const ABV_CLAIM_THRESHOLDS = {
  alcohol_free_uk: 0.05,
  dealcolato_ue: 0.5,
  analcolico_it: 1.2,
} as const;

export type AbvClaim = keyof typeof ABV_CLAIM_THRESHOLDS;

/** Claim legalmente sostenibili per un dato ABV. */
export function lawfulClaims(abvPercent: number): AbvClaim[] {
  return (Object.entries(ABV_CLAIM_THRESHOLDS) as [AbvClaim, number][])
    .filter(([, max]) => abvPercent <= max)
    .map(([claim]) => claim);
}
