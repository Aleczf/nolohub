/**
 * Nolo Hub — guards.ts
 *
 * Difese deterministiche (hook pre-scrittura). Non sono prompt: sono codice
 * che lancia. Corrispondono alla protezione «hook pre-scrittura: blocca
 * tentativi di scrivere tasting_score» del blueprint.
 */

const SCORE_KEY_PATTERN = /score|punteggio|rating|voto|stars?/i;

export class ScoreWriteAttemptError extends Error {
  constructor(public readonly keyPath: string) {
    super(
      `Tentativo di scrivere una chiave punteggio via percorso agente: "${keyPath}". ` +
        `Lo score si inserisce solo dalla console umana (editorRepo.recordTasting).`,
    );
    this.name = 'ScoreWriteAttemptError';
  }
}

/**
 * Ispezione ricorsiva del payload GREZZO (prima del parse Zod): se compare
 * una chiave che assomiglia a un punteggio, il run abortisce. È volutamente
 * più larga dello schema: intercetta anche typo e alias creativi.
 */
export function assertNoScoreKeys(payload: unknown, path = '$'): void {
  if (payload === null || typeof payload !== 'object') return;
  if (Array.isArray(payload)) {
    payload.forEach((item, i) => assertNoScoreKeys(item, `${path}[${i}]`));
    return;
  }
  for (const [key, value] of Object.entries(payload as Record<string, unknown>)) {
    if (SCORE_KEY_PATTERN.test(key)) throw new ScoreWriteAttemptError(`${path}.${key}`);
    assertNoScoreKeys(value, `${path}.${key}`);
  }
}

/** Un attore agente non può presentarsi come umano, e viceversa. */
export function assertAgentActor(actor: string): asserts actor is `agent:${string}` {
  if (!actor.startsWith('agent:')) {
    throw new Error(`agentRepo richiede un attore 'agent:*', ricevuto: ${actor}`);
  }
}

export function assertHumanActor(actor: string): asserts actor is `human:${string}` {
  if (!actor.startsWith('human:')) {
    throw new Error(`editorRepo richiede un attore 'human:*', ricevuto: ${actor}`);
  }
}
