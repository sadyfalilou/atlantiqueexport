import { describe, expect, it, vi, beforeEach } from "vitest";

const calls: Array<{ fn: string; args: unknown }> = [];
let rpcResult: { data: unknown; error: { message: string } | null } = { data: { old_total: 0, new_total: 0, paid: 0 }, error: null };

const LINE_A = "f8ddc92e-9c79-41ca-848a-e2a043b16c54";
const LINE_B = "8efabee8-dede-465d-a169-a319b2856a12";
const NEW = "1883662f-ff6e-4c02-b547-7836a729967e";
const ORDER = "11111111-2222-4333-8444-555555555555";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/resend", () => ({ queueEmail: vi.fn() }));
vi.mock("@/lib/resend/order-emails", () => ({ queueOrderStatusEmail: vi.fn(), queuePaymentConfirmedEmail: vi.fn(), isNotifiableStatus: () => false, queueAdminNewOrderEmail: vi.fn(), queueOrderPlacedEmails: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({ redirect: vi.fn() }));
vi.mock("@/lib/supabase/auth", () => ({
  getStaffMember: async () => ({ userId: "u1", roles: ["super_admin"] }),
  hasRole: (m: { roles: string[] }, ...r: string[]) => r.some((x) => m.roles.includes(x)),
  logAdminAction: vi.fn(),
  createSessionClient: vi.fn(),
}));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from: (table: string) => {
      const chain: Record<string, unknown> = {};
      const self = () => chain;
      chain.select = self; chain.eq = self; chain.limit = self; chain.order = self;
      chain.maybeSingle = async () => ({ data: { order_number: "AE-TEST", total_cents: 4398 } });
      chain.then = (res: (v: unknown) => unknown) => res({
        data: table === "order_items" ? [{ variant_id: LINE_A, quantity: 2 }, { variant_id: LINE_B, quantity: 1 }] : [],
      });
      return chain;
    },
    rpc: async (fn: string, args: unknown) => { calls.push({ fn, args }); return rpcResult; },
  }),
}));

import { updateOrderItemsAction } from "./admin";

function form(fields: Record<string, string>) {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.set(k, v);
  return fd;
}

beforeEach(() => { calls.length = 0; rpcResult = { data: { old_total: 4398, new_total: 4797, paid: 0 }, error: null }; });

describe("updateOrderItemsAction", () => {
  it("envoie les quantités modifiées, les retraits et les changements de format", async () => {
    const r = await updateOrderItemsAction({ status: "idle" }, form({
      orderId: ORDER,
      [`qty_${LINE_A}`]: "3",
      [`qty_${LINE_B}`]: "1",
      [`remove_${LINE_B}`]: "on",
      [`variant_${LINE_A}`]: NEW,
    }));
    expect(r.status).toBe("saved");
    const payload = (calls[0].args as { p_items: Array<{ variant_id: string; quantity: number }> }).p_items;
    const byId = Object.fromEntries(payload.map((p) => [p.variant_id, p.quantity]));
    expect(byId[LINE_A]).toBe(0);
    expect(byId[NEW]).toBe(3);
    expect(byId[LINE_B]).toBe(0);
  });

  it("refuse une quantité invalide sans rien envoyer", async () => {
    const r = await updateOrderItemsAction({ status: "idle" }, form({ orderId: ORDER, [`qty_${LINE_A}`]: "abc" }));
    expect(r.status).toBe("error");
    expect(calls.length).toBe(0);
  });

  it("refuse une commande vidée de tous ses articles", async () => {
    const r = await updateOrderItemsAction({ status: "idle" }, form({
      orderId: ORDER, [`qty_${LINE_A}`]: "0", [`qty_${LINE_B}`]: "0",
    }));
    expect(r.status).toBe("error");
    expect(calls.length).toBe(0);
  });

  it("affiche l'erreur de la base telle quelle (stock insuffisant)", async () => {
    rpcResult = { data: null, error: { message: "Stock insuffisant : 96 demandé(s), 2 disponible(s)" } };
    const r = await updateOrderItemsAction({ status: "idle" }, form({ orderId: ORDER, [`qty_${LINE_A}`]: "100" }));
    expect(r).toEqual({ status: "error", message: "Stock insuffisant : 96 demandé(s), 2 disponible(s)" });
  });
});
