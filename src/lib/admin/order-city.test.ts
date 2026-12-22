import { describe, expect, it } from "vitest";
import { stockCodeForCity } from "./order-city";

describe("stockCodeForCity", () => {
  it("prend le stock de Québec pour la ville de Québec, peu importe la casse ou les accents", () => {
    expect(stockCodeForCity("Québec")).toBe("QC");
    expect(stockCodeForCity("  québec ")).toBe("QC");
    expect(stockCodeForCity("QUEBEC")).toBe("QC");
  });

  it("prend le stock de Montréal pour toute autre ville", () => {
    expect(stockCodeForCity("Montréal")).toBe("MTL");
    expect(stockCodeForCity("Longueuil")).toBe("MTL");
    expect(stockCodeForCity("Beauharnois")).toBe("MTL");
  });
});
