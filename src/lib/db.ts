import { SchedaSchema, ArticoloSchema, type Scheda, type Articolo } from './schemas';
import schedeSeed from '../data/schede.seed.json';
import articoliSeed from '../data/articoli.seed.json';

/**
 * Il sito legge da Turso AL BUILD TIME (generazione statica).
 * Se TURSO_DATABASE_URL non è configurato (sviluppo locale, primo deploy),
 * il fallback sono i seed in src/data — stessi schemi, stessa validazione.
 * Solo record con status = 'published' arrivano qui: il gate largo in
 * ingresso / stretto in pubblicazione vive a monte, nel database.
 */

const hasTurso =
  !!import.meta.env.TURSO_DATABASE_URL && !!import.meta.env.TURSO_AUTH_TOKEN;

async function fromTurso<T>(sql: string, parse: (row: unknown) => T): Promise<T[]> {
  const { createClient } = await import('@libsql/client');
  const client = createClient({
    url: import.meta.env.TURSO_DATABASE_URL,
    authToken: import.meta.env.TURSO_AUTH_TOKEN,
  });
  const result = await client.execute(sql);
  return result.rows.map((row) =>
    parse({
      ...row,
      abbinamenti: JSON.parse((row.abbinamenti as string) ?? '[]'),
      schede_correlate: JSON.parse((row.schede_correlate as string) ?? '[]'),
    }),
  );
}

export async function getSchede(): Promise<Scheda[]> {
  const rows = hasTurso
    ? await fromTurso(
        `SELECT slug, nome, produttore, category, origin_type, format,
                abv, prezzo_eur, shelf_life, body_compensation, profilo,
                abbinamenti, fonte, score, tasting_note, published_at
         FROM schede WHERE status = 'published'
         ORDER BY published_at DESC`,
        (r) => SchedaSchema.parse(r),
      )
    : schedeSeed.map((r) => SchedaSchema.parse(r));
  return rows;
}

export async function getArticoli(): Promise<Articolo[]> {
  const rows = hasTurso
    ? await fromTurso(
        `SELECT slug, titolo, occhiello, autore, body_html,
                schede_correlate, published_at
         FROM articoli WHERE status = 'published'
         ORDER BY published_at DESC`,
        (r) => ArticoloSchema.parse(r),
      )
    : articoliSeed.map((r) => ArticoloSchema.parse(r));
  return rows;
}

export async function getScheda(slug: string): Promise<Scheda | undefined> {
  return (await getSchede()).find((s) => s.slug === slug);
}

export async function getArticolo(slug: string): Promise<Articolo | undefined> {
  return (await getArticoli()).find((a) => a.slug === slug);
}
