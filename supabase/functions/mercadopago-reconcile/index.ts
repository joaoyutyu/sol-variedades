import { errorResponse, jsonResponse } from "../_shared/http.ts";
import { ensureRemoteOrder, type LocalOrder } from "../_shared/mercadopago.ts";
import { createServiceClient, getAuthenticatedUser, isAdmin } from "../_shared/supabase.ts";

const orderFields = [
  "id",
  "user_id",
  "customer_email",
  "items",
  "total",
  "status",
  "payment_provider",
  "payment_environment",
  "mercadopago_idempotency_key",
  "mercadopago_order_id",
  "created_at",
].join(",");

Deno.serve(async (request: Request) => {
  if (request.method === "OPTIONS") return new Response("ok", { headers: {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
  } });
  if (request.method !== "POST") return errorResponse("Method not allowed.", 405);

  try {
    const user = await getAuthenticatedUser(request);
    if (!user) return errorResponse("Authentication required.", 401);
    const serviceClient = createServiceClient();
    if (!await isAdmin(serviceClient, user.id)) {
      return errorResponse("Administrator access required.", 403);
    }

    const { data: orders, error } = await serviceClient
      .from("store_orders")
      .select(orderFields)
      .eq("status", "awaiting_payment")
      .eq("payment_provider", "mercadopago")
      .order("created_at", { ascending: true })
      .limit(100);
    if (error) throw new Error("Could not load pending Mercado Pago orders.");

    let paid = 0;
    let cancelled = 0;
    let pending = 0;
    const failures: Array<{ orderId: number; reason: string }> = [];
    for (const row of orders || []) {
      const order = row as LocalOrder;
      try {
        if (
          !order.mercadopago_order_id &&
          Date.parse(order.created_at) <= Date.now() - 24 * 60 * 60 * 1000
        ) {
          const { data, error } = await serviceClient.rpc(
            "cancel_unregistered_mercadopago_order",
            { p_order_id: order.id },
          );
          if (error || !data || data.ok !== true || data.status !== "cancelled") {
            throw new Error("Could not safely expire the unregistered payment order.");
          }
          cancelled += 1;
          continue;
        }
        const { result } = await ensureRemoteOrder(serviceClient, order);
        if (result === "paid") paid += 1;
        else if (result === "cancelled") cancelled += 1;
        else if (result === "pending") pending += 1;
        else failures.push({ orderId: order.id, reason: "Pagamento exige revisão manual." });
      } catch (error) {
        console.error("Mercado Pago order reconciliation failed.", order.id, error);
        failures.push({
          orderId: order.id,
          reason: error instanceof Error ? error.message : "Falha inesperada.",
        });
      }
    }

    return jsonResponse({
      ok: true,
      checked: (orders || []).length,
      paid,
      cancelled,
      pending,
      failures,
      limitReached: (orders || []).length === 100,
    });
  } catch (error) {
    console.error("Mercado Pago reconciliation failed.", error);
    const message = error instanceof Error ? error.message : "Could not reconcile orders.";
    return errorResponse(message, /Authentication/i.test(message) ? 401 : 500);
  }
});
