import { errorResponse, jsonResponse } from "../_shared/http.ts";
import {
  getGatewaySecrets,
  getRemoteOrder,
  parseEnvironment,
  synchronizeRemoteOrder,
  type LocalOrder,
} from "../_shared/mercadopago.ts";
import { createServiceClient } from "../_shared/supabase.ts";

function safeEqualHex(left: string, right: string): boolean {
  if (!/^[a-f0-9]{64}$/i.test(left) || !/^[a-f0-9]{64}$/i.test(right)) return false;
  let difference = 0;
  for (let index = 0; index < left.length; index += 1) {
    difference |= left.charCodeAt(index) ^ right.charCodeAt(index);
  }
  return difference === 0;
}

async function verifySignature(
  secret: string,
  dataId: string,
  requestId: string,
  signatureHeader: string | null,
): Promise<boolean> {
  if (!signatureHeader || requestId.length < 1 || requestId.length > 128) return false;
  const parts = new Map<string, string>(
    signatureHeader.split(",").map((part): [string, string] => {
      const [key, ...values] = part.trim().split("=");
      return [key, values.join("=")];
    }),
  );
  const timestamp = parts.get("ts");
  const providedHash = parts.get("v1");
  if (!timestamp || !/^\d{10}$/.test(timestamp) || !providedHash) return false;
  const timestampSeconds = Number(timestamp);
  const nowSeconds = Math.floor(Date.now() / 1000);
  if (timestampSeconds < nowSeconds - 900 || timestampSeconds > nowSeconds + 120) return false;

  const manifest = `id:${dataId.toLowerCase()};request-id:${requestId};ts:${timestamp};`;
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(manifest));
  const expectedHash = Array.from(new Uint8Array(signature), (byte) =>
    byte.toString(16).padStart(2, "0")
  ).join("");
  return safeEqualHex(expectedHash, providedHash);
}

Deno.serve(async (request: Request) => {
  if (request.method === "OPTIONS") return new Response("ok", { headers: {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info, x-signature, x-request-id",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
  } });
  if (request.method !== "POST") return errorResponse("Method not allowed.", 405);

  try {
    const url = new URL(request.url);
    const environment = parseEnvironment(url.searchParams.get("environment"));
    if (!environment) return errorResponse("Invalid payment environment.");
    const rawBody = await request.text();
    let body: unknown = null;
    if (rawBody) {
      try {
        body = JSON.parse(rawBody);
      } catch {
        return errorResponse("Invalid webhook payload.");
      }
    }
    const bodyData = body && typeof body === "object"
      ? (body as Record<string, unknown>).data
      : null;
    const bodyId = bodyData && typeof bodyData === "object"
      ? (bodyData as Record<string, unknown>).id
      : null;
    const dataId = url.searchParams.get("data.id") || url.searchParams.get("id") ||
      (typeof bodyId === "string" ? bodyId : "");
    const requestId = request.headers.get("x-request-id") || "";
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(dataId)) {
      return errorResponse("Invalid webhook order ID.");
    }
    const { webhookSecret } = getGatewaySecrets(environment);
    if (!await verifySignature(
      webhookSecret,
      dataId,
      requestId,
      request.headers.get("x-signature"),
    )) {
      return errorResponse("Invalid webhook signature.", 401);
    }

    const remote = await getRemoteOrder(dataId, environment);
    const externalReference = remote.external_reference;
    if (typeof externalReference !== "string" || !/^[1-9]\d{0,17}$/.test(externalReference)) {
      console.error("Signed Mercado Pago notification has an invalid external reference.", dataId);
      return jsonResponse({ ok: true, ignored: true });
    }
    const orderId = Number(externalReference);
    if (!Number.isSafeInteger(orderId)) return jsonResponse({ ok: true, ignored: true });

    const serviceClient = createServiceClient();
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
    const { data: row, error } = await serviceClient
      .from("store_orders")
      .select(orderFields)
      .eq("id", orderId)
      .maybeSingle();
    if (error) throw new Error("Could not load the referenced order.");
    if (!row) {
      console.error("Signed Mercado Pago notification references an unknown order.", orderId);
      return jsonResponse({ ok: true, ignored: true });
    }
    const order = row as LocalOrder;
    if (order.payment_provider !== "mercadopago" || order.payment_environment !== environment) {
      console.error("Mercado Pago notification environment/provider mismatch.", orderId);
      return jsonResponse({ ok: true, ignored: true });
    }

    const result = await synchronizeRemoteOrder(serviceClient, order, remote);
    return jsonResponse({ ok: true, status: result });
  } catch (error) {
    console.error("Mercado Pago webhook processing failed.", error);
    return errorResponse("Webhook processing failed; retry or reconcile from the admin panel.", 500);
  }
});
