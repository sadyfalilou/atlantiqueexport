import { describe, expect, it } from "vitest";
import { isPlausibleFullName, MAX_PREORDER_QUANTITY } from "./preorder";

describe("isPlausibleFullName", () => {
  it("accepte un nom complet, avec accents et traits d'union", () => {
    expect(isPlausibleFullName("Cheikh Fall")).toBe(true);
    expect(isPlausibleFullName("Marie-Ève Lévesque")).toBe(true);
    expect(isPlausibleFullName("Jean d'Arc")).toBe(true);
  });

  it("refuse une suite de lettres sans espace", () => {
    expect(isPlausibleFullName("PSaZYDMOyXbIPQHnzqA")).toBe(false);
    expect(isPlausibleFullName("Fallou")).toBe(false);
  });

  it("refuse les chiffres et les symboles", () => {
    expect(isPlausibleFullName("Cheikh 2 Fall")).toBe(false);
    expect(isPlausibleFullName("Cheikh <b>Fall</b>")).toBe(false);
  });
});

describe("MAX_PREORDER_QUANTITY", () => {
  it("reste une quantité de particulier", () => {
    expect(MAX_PREORDER_QUANTITY).toBeLessThanOrEqual(10);
  });
});
