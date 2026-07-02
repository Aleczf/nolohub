const dateFmt = new Intl.DateTimeFormat('it-IT', {
  day: 'numeric',
  month: 'long',
  year: 'numeric',
});

export function formatDate(iso: string): string {
  return dateFmt.format(new Date(iso));
}

export function formatPrezzo(eur: number | null): string {
  if (eur === null) return 'n.d.';
  return `${eur.toFixed(2).replace('.', ',')} €`;
}

export function formatAbv(abv: number): string {
  return `${abv.toFixed(1).replace('.', ',')}% vol`;
}

export const CATEGORY_LABEL: Record<string, string> = {
  'vino-dealcolato': 'Vino dealcolato',
  'birra': 'Birra',
  'spirit-alternativo': 'Spirit alternativo',
  'proxy': 'Proxy',
  'kombucha': 'Kombucha',
  'fermentato': 'Fermentato',
  'botanico': 'Botanico',
  'shrub': 'Shrub',
};

export const ORIGIN_LABEL: Record<string, string> = {
  dealcolato: 'Dealcolato',
  nativo: 'Nativo analcolico',
};

export const FORMAT_LABEL: Record<string, string> = {
  bottiglia: 'Bottiglia',
  lattina: 'Lattina',
  'ready-to-drink': 'Ready to drink',
};
