import { errorResponse, jsonResponse } from "../_shared/http.ts";
import {
  ensureRemoteOrder,
  getGatewaySecrets,
  parseEnvironment,
  validateGatewayCredentials,
  type LocalOrder,
} from "../_shared/mercadopago.ts";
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

    const body: unknown = await request.json().catch(() => null);
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return errorResponse("Invalid request body.");
    }
    const action = (body as Record<string, unknown>).action;
    const serviceClient = createServiceClient();

    if (action === "status") {
      if (!await isAdmin(serviceClient, user.id)) {
        return errorResponse("Administrator access required.", 403);
      }
      const environment = parseEnvironment((body as Record<string, unknown>).environment);
      if (!environment) return errorResponse("Invalid payment environment.");
      getGatewaySecrets(environment);
      await validateGatewayCredentials(environment);
      return jsonResponse({ ok: true, configured: true, environment });
    }

    if (action !== "create") return errorResponse("Unsupported action.");
    const orderId = (body as Record<string, unknown>).orderId;
    if (!Number.isSafeInteger(orderId) || Number(orderId) < 1) {
      return errorResponse("Invalid order ID.");
    }

    const { data: order, error } = await serviceClient
      .from("store_orders")
      .select(orderFields)
      .eq("id", Number(orderId))
      .eq("user_id", user.id)
      .maybeSingle();
    if (error) throw new Error("Could not load the order.");
    if (!order) return errorResponse("Order not found.", 404);
    const localOrder = order as LocalOrder;
    if (
      localOrder.payment_provider !== "mercadopago" ||
      !parseEnvironment(localOrder.payment_environment)
    ) {
      return errorResponse("This order is not payable through Mercado Pago.", 409);
    }
    if (localOrder.status === "paid") {
      return jsonResponse({ ok: true, paid: true, status: "paid" });
    }
    if (localOrder.status === "cancelled") {
      return jsonResponse({ ok: true, cancelled: true, status: "cancelled" });
    }
    if (localOrder.status !== "awaiting_payment") {
      return errorResponse("This order is not awaiting payment.", 409);
    }
    if (
      !localOrder.mercadopago_order_id &&
      Date.parse(localOrder.created_at) <= Date.now() - 24 * 60 * 60 * 1000
    ) {
      const { data: cancelledOrder, error: cancelError } = await serviceClient.rpc(
        "cancel_unregistered_mercadopago_order",
        { p_order_id: localOrder.id },
      );
      if (cancelError || !cancelledOrder || cancelledOrder.ok !== true) {
        throw new Error("Could not safely expire the unregistered payment order.");
      }
      return jsonResponse({ ok: true, cancelled: true, status: "cancelled" });
    }

    const { remote, result } = await ensureRemoteOrder(serviceClient, localOrder);
    if (result === "paid") {
      return jsonResponse({ ok: true, paid: true, status: "paid" });
    }
    if (result === "cancelled") {
      return jsonResponse({ ok: true, cancelled: true, status: "cancelled" });
    }
    if (result === "review") {
      return errorResponse("This Mercado Pago order needs administrator review.", 409);
    }
    const checkoutUrl = remote.checkout_url;
    if (typeof checkoutUrl !== "string") {
      throw new Error("Mercado Pago did not return a checkout URL.");
    }
    const parsedUrl = new URL(checkoutUrl);
    const host = parsedUrl.hostname.toLowerCase();
    if (
      parsedUrl.protocol !== "https:" ||
      !(host === "mercadopago.com" || host.endsWith(".mercadopago.com") ||
        host === "mercadopago.com.br" || host.endsWith(".mercadopago.com.br"))
    ) {
      throw new Error("Mercado Pago returned an untrusted checkout URL.");
    }
    return jsonResponse({ ok: true, checkoutUrl });
  } catch (error) {
    console.error("Mercado Pago checkout request failed.", error);
    const message = error instanceof Error ? error.message : "Unexpected payment error.";
    const status = /not configured|not for a Brazil account|credential|HTTP 401|HTTP 403/i.test(message)
      ? 400
      : 500;
    return errorResponse(message, status);
  }
});
