/**
 * Nolo Hub — src/agents/harness/models.ts
 *
 * Router di modello per tier. La regola del blueprint resa codice:
 *
 *   bulk      lavoro meccanico ad alto volume (estrazione, normalizzazione)
 *             — failover cross-provider completo: qui conta il costo
 *   medium    ragionamento medio (classificazione ambigua, sintesi dati)
 *             — failover ammesso
 *   critical  prosa e contenuto voice-critical — HARD-FAIL: se il modello
 *             designato non risponde, il run fallisce e resta visibile.
 *             Nessuna sostituzione silenziosa sulla voce della testata.
 *
 * NOTA VERSIONI: i model id vanno verificati al momento dell'install
 * (i provider li ruotano); il punto architetturale — catene per tier,
 * hard-fail sul critico — non cambia.
 */

import { anthropic } from '@ai-sdk/anthropic';
import { openai } from '@ai-sdk/openai';
import { createGoogleGenerativeAI } from '@ai-sdk/google';
import type { LanguageModel } from 'ai';

// L'SDK @ai-sdk/google cerca di default GOOGLE_GENERATIVE_AI_API_KEY. Su
// Vercel la chiave è stata salvata come GOOGLE_GEMINI_KEY (nome scelto in
// console): la passiamo esplicitamente invece di rinominare la env var,
// con fallback al nome standard se un giorno verrà aggiunta con quello.
const google = createGoogleGenerativeAI({
  apiKey: process.env.GOOGLE_GEMINI_KEY ?? process.env.GOOGLE_GENERATIVE_AI_API_KEY,
});

export type Tier = 'bulk' | 'medium' | 'critical';

interface Candidate {
  label: string;
  make: () => LanguageModel;
}

const CHAINS: Record<Tier, Candidate[]> = {
  bulk: [
    { label: 'google/gemini-flash', make: () => google('gemini-2.5-flash') },
    { label: 'openai/gpt-5-mini', make: () => openai('gpt-5-mini') },
    { label: 'anthropic/haiku', make: () => anthropic('claude-haiku-4-5') },
  ],
  medium: [
    { label: 'openai/gpt-5-mini', make: () => openai('gpt-5-mini') },
    { label: 'google/gemini-flash', make: () => google('gemini-2.5-flash') },
    { label: 'anthropic/sonnet', make: () => anthropic('claude-sonnet-4-6') },
  ],
  critical: [
    // Un solo candidato, per contratto. Non aggiungerne: il fallback
    // sul tier critico è una decisione umana, non una riga di config.
    { label: 'anthropic/sonnet', make: () => anthropic('claude-sonnet-4-6') },
  ],
};

export class CriticalTierFailure extends Error {
  constructor(cause: unknown) {
    super(
      'Tier critico: il modello designato non ha risposto. ' +
        'Per policy non si sostituisce (la voce non ha un vice). Run fermo, intervento umano. ' +
        `Causa: ${cause instanceof Error ? cause.message : String(cause)}`,
    );
    this.name = 'CriticalTierFailure';
  }
}

/**
 * Esegue `fn` sul primo candidato disponibile del tier.
 * Sul tier critico: un tentativo, poi CriticalTierFailure.
 */
export async function runWithFailover<T>(
  tier: Tier,
  fn: (model: LanguageModel, label: string) => Promise<T>,
): Promise<T> {
  const chain = CHAINS[tier];
  const errors: string[] = [];

  for (const c of chain) {
    try {
      return await fn(c.make(), c.label);
    } catch (e) {
      if (tier === 'critical') throw new CriticalTierFailure(e);
      errors.push(`${c.label}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  throw new Error(`Tutti i provider del tier '${tier}' hanno fallito:\n${errors.join('\n')}`);
}
