/**
 * Tranche 3 — guardie deterministiche di AG-1b e fact-check.
 * Copiato verbatim da nolohub-tranche3/tests/tranche3-guards.test.ts (cowork):
 * gli import puntano già ai path reali di questo repo, nessun adattamento
 * necessario.
 *
 * Non copiato: tests/migration-0004.test.ts (testa la migrazione 0004,
 * discarded — AG-1b riusa lo schema v2 esistente, nessuna migrazione nuova).
 */
import { describe, it, expect } from "vitest";
import { productMatches, validatePriceExtraction } from "../src/agents/ag1b-prices/extract";
import { anchorVerdict, normalizeForMatch } from "../src/agents/fc-factcheck/verify";

const base = { product_name: "Noughty Sparkling", producer: "Thomson & Scott" };

describe("AG-1b · match del prodotto", () => {
  it("matcha il prodotto atteso", () => {
    expect(productMatches("Noughty Sparkling Chardonnay", "Thomson & Scott", "Noughty Sparkling Chardonnay Alcohol-Free 75cl").matched).toBe(true);
  });
  it("non matcha un prodotto diverso", () => {
    expect(productMatches("Noughty Sparkling", "Thomson & Scott", "Lyre's Italian Spritz Non-Alcoholic").matched).toBe(false);
  });
});

describe("AG-1b · validatePriceExtraction", () => {
  const V = (ext: any) => validatePriceExtraction(ext, base);

  it("accetta un prezzo EUR valido con evidenza", () => {
    const r = V({ availability: "in_stock", price_eur: 24.9, currency: "EUR", evidence: "Prezzo 24,90 € IVA inclusa", product_on_page: "Noughty Sparkling Chardonnay", confidence: 0.9 });
    expect(r.ok && r.price_eur).toBe(24.9);
  });
  it("rifiuta valuta non EUR", () => {
    expect(V({ availability: "in_stock", price_eur: 24.9, currency: "USD", evidence: "$24.90", product_on_page: "Noughty Sparkling", confidence: 0.9 }).ok).toBe(false);
  });
  it("rifiuta prezzo fuori bounds", () => {
    expect(V({ availability: "in_stock", price_eur: 850, currency: "EUR", evidence: "850 €", product_on_page: "Noughty Sparkling", confidence: 0.9 }).ok).toBe(false);
  });
  it("rifiuta evidenza senza le cifre del prezzo", () => {
    expect(V({ availability: "in_stock", price_eur: 24.9, currency: "EUR", evidence: "disponibile subito", product_on_page: "Noughty Sparkling", confidence: 0.9 }).ok).toBe(false);
  });
  it("rifiuta il prodotto sbagliato anche con prezzo valido", () => {
    expect(V({ availability: "in_stock", price_eur: 24.9, currency: "EUR", evidence: "24,90 €", product_on_page: "Prosecco DOC Villa Sandi", confidence: 0.9 }).ok).toBe(false);
  });
  it("rifiuta confidence sotto soglia", () => {
    expect(V({ availability: "in_stock", price_eur: 24.9, currency: "EUR", evidence: "24,90 €", product_on_page: "Noughty Sparkling", confidence: 0.6 }).ok).toBe(false);
  });
  it("rifiuta availability unknown", () => {
    expect(V({ availability: "unknown", price_eur: null, currency: null, evidence: "ambiguo", product_on_page: "Noughty Sparkling", confidence: 0.9 }).ok).toBe(false);
  });
  it("accetta out_of_stock senza prezzo (listing valido)", () => {
    const r = V({ availability: "out_of_stock", price_eur: null, currency: null, evidence: "Esaurito", product_on_page: "Noughty Sparkling Chardonnay", confidence: 0.9 });
    expect(r.ok && r.price_eur).toBe(null);
  });
  it("rifiuta in_stock senza prezzo (incoerente)", () => {
    expect(V({ availability: "in_stock", price_eur: null, currency: null, evidence: "disponibile", product_on_page: "Noughty Sparkling", confidence: 0.9 }).ok).toBe(false);
  });
  it("registra delisted come dato", () => {
    const r = V({ availability: "delisted", price_eur: null, currency: null, evidence: "404", product_on_page: "Noughty Sparkling", confidence: 0.9 });
    expect(r.ok && r.availability).toBe("delisted");
  });
  it("rifiuta più di due decimali", () => {
    expect(V({ availability: "in_stock", price_eur: 24.905, currency: "EUR", evidence: "24,905 €", product_on_page: "Noughty Sparkling", confidence: 0.9 }).ok).toBe(false);
  });
});

describe("FC · anchorVerdict (la citazione deve esistere nella fonte)", () => {
  const src = "Il decreto interministeriale del 29 dicembre 2025 consente la dealcolazione in Italia. La produzione è cresciuta del 90% nel 2026.";

  it("mantiene 'confermata' se la citazione è nel testo", () => {
    expect(anchorVerdict({ verdict: "confermata", supporting_quote: "cresciuta del 90% nel 2026", note: "" }, src).verdict).toBe("confermata");
  });
  it("declassa una citazione inventata", () => {
    expect(anchorVerdict({ verdict: "confermata", supporting_quote: "cresciuta del 300% nel 2026", note: "" }, src).verdict).toBe("verifica inattendibile");
  });
  it("declassa un verdetto senza citazione", () => {
    expect(anchorVerdict({ verdict: "smentita", supporting_quote: "", note: "" }, src).verdict).toBe("verifica inattendibile");
  });
  it("declassa una citazione oltre 12 parole", () => {
    const long = "Il decreto interministeriale del 29 dicembre 2025 consente la dealcolazione in Italia oggi domani";
    expect(anchorVerdict({ verdict: "confermata", supporting_quote: long, note: "" }, src).verdict).toBe("verifica inattendibile");
  });
  it("è robusto a caporali e trattini tipografici", () => {
    expect(anchorVerdict({ verdict: "confermata", supporting_quote: "29 dicembre 2025", note: "" }, "Decreto del «29 dicembre 2025».").verdict).toBe("confermata");
  });
  it("normalizeForMatch non tocca le cifre", () => {
    expect(normalizeForMatch("90%")).toContain("90");
  });
});
