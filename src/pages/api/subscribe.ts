import type { APIRoute } from 'astro';

export const prerender = false; // unica route on-demand del sito

/**
 * POST /api/subscribe { email }
 * Inoltra l'iscrizione a Beehiiv. La API key vive solo lato server.
 * ENV richieste: BEEHIIV_API_KEY, BEEHIIV_PUBLICATION_ID.
 */
export const POST: APIRoute = async ({ request }) => {
  let email: unknown;
  try {
    ({ email } = await request.json());
  } catch {
    return json({ error: 'invalid_body' }, 400);
  }

  if (typeof email !== 'string' || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return json({ error: 'invalid_email' }, 400);
  }

  const apiKey = import.meta.env.BEEHIIV_API_KEY;
  const pubId = import.meta.env.BEEHIIV_PUBLICATION_ID;
  if (!apiKey || !pubId) {
    return json({ error: 'not_configured' }, 503);
  }

  const res = await fetch(
    `https://api.beehiiv.com/v2/publications/${pubId}/subscriptions`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        email,
        reactivate_existing: true,
        utm_source: 'nolohub-sito',
      }),
    },
  );

  if (!res.ok) return json({ error: 'upstream_error' }, 502);
  return json({ ok: true }, 200);
};

function json(body: object, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}
