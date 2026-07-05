/**
 * Nolo Hub — src/agents/harness/observability.ts
 *
 * Langfuse sul boundary delle chiamate modello. Wrapper manuale e
 * portabile: ogni chiamata LLM passa da qui con run_id (correlazione
 * Inngest), agente, tier e modello effettivo — così quando qualcosa
 * si rompe la domanda «quale componente dell'harness mancava?» ha
 * una risposta osservabile, non una congettura.
 *
 * Se le chiavi Langfuse mancano, il wrapper degrada a no-op logging:
 * l'osservabilità non deve mai essere il motivo per cui un run fallisce.
 */

import { Langfuse } from 'langfuse';

let _lf: Langfuse | null | undefined;

function lf(): Langfuse | null {
  if (_lf !== undefined) return _lf;
  const pk = process.env.LANGFUSE_PUBLIC_KEY;
  const sk = process.env.LANGFUSE_SECRET_KEY;
  _lf = pk && sk
    ? new Langfuse({ publicKey: pk, secretKey: sk, baseUrl: process.env.LANGFUSE_HOST })
    : null;
  return _lf;
}

export interface TraceMeta {
  runId?: string;
  agent: string;          // 'AG-1'
  tier: string;           // 'bulk' | 'medium' | 'critical'
  action: string;         // 'product.extract'
}

export async function observed<T>(
  meta: TraceMeta,
  input: unknown,
  fn: () => Promise<{ result: T; modelLabel: string }>,
): Promise<T> {
  const client = lf();
  const trace = client?.trace({
    name: `${meta.agent}/${meta.action}`,
    metadata: { runId: meta.runId, tier: meta.tier },
  });
  const span = trace?.span({ name: meta.action, input });

  const t0 = Date.now();
  try {
    const { result, modelLabel } = await fn();
    span?.end({ output: result, metadata: { model: modelLabel, ms: Date.now() - t0 } });
    return result;
  } catch (e) {
    span?.end({
      level: 'ERROR',
      statusMessage: e instanceof Error ? e.message : String(e),
      metadata: { ms: Date.now() - t0 },
    });
    throw e;
  } finally {
    await client?.flushAsync().catch(() => {});
  }
}
