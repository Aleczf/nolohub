/**
 * Nolo Hub — client.ts
 * Client libSQL unico. Produzione: Turso. Sviluppo: file locale,
 * così `npm run dev` non richiede credenziali né rete.
 */

import { createClient, type Client } from '@libsql/client';

let _db: Client | null = null;

function env(name: string): string | undefined {
  // Astro espone import.meta.env; gli script Node usano process.env.
  // @ts-expect-error import.meta.env esiste solo in contesto Vite/Astro
  return (typeof import.meta !== 'undefined' && import.meta.env?.[name]) || process.env[name];
}

export function db(): Client {
  if (_db) return _db;

  const url = env('TURSO_DATABASE_URL');
  const authToken = env('TURSO_AUTH_TOKEN');

  if (url) {
    _db = createClient({ url, authToken });
  } else if (env('NODE_ENV') !== 'production') {
    _db = createClient({ url: 'file:./.data/dev.db' });
  } else {
    throw new Error('TURSO_DATABASE_URL mancante in produzione');
  }
  return _db;
}

/** ID prefissati, ordinabili per creazione grazie al timestamp iniziale. */
export function newId(
  prefix: 'pdr' | 'prd' | 'tst' | 'rtl' | 'lst' | 'obs' | 'cor' | 'lic' | 'aud' | 'art' | 'rev',
): string {
  const t = Date.now().toString(36);
  const r = crypto.randomUUID().replaceAll('-', '').slice(0, 12);
  return `${prefix}_${t}${r}`;
}
