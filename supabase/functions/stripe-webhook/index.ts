import { createClient } from "npm:@supabase/supabase-js@2.117.3";
import { corsHeaders as supabaseCorsHeaders } from "npm:@supabase/supabase-js@2.117.3/cors";

const corsHeaders = {
  ...supabaseCorsHeaders,
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "content-type, stripe-signature",
};

type StripeSession = {
  id?: string;
  status?: "open" | "complete" | "expired";
  payment_status?: "paid" | "unpaid" | "no_payment_required";
  metadata?: { checkout_id?: string };
  client_reference_id?: string;
};

type StripeEvent = {
  type?: string;
  data?: { object?: StripeSession };
};

function jsonResponse(status: number, body: unknown) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

async function verifyStripeSignature(payload: string, signatureHeader: string, webhookSecret: string) {
  const parts = signatureHeader.split(",");
  const timestamp = parts.find((part) => part.startsWith("t="))?.slice(2);
  const signatures = parts.filter((part) => part.startsWith("v1=")).map((part) => part.slice(3));
  const timestampNumber = Number(timestamp);
  if (!timestamp || !Number.isFinite(timestampNumber) || signatures.length === 0) return false;
  if (Math.abs(Date.now() / 1000 - timestampNumber) > 300) return false;

  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(webhookSecret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const digest = new Uint8Array(await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(`${timestamp}.${payload}`),
  ));
  const expected = [...digest].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  return signatures.some((signature) => {
    if (signature.length !== expected.length) return false;
    let difference = 0;
    for (let index = 0; index < expected.length; index += 1) {
      difference |= signature.charCodeAt(index) ^ expected.charCodeAt(index);
    }
    return difference === 0;
  });
}

async function fulfillCheckout(
  adminClient: ReturnType<typeof createClient>,
  checkoutId: string,
  sessionId: string,
) {
  const { data: checkout, error: checkoutError } = await adminClient
    .from("paymongo_checkouts")
    .select("id, provider, status, payload, order_ids, checkout_session_id")
    .eq("id", checkoutId)
    .eq("provider", "stripe")
    .maybeSingle();
  if (checkoutError) throw new Error(`Could not read the checkout record: ${checkoutError.message}`);
  if (!checkout || checkout.checkout_session_id !== sessionId) {
    throw new Error("Stripe session does not match the checkout record.");
  }
  if (checkout.status === "fulfilled" && checkout.order_ids?.length) return;
  if (checkout.status === "failed" || checkout.status === "expired") {
    throw new Error("A Stripe payment arrived for a checkout that is no longer payable.");
  }

  const { error: statusError } = await adminClient
    .from("paymongo_checkouts")
    .update({ status: "paid", updated_at: new Date().toISOString() })
    .eq("id", checkoutId)
    .in("status", ["pending", "paid"]);
  if (statusError) throw new Error(`Could not record Stripe payment: ${statusError.message}`);

  const rpcName = checkout.payload?.kind === "auction_payment"
    ? "fulfill_stripe_auction_order"
    : "fulfill_stripe_checkout";
  const { data, error } = await adminClient.rpc(rpcName, { p_checkout_id: checkoutId });
  if (error) throw new Error(`Stripe payment succeeded, but order fulfillment failed: ${error.message}`);
  const result = Array.isArray(data) ? data[0] : data;
  if (!Array.isArray(result?.order_ids) || result.order_ids.length === 0) {
    throw new Error("Stripe payment succeeded, but no orders were returned for fulfillment.");
  }
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return Response.json({ ok: true }, { headers: corsHeaders });
  }
  if (req.method !== "POST") return jsonResponse(405, { error: "Method not allowed." });

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  const webhookSecret = Deno.env.get("STRIPE_WEBHOOK_SECRET");
  if (!supabaseUrl || !serviceRoleKey || !webhookSecret) {
    return jsonResponse(500, { error: "Stripe webhook server configuration is incomplete." });
  }

  const rawBody = await req.text();
  const signature = req.headers.get("Stripe-Signature") || "";
  try {
    if (!(await verifyStripeSignature(rawBody, signature, webhookSecret))) {
      return jsonResponse(400, { error: "Invalid Stripe webhook signature." });
    }
  } catch (error) {
    console.error("Could not verify Stripe webhook signature:", error);
    return jsonResponse(500, { error: "Could not verify the Stripe webhook signature." });
  }

  let event: StripeEvent;
  try {
    event = JSON.parse(rawBody);
  } catch {
    return jsonResponse(400, { error: "Invalid Stripe event payload." });
  }
  const session = event.data?.object;
  const checkoutId = session?.metadata?.checkout_id || session?.client_reference_id;
  if (!checkoutId || !session?.id) return jsonResponse(200, { received: true, ignored: true });

  const adminClient = createClient(supabaseUrl, serviceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
  const { data: checkout, error } = await adminClient
    .from("paymongo_checkouts")
    .select("id, status, checkout_session_id")
    .eq("id", checkoutId)
    .eq("provider", "stripe")
    .maybeSingle();
  if (error) return jsonResponse(500, { error: error.message });
  if (!checkout) return jsonResponse(200, { received: true, ignored: true });
  if (!checkout.checkout_session_id && checkout.status === "pending") {
    const { error: attachError } = await adminClient
      .from("paymongo_checkouts")
      .update({ checkout_session_id: session.id, updated_at: new Date().toISOString() })
      .eq("id", checkout.id)
      .eq("provider", "stripe")
      .eq("status", "pending")
      .is("checkout_session_id", null);
    if (attachError) return jsonResponse(500, { error: attachError.message });
  } else if (checkout.checkout_session_id !== session.id) {
    return jsonResponse(200, { received: true, ignored: true });
  }

  try {
    if (
      (event.type === "checkout.session.completed" || event.type === "checkout.session.async_payment_succeeded") &&
      (session.payment_status === "paid" || session.payment_status === "no_payment_required")
    ) {
      await fulfillCheckout(adminClient, checkout.id, session.id);
    } else if (
      event.type === "checkout.session.expired" ||
      event.type === "checkout.session.async_payment_failed"
    ) {
      if (checkout.status !== "paid" && checkout.status !== "fulfilled") {
        const { error: releaseError } = await adminClient.rpc("release_paymongo_checkout_reservation", {
          p_checkout_id: checkout.id,
          p_status: event.type === "checkout.session.expired" ? "expired" : "failed",
        });
        if (releaseError) throw new Error(`Could not release the checkout reservation: ${releaseError.message}`);
      }
    }
  } catch (error) {
    console.error("Stripe webhook processing failed:", error);
    return jsonResponse(500, { error: error instanceof Error ? error.message : "Stripe webhook processing failed." });
  }
  return jsonResponse(200, { received: true });
});
