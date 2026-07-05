/**
 * Nolo Hub — src/pages/api/editor.ts
 *
 * L'endpoint della console umana. È il SOLO percorso di rete verso
 * editorRepo: degustazioni, verifica ABV, pubblicazioni.
 *
 * Custodia della chiave: EDITOR_TOKEN vive solo nelle env Vercel e nel
 * telefono/browser di Alessandro. Non entra in n8n, non entra negli env
 * dei workflow agentici, non compare in nessun prompt. La separazione
 * uomo/macchina qui non è un permesso: è chi possiede il segreto.
 *
 * Vercel: nessuna config extra — stesso meccanismo dell'endpoint Beehiiv.
 */

export const prerender = false;

import type { APIRoute } from 'astro';
import { timingSafeEqual } from 'node:crypto';
import { editorRepo, readRepo } from '../../data/repository';

const ACTOR = 'human:alessandro' as const;

function env(name: string): string | undefined {
  // @ts-expect-error import.meta.env è disponibile in build Astro
  return import.meta.env?.[name] ?? process.env[name];
}

function authorized(request: Request): boolean {
  const secret = env('EDITOR_TOKEN');
  if (!secret || secret.length < 24) return false; // token corto = console spenta
  const provided = (request.headers.get('authorization') ?? '').replace(/^Bearer\s+/i, '');
  const a = Buffer.from(provided);
  const b = Buffer.from(secret);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Il sito è statico: dopo una pubblicazione serve il rebuild. Fire-and-forget. */
function triggerDeploy(): void {
  const url = env('VERCEL_DEPLOY_HOOK_URL');
  if (!url) return;
  void fetch(url, { method: 'POST' }).catch(() => {});
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
  });
}

export const GET: APIRoute = () => json({ error: 'method not allowed' }, 405);

export const POST: APIRoute = async ({ request }) => {
  if (!authorized(request)) return json({ error: 'non autorizzato' }, 401);

  let action: string;
  let payload: Record<string, unknown>;
  try {
    const body = await request.json();
    action = String(body.action ?? '');
    payload = (body.payload ?? {}) as Record<string, unknown>;
  } catch {
    return json({ error: 'body JSON non valido' }, 400);
  }

  try {
    switch (action) {
      // --- letture per la console ---
      case 'list_drafts':
        return json(await readRepo.listDrafts());

      case 'list_published': {
        const rows = await readRepo.listPublishedProducts();
        // slim: quanto serve al picker, niente di più
        return json(
          rows.map((r) => ({
            id: r.id, slug: r.slug, name: r.name,
            producer: r.producer_name, current_score: r.current_score,
          })),
        );
      }

      // --- Gate 1 + pubblicazione prodotto ---
      case 'verify_abv':
        await editorRepo.verifyAbv(String(payload.product_id), String(payload.source), ACTOR);
        return json({ ok: true });

      case 'publish_product':
        await editorRepo.publishProduct(String(payload.product_id), ACTOR);
        triggerDeploy();
        return json({ ok: true, deploy: 'rebuild avviato' });

      // --- il giudizio: due atti espliciti, mai uno solo ---
      case 'record_tasting': {
        const id = await editorRepo.recordTasting(payload, ACTOR);
        return json({ ok: true, tasting_id: id });
      }

      case 'publish_tasting':
        await editorRepo.publishTasting(String(payload.tasting_id), ACTOR);
        triggerDeploy();
        return json({ ok: true, deploy: 'rebuild avviato' });

      default:
        return json({ error: `azione sconosciuta: ${action}` }, 400);
    }
  } catch (e) {
    // Gli errori dei guard/trigger sono messaggi parlanti: passali alla UI.
    return json({ error: e instanceof Error ? e.message : 'errore' }, 422);
  }
};
