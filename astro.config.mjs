import { defineConfig } from 'astro/config';
import vercel from '@astrojs/vercel';

// Sito statico: tutte le pagine sono prerenderizzate al build.
// L'adapter Vercel serve solo per l'endpoint /api/subscribe (Beehiiv),
// che dichiara `prerender = false` ed è l'unica route on-demand.
export default defineConfig({
  output: 'static',
  adapter: vercel(),
  site: 'https://nolohub.vercel.app', // aggiornare quando il dominio è deciso
  trailingSlash: 'never',
});
