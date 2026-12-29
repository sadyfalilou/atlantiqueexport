import { describe, expect, it } from "vitest";
import { currentPriceCents, isOnSale } from "./sale";

describe("prix de solde", () => {
  it("garde le prix de détail quand le format n'est pas en solde", () => {
    expect(
      currentPriceCents({
        retailPriceCents: 2199,
        salePriceCents: 1999,
        isOnSale: false,
      }),
    ).toBe(2199);
  });

  it("applique le prix de solde quand le format est en solde", () => {
    expect(
      currentPriceCents({
        retailPriceCents: 2199,
        salePriceCents: 1799,
        isOnSale: true,
      }),
    ).toBe(1799);
    expect(
      isOnSale({
        retailPriceCents: 2199,
        salePriceCents: 1799,
        isOnSale: true,
      }),
    ).toBe(true);
  });

  it("ne met pas en solde un format coché sans prix de solde", () => {
    expect(
      currentPriceCents({
        retailPriceCents: 2199,
        salePriceCents: null,
        isOnSale: true,
      }),
    ).toBe(2199);
    expect(
      isOnSale({
        retailPriceCents: 2199,
        salePriceCents: null,
        isOnSale: true,
      }),
    ).toBe(false);
  });
});
