import type { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2";

export type PaymentEnvironment = "sandbox" | "production";

export type LocalOrder = {
  id: number;
  user_id?: string | null;
  customer_email: string | null;
  items: unknown;
  total: number | string;
  status: string;
  payment_provider: string;
  payment_environment: PaymentEnvironment;
  mercadopago_idempotency_key: string;
  mercadopago_order_id: string | null;
  created_at: string;
};

export type MercadoPagoOrder = Record<string, unknown>;

export function parseEnvironment(value: unknown): PaymentEnvironment | null {
  return value === "sandbox" || value === "production" ? value : null;
}

export function getGatewaySecrets(environment: PaymentEnvironment) {
  const suffix = environment === "sandbox" ? "TEST" : "LIVE";
  const accessToken = Deno.env.get(`MP_ACCESS_TOKEN_${suffix}`);
  const webhookSecret = Deno.env.get(`MP_WEBHOOK_SECRET_${suffix}`);
  if (!accessToken || !webhookSecret) {
    throw new Error(`Mercado Pago ${environment} credentials are not configured.`);
  }
  return { accessToken, webhookSecret };
}

export function amountToCents(value: unknown): bigint {
  const text = String(value);
  if (!/^(?:0|[1-9]\d*)(?:\.\d{1,2})?$/.test(text)) {
    throw new Error("Invalid server-side order amount.");
  }
  const [whole, fraction = ""] = text.split(".");
  return BigInt(whole) * 100n + BigInt(fraction.padEnd(2, "0"));
}

export function centsToAmount(cents: bigint): string {
  if (cents < 0n) throw new Error("Invalid payment amount.");
  return `${cents / 100n}.${String(cents % 100n).padStart(2, "0")}`;
}

async function gatewayRequest(
  path: string,
  environment: PaymentEnvironment,
  options: RequestInit = {},
): Promise<MercadoPagoOrder> {
  const { accessToken } = getGatewaySecrets(environment);
  const headers = new Headers(options.headers);
  headers.set("Authorization", `Bearer ${accessToken}`);
  headers.set("Accept", "application/json");
  if (options.body) headers.set("Content-Type", "application/json");
  const response = await fetch(`https://api.mercadopago.com${path}`, {
    ...options,
    headers,
  });
  const result: unknown = await response.json().catch(() => null);
  if (!response.ok || !result || typeof result !== "object" || Array.isArray(result)) {
    console.error("Mercado Pago API request failed.", response.status);
    throw new Error(`Mercado Pago API returned HTTP ${response.status}.`);
  }
  return result as MercadoPagoOrder;
}

export async function validateGatewayCredentials(
  environment: PaymentEnvironment,
): Promise<void> {
  const profile = await gatewayRequest("/users/me", environment);
  if (profile.site_id !== "MLB") {
    throw new Error("The Mercado Pago credential is not for a Brazil account.");
  }
}

export function validateRemoteOrder(
  remote: MercadoPagoOrder,
  local: LocalOrder,
  expectedGatewayOrderId?: string,
): void {
  if (
    typeof remote.id !== "string" ||
    (expectedGatewayOrderId && remote.id !== expectedGatewayOrderId) ||
    remote.type !== "online" ||
    remote.processing_mode !== "manual" ||
    remote.external_reference !== String(local.id) ||
    remote.country_code !== "BRA" ||
    remote.currency !== "BRL" ||
    amountToCents(remote.total_amount) !== amountToCents(local.total)
  ) {
    throw new Error("Mercado Pago order does not match the stored order.");
  }
}

export async function createRemoteOrder(
  order: LocalOrder,
): Promise<MercadoPagoOrder> {
  if (!order.customer_email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(order.customer_email)) {
    throw new Error("Order does not have a valid customer email.");
  }
  const amount = centsToAmount(amountToCents(order.total));
  return await gatewayRequest("/v1/orders", order.payment_environment, {
    method: "POST",
    headers: { "X-Idempotency-Key": order.mercadopago_idempotency_key },
    body: JSON.stringify({
      type: "online",
      processing_mode: "manual",
      capture_mode: "automatic_async",
      total_amount: amount,
      external_reference: String(order.id),
      expiration_time: "P1D",
      description: `Pedido SOL VARIEDADES #${order.id}`,
      payer: { email: order.customer_email },
      items: [{
        title: `Pedido SOL VARIEDADES #${order.id}`,
        unit_price: amount,
        quantity: 1,
      }],
    }),
  });
}

export async function getRemoteOrder(
  gatewayOrderId: string,
  environment: PaymentEnvironment,
): Promise<MercadoPagoOrder> {
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(gatewayOrderId)) {
    throw new Error("Invalid Mercado Pago order ID.");
  }
  return await gatewayRequest(`/v1/orders/${encodeURIComponent(gatewayOrderId)}`, environment);
}

async function callOrderRpc(
  serviceClient: SupabaseClient,
  functionName: string,
  args: Record<string, unknown>,
) {
  const { data, error } = await serviceClient.rpc(functionName, args);
  if (error) {
    console.error(`Supabase ${functionName} RPC failed.`, error.code);
    throw new Error("Could not update the order payment status.");
  }
  if (!data || data.ok !== true) {
    throw new Error(`Order update rejected: ${String(data?.reason || "unknown reason")}.`);
  }
  return data;
}

export async function synchronizeRemoteOrder(
  serviceClient: SupabaseClient,
  local: LocalOrder,
  remote: MercadoPagoOrder,
): Promise<"paid" | "cancelled" | "pending" | "review"> {
  validateRemoteOrder(remote, local);
  const gatewayOrderId = remote.id as string;
  await callOrderRpc(serviceClient, "register_mercadopago_order", {
    p_order_id: local.id,
    p_mercadopago_order_id: gatewayOrderId,
  });

  if (remote.status === "processed") {
    const payments = (remote.transactions as Record<string, unknown> | undefined)?.payments;
    if (!Array.isArray(payments)) {
      throw new Error("Processed Mercado Pago order has no payment details.");
    }
    const processedPayments = payments.filter((payment) =>
      payment && typeof payment === "object" &&
      (payment as Record<string, unknown>).status === "processed"
    ) as Record<string, unknown>[];
    if (processedPayments.length !== 1) {
      throw new Error("Processed Mercado Pago order has an unexpected payment count.");
    }
    const payment = processedPayments[0];
    if (
      typeof payment.id !== "string" ||
      amountToCents(remote.total_paid_amount) !== amountToCents(local.total) ||
      amountToCents(payment.paid_amount ?? payment.amount) !== amountToCents(local.total)
    ) {
      throw new Error("Mercado Pago payment amount does not match the order.");
    }
    await callOrderRpc(serviceClient, "confirm_mercadopago_order_payment", {
      p_order_id: local.id,
      p_mercadopago_order_id: gatewayOrderId,
      p_mercadopago_payment_id: payment.id,
      p_paid_amount: centsToAmount(amountToCents(payment.paid_amount ?? payment.amount)),
      p_country_code: remote.country_code,
      p_environment: local.payment_environment,
    });
    return "paid";
  }

  if (["cancelled", "expired", "failed"].includes(String(remote.status))) {
    const payments = (remote.transactions as Record<string, unknown> | undefined)?.payments;
    const hasProcessedPayment = Array.isArray(payments) && payments.some((payment) =>
      payment && typeof payment === "object" &&
      (payment as Record<string, unknown>).status === "processed"
    );
    if (amountToCents(remote.total_paid_amount ?? "0") === 0n && !hasProcessedPayment) {
      await callOrderRpc(serviceClient, "cancel_mercadopago_unpaid_order", {
        p_order_id: local.id,
        p_mercadopago_order_id: gatewayOrderId,
        p_environment: local.payment_environment,
      });
      return "cancelled";
    }
    console.error("Terminal Mercado Pago order has payment activity and needs review.", local.id);
    return "review";
  }

  if (["refunded", "charged_back"].includes(String(remote.status))) {
    console.error("Mercado Pago order requires refund or chargeback review.", local.id, remote.status);
    return "review";
  }

  return "pending";
}

export async function ensureRemoteOrder(
  serviceClient: SupabaseClient,
  local: LocalOrder,
): Promise<{ remote: MercadoPagoOrder; result: "paid" | "cancelled" | "pending" | "review" }> {
  const remote = local.mercadopago_order_id
    ? await getRemoteOrder(local.mercadopago_order_id, local.payment_environment)
    : await createRemoteOrder(local);
  validateRemoteOrder(remote, local, local.mercadopago_order_id || undefined);
  const result = await synchronizeRemoteOrder(serviceClient, local, remote);
  return { remote, result };
}
