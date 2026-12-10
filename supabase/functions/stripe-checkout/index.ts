import { createClient } from "npm:@supabase/supabase-js@2.117.3";
import { corsHeaders as supabaseCorsHeaders } from "npm:@supabase/supabase-js@2.117.3/cors";

const corsHeaders = {
  ...supabaseCorsHeaders,
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

type StripeSession = {
  id?: string;
  url?: string;
  status?: "open" | "complete" | "expired";
  payment_status?: "paid" | "unpaid" | "no_payment_required";
  metadata?: { checkout_id?: string; buyer_id?: string };
  client_reference_id?: string;
};

class HttpError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

function jsonResponse(status: number, body: unknown) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

function toCentavos(pesos: number) {
  return Math.round(Number(pesos) * 100);
}

function stripeAuthorization(secretKey: string) {
  return `Basic ${btoa(`${secretKey}:`)}`;
}

function stripeErrorMessage(payload: unknown, fallback: string) {
  const message = (payload as { error?: { message?: string } })?.error?.message;
  return message || fallback;
}

async function stripeRequest(
  secretKey: string,
  path: string,
  method = "GET",
  form?: URLSearchParams,
) {
  const response = await fetch(`https://api.stripe.com/v1${path}`, {
    method,
    headers: {
      Authorization: stripeAuthorization(secretKey),
      Accept: "application/json",
      ...(form ? { "Content-Type": "application/x-www-form-urlencoded" } : {}),
    },
    body: form,
  });
  const payload = await response.json().catch(() => ({}));
  return { response, payload };
}

function validatedReturnUrls(successUrl: unknown, cancelUrl: unknown) {
  const configuredAppUrl = Deno.env.get("APP_URL") || "";
  if (!configuredAppUrl) {
    throw new HttpError("APP_URL must be set to your frontend origin in Supabase Function secrets.", 500);
  }

  let allowedOrigin: string;
  try {
    allowedOrigin = new URL(configuredAppUrl).origin;
  } catch {
    throw new HttpError("APP_URL must be a valid frontend URL.", 500);
  }

  const validate = (value: unknown) => {
    if (typeof value !== "string" || !value) {
      throw new HttpError("Missing Stripe return URLs.", 400);
    }
    let url: URL;
    try {
      url = new URL(value);
    } catch {
      throw new HttpError("Stripe return URLs must be valid absolute URLs.", 400);
    }
    const localHttp = url.protocol === "http:" && ["localhost", "127.0.0.1"].includes(url.hostname);
    if (url.origin !== allowedOrigin || (url.protocol !== "https:" && !localHttp)) {
      throw new HttpError("Stripe return URLs must use the configured APP_URL origin.", 400);
    }
    return url.toString();
  };

  return { successUrl: validate(successUrl), cancelUrl: validate(cancelUrl) };
}

async function releaseCheckout(
  adminClient: ReturnType<typeof createClient>,
  checkoutId: string,
  status: "failed" | "expired",
) {
  const { error } = await adminClient.rpc("release_paymongo_checkout_reservation", {
    p_checkout_id: checkoutId,
    p_status: status,
  });
  if (error) throw new Error(`Could not release the checkout reservation: ${error.message}`);
}

async function deferCheckoutReservation(
  adminClient: ReturnType<typeof createClient>,
  checkoutId: string,
) {
  const { error } = await adminClient.rpc("extend_paymongo_checkout_reservation", {
    p_checkout_id: checkoutId,
  });
  if (error) throw new Error(`Could not extend the checkout reservation: ${error.message}`);
}

async function fulfillPaidCheckout(
  adminClient: ReturnType<typeof createClient>,
  checkoutId: string,
  checkoutSessionId?: string,
) {
  const { data: checkout, error: checkoutError } = await adminClient
    .from("paymongo_checkouts")
    .select("id, provider, status, payload, order_ids, checkout_session_id")
    .eq("id", checkoutId)
    .eq("provider", "stripe")
    .maybeSingle();
  if (checkoutError) throw new HttpError(`Could not read the checkout record: ${checkoutError.message}`, 500);
  if (!checkout) throw new HttpError("Stripe checkout record not found.", 404);
  if (checkoutSessionId && checkout.checkout_session_id !== checkoutSessionId) {
    throw new HttpError("Stripe session does not match the checkout record.", 409);
  }
  if (checkout.status === "fulfilled" && checkout.order_ids?.length) {
    return { order_ids: checkout.order_ids, discount_amount: 0 };
  }
  if (checkout.status === "failed" || checkout.status === "expired") {
    throw new HttpError("This checkout is no longer payable. Start a new checkout.", 410);
  }

  const { error: statusError } = await adminClient
    .from("paymongo_checkouts")
    .update({ status: "paid", updated_at: new Date().toISOString() })
    .eq("id", checkoutId)
    .in("status", ["pending", "paid"]);
  if (statusError) throw new HttpError(`Could not record Stripe payment: ${statusError.message}`, 500);

  const rpcName = checkout.payload?.kind === "auction_payment"
    ? "fulfill_stripe_auction_order"
    : "fulfill_stripe_checkout";
  const { data, error } = await adminClient.rpc(rpcName, { p_checkout_id: checkoutId });
  if (error) throw new HttpError(`Payment succeeded, but order fulfillment failed: ${error.message}`, 500);
  const result = Array.isArray(data) ? data[0] : data;
  if (!Array.isArray(result?.order_ids) || result.order_ids.length === 0) {
    throw new HttpError("Payment succeeded, but no orders were returned for fulfillment.", 500);
  }
  return result as { order_ids: string[]; discount_amount: number };
}

async function createStripeSession(
  secretKey: string,
  checkoutId: string,
  buyerId: string,
  amountCentavos: number,
  productName: string,
  successUrl: string,
  cancelUrl: string,
) {
  const form = new URLSearchParams();
  form.set("mode", "payment");
  form.set("managed_payments[enabled]", "false");
  form.set("success_url", successUrl);
  form.set("cancel_url", cancelUrl);
  form.set("client_reference_id", checkoutId);
  form.set("expires_at", String(Math.floor(Date.now() / 1000) + 35 * 60));
  form.set("line_items[0][price_data][currency]", "php");
  form.set("line_items[0][price_data][unit_amount]", String(amountCentavos));
  form.set("line_items[0][price_data][product_data][name]", productName);
  form.set("line_items[0][quantity]", "1");
  form.set("metadata[checkout_id]", checkoutId);
  form.set("metadata[buyer_id]", buyerId);
  form.set("payment_intent_data[metadata][checkout_id]", checkoutId);

  const { response, payload } = await stripeRequest(secretKey, "/checkout/sessions", "POST", form);
  if (!response.ok) {
    throw new HttpError(stripeErrorMessage(payload, "Stripe could not create the checkout session."), 502);
  }

  const session = payload as StripeSession;
  if (!session.id || !session.url) {
    throw new HttpError("Stripe returned an incomplete checkout session.", 502);
  }
  return { checkoutSessionId: session.id, checkoutUrl: session.url };
}

async function attachStripeSession(
  adminClient: ReturnType<typeof createClient>,
  secretKey: string,
  checkoutId: string,
  checkoutSessionId: string,
) {
  const { error: updateError } = await adminClient
    .from("paymongo_checkouts")
    .update({ checkout_session_id: checkoutSessionId, updated_at: new Date().toISOString() })
    .eq("id", checkoutId)
    .eq("provider", "stripe")
    .eq("status", "pending");
  if (!updateError) return;

  const { response: expireResponse } = await stripeRequest(
    secretKey,
    `/checkout/sessions/${encodeURIComponent(checkoutSessionId)}/expire`,
    "POST",
  );
  if (expireResponse.ok) {
    await releaseCheckout(adminClient, checkoutId, "failed");
    throw new HttpError(`Could not save the Stripe session: ${updateError.message}`, 500);
  }
  throw new HttpError(
    `Could not save the Stripe session or safely expire it. The item remains reserved for safety. ${updateError.message}`,
    500,
  );
}

async function createFixedCheckout(
  body: Record<string, unknown>,
  userId: string,
  userClient: ReturnType<typeof createClient>,
  adminClient: ReturnType<typeof createClient>,
  secretKey: string,
) {
  const items = Array.isArray(body.items) ? body.items as { listing_id?: string; amount?: number }[] : [];
  if (items.length < 1 || items.length > 50 || items.some((item) => typeof item.listing_id !== "string")) {
    throw new HttpError("The cart is empty or invalid.", 400);
  }
  const listingIds = items.map((item) => item.listing_id as string);
  if (new Set(listingIds).size !== listingIds.length) {
    throw new HttpError("A listing appears more than once in the cart.", 400);
  }
  const deliveryMethod = body.delivery_method;
  if (deliveryMethod !== "courier" && deliveryMethod !== "pickup") {
    throw new HttpError("Choose courier delivery or boutique pickup.", 400);
  }
  const { successUrl, cancelUrl } = validatedReturnUrls(body.success_url, body.cancel_url);
  const { data: listings, error: listingError } = await userClient
    .from("listings")
    .select("id, title, price, status, moderation_status, boutique_id, category, listing_type")
    .in("id", listingIds);
  if (listingError) throw new HttpError(listingError.message, 400);
  if (!listings || listings.length !== listingIds.length) {
    throw new HttpError("One or more cart items are no longer available.", 409);
  }

  let subtotalPesos = 0;
  for (const listing of listings) {
    const requested = items.find((item) => item.listing_id === listing.id);
    if (
      listing.status !== "active" ||
      listing.moderation_status !== "approved" ||
      listing.listing_type === "auction"
    ) {
      throw new HttpError("One or more cart items are not eligible for fixed-item checkout.", 409);
    }
    if (!requested || Number(requested.amount) !== Number(listing.price)) {
      throw new HttpError("An item price changed. Refresh your cart.", 409);
    }
    subtotalPesos += Number(listing.price);
  }

  let discountPesos = 0;
  const voucherCode = typeof body.voucher_code === "string" ? body.voucher_code : null;
  if (voucherCode) {
    const { data: voucherResult, error: voucherError } = await userClient.rpc("validate_voucher", {
      p_code: voucherCode,
      p_cart_total: subtotalPesos,
      p_has_auction_items: false,
      p_boutique_ids: listings.map((listing: { boutique_id?: string }) => listing.boutique_id).filter(Boolean),
      p_categories: listings.map((listing: { category?: string }) => listing.category).filter(Boolean),
    });
    if (voucherError) throw new HttpError(voucherError.message, 400);
    const result = Array.isArray(voucherResult) ? voucherResult[0] : voucherResult;
    if (!result?.valid) {
      throw new HttpError(result?.message || "The voucher is invalid.", 400);
    }
    discountPesos = Number(result.discount_amount || 0);
  }

  const amountCentavos = toCentavos(Math.max(0, subtotalPesos - discountPesos));
  if (amountCentavos < 100) {
    throw new HttpError("Stripe Checkout requires a payable total of at least ₱1.", 400);
  }
  const payload = {
    items: listings.map((listing: { id: string; price: number }) => ({
      listing_id: listing.id,
      amount: Number(listing.price),
    })),
    shipping_address: String(body.shipping_address || "").slice(0, 2000),
    voucher_code: voucherCode,
    delivery_method: deliveryMethod,
    locker_location_id: null,
  };
  const { data: localCheckout, error: localCheckoutError } = await adminClient
    .from("paymongo_checkouts")
    .insert({
      buyer_id: userId,
      checkout_session_id: null,
      status: "pending",
      provider: "stripe",
      payload,
      amount_centavos: amountCentavos,
    })
    .select("id")
    .single();
  if (localCheckoutError || !localCheckout) {
    throw new HttpError(localCheckoutError?.message || "Could not create the local checkout record.", 500);
  }

  const { error: reservationError } = await userClient.rpc("reserve_paymongo_checkout", {
    p_checkout_id: localCheckout.id,
  });
  if (reservationError) {
    try {
      await releaseCheckout(adminClient, localCheckout.id, "failed");
    } catch (releaseError) {
      const cleanupMessage = releaseError instanceof Error ? releaseError.message : "Could not release the checkout reservation.";
      throw new HttpError(`${reservationError.message} ${cleanupMessage}`, 500);
    }
    throw new HttpError(reservationError.message, 409);
  }

  const productName = listings.length === 1
    ? String(listings[0].title).slice(0, 200)
    : `ThriftSync marketplace order (${listings.length} items)`;
  let session: { checkoutSessionId: string; checkoutUrl: string };
  try {
    session = await createStripeSession(
      secretKey,
      localCheckout.id,
      userId,
      amountCentavos,
      productName,
      successUrl,
      cancelUrl,
    );
  } catch (error) {
    const { error: releaseError } = await adminClient.rpc("release_paymongo_checkout_reservation", {
      p_checkout_id: localCheckout.id,
      p_status: "failed",
    });
    const message = error instanceof Error ? error.message : "Stripe could not create a checkout session.";
    throw new HttpError(
      releaseError ? `${message} Inventory cleanup failed: ${releaseError.message}` : message,
      error instanceof HttpError ? error.status : 502,
    );
  }
  await attachStripeSession(adminClient, secretKey, localCheckout.id, session.checkoutSessionId);
  return jsonResponse(200, {
    checkout_session_id: session.checkoutSessionId,
    checkout_url: session.checkoutUrl,
  });
}

async function createAuctionCheckout(
  body: Record<string, unknown>,
  userId: string,
  userClient: ReturnType<typeof createClient>,
  adminClient: ReturnType<typeof createClient>,
  secretKey: string,
) {
  const orderId = typeof body.order_id === "string" ? body.order_id : "";
  if (!orderId) throw new HttpError("Missing auction order.", 400);
  const { successUrl, cancelUrl } = validatedReturnUrls(body.success_url, body.cancel_url);
  const { data, error } = await userClient.rpc("create_auction_stripe_checkout", {
    p_order_id: orderId,
  });
  if (error) throw new HttpError(error.message, 400);
  const checkout = Array.isArray(data) ? data[0] : data;
  if (!checkout?.checkout_id || !checkout.amount_centavos) {
    throw new HttpError("Could not reserve the auction payment.", 500);
  }

  let session: { checkoutSessionId: string; checkoutUrl: string };
  try {
    session = await createStripeSession(
      secretKey,
      checkout.checkout_id,
      userId,
      Number(checkout.amount_centavos),
      String(checkout.listing_title || "ThriftSync auction order").slice(0, 200),
      successUrl,
      cancelUrl,
    );
  } catch (error) {
    const { error: releaseError } = await adminClient.rpc("release_paymongo_checkout_reservation", {
      p_checkout_id: checkout.checkout_id,
      p_status: "failed",
    });
    const message = error instanceof Error ? error.message : "Stripe could not create an auction payment session.";
    throw new HttpError(
      releaseError ? `${message} Reservation cleanup failed: ${releaseError.message}` : message,
      error instanceof HttpError ? error.status : 502,
    );
  }
  await attachStripeSession(adminClient, secretKey, checkout.checkout_id, session.checkoutSessionId);
  return jsonResponse(200, {
    checkout_session_id: session.checkoutSessionId,
    checkout_url: session.checkoutUrl,
  });
}

async function confirmCheckout(
  checkoutSessionId: string,
  userId: string,
  adminClient: ReturnType<typeof createClient>,
  secretKey: string,
) {
  const { data: checkout, error: checkoutError } = await adminClient
    .from("paymongo_checkouts")
    .select("id, status, order_ids")
    .eq("checkout_session_id", checkoutSessionId)
    .eq("buyer_id", userId)
    .eq("provider", "stripe")
    .maybeSingle();
  if (checkoutError) throw new HttpError(checkoutError.message, 500);
  if (!checkout) throw new HttpError("Stripe checkout session not found.", 404);
  if (checkout.status === "fulfilled" && checkout.order_ids?.length) {
    return { success: true, already_fulfilled: true, order_ids: checkout.order_ids };
  }
  if (checkout.status === "failed" || checkout.status === "expired") {
    throw new HttpError("This Stripe checkout has expired. Start a new checkout.", 410);
  }

  const { response, payload } = await stripeRequest(
    secretKey,
    `/checkout/sessions/${encodeURIComponent(checkoutSessionId)}`,
  );
  if (!response.ok) throw new HttpError(stripeErrorMessage(payload, "Could not retrieve the Stripe session."), response.status);
  const session = payload as StripeSession;
  if (session.payment_status === "paid" || session.payment_status === "no_payment_required") {
    return { success: true, ...(await fulfillPaidCheckout(adminClient, checkout.id, checkoutSessionId)) };
  }
  if (session.status === "expired") {
    await releaseCheckout(adminClient, checkout.id, "expired");
    throw new HttpError("This Stripe checkout has expired. Start a new checkout.", 410);
  }
  throw new HttpError("Payment is not complete yet. Finish checkout on Stripe and return here.", 402);
}

async function cancelCheckout(
  checkoutSessionId: string,
  userId: string,
  adminClient: ReturnType<typeof createClient>,
  secretKey: string,
) {
  const { data: checkout, error: checkoutError } = await adminClient
    .from("paymongo_checkouts")
    .select("id, status, order_ids")
    .eq("checkout_session_id", checkoutSessionId)
    .eq("buyer_id", userId)
    .eq("provider", "stripe")
    .maybeSingle();
  if (checkoutError) throw new HttpError(checkoutError.message, 500);
  if (!checkout) throw new HttpError("Stripe checkout session not found.", 404);
  if (checkout.status === "fulfilled" && checkout.order_ids?.length) {
    return { success: true, order_already_created: true, order_ids: checkout.order_ids };
  }
  if (checkout.status === "failed" || checkout.status === "expired") {
    return { success: true, cancelled: true };
  }

  const sessionPath = `/checkout/sessions/${encodeURIComponent(checkoutSessionId)}`;
  const { response, payload } = await stripeRequest(secretKey, sessionPath);
  if (!response.ok) throw new HttpError(stripeErrorMessage(payload, "Could not retrieve the Stripe session."), response.status);
  let session = payload as StripeSession;
  if (session.payment_status === "paid" || session.payment_status === "no_payment_required") {
    return {
      success: true,
      order_already_created: true,
      ...(await fulfillPaidCheckout(adminClient, checkout.id, checkoutSessionId)),
    };
  }

  if (session.status === "open") {
    const { response: expireResponse, payload: expirePayload } = await stripeRequest(
      secretKey,
      `${sessionPath}/expire`,
      "POST",
    );
    if (!expireResponse.ok) {
      const { response: refreshedResponse, payload: refreshedPayload } = await stripeRequest(secretKey, sessionPath);
      if (!refreshedResponse.ok) {
        throw new HttpError(stripeErrorMessage(refreshedPayload, "Could not recheck the Stripe session."), 502);
      }
      session = refreshedPayload as StripeSession;
      if (session.payment_status === "paid" || session.payment_status === "no_payment_required") {
        return {
          success: true,
          order_already_created: true,
          ...(await fulfillPaidCheckout(adminClient, checkout.id, checkoutSessionId)),
        };
      }
      if (session.status !== "expired") {
        throw new HttpError(stripeErrorMessage(expirePayload, "Stripe could not safely expire the checkout session."), 409);
      }
    } else {
      session = expirePayload as StripeSession;
    }
  }
  if (session.status !== "expired") {
    throw new HttpError("Stripe reports that payment is still processing. The item remains reserved.", 409);
  }

  await releaseCheckout(adminClient, checkout.id, "expired");
  return { success: true, cancelled: true };
}

async function cleanupExpired(
  adminClient: ReturnType<typeof createClient>,
  secretKey: string,
) {
  const now = new Date().toISOString();
  const { data: checkouts, error } = await adminClient
    .from("paymongo_checkouts")
    .select("id, checkout_session_id, status")
    .eq("provider", "stripe")
    .or(`status.eq.paid,and(status.eq.pending,expires_at.lte.${now})`)
    .order("expires_at", { ascending: true })
    .limit(100);
  if (error) throw new HttpError(error.message, 500);

  let released = 0;
  let fulfilled = 0;
  let deferred = 0;
  const failures: string[] = [];

  for (const checkout of checkouts || []) {
    if (checkout.status === "paid") {
      try {
        await fulfillPaidCheckout(adminClient, checkout.id, checkout.checkout_session_id || undefined);
        fulfilled += 1;
      } catch (error) {
        deferred += 1;
        failures.push(`${checkout.id}: ${error instanceof Error ? error.message : "Paid checkout fulfillment failed."}`);
      }
      continue;
    }
    if (!checkout.checkout_session_id) {
      try {
        const { count, error: reservationError } = await adminClient
          .from("listings")
          .select("id", { count: "exact", head: true })
          .eq("reserved_by_checkout_id", checkout.id)
          .eq("status", "reserved");
        if (reservationError) throw new Error(reservationError.message);
        if (count === 0) {
          await releaseCheckout(adminClient, checkout.id, "failed");
          released += 1;
        } else {
          await deferCheckoutReservation(adminClient, checkout.id);
          deferred += 1;
          failures.push(`${checkout.id}: Stripe session ID is missing; the inventory reservation was retained.`);
        }
      } catch (error) {
        deferred += 1;
        failures.push(`${checkout.id}: ${error instanceof Error ? error.message : "Could not release checkout."}`);
      }
      continue;
    }

    try {
      const sessionPath = `/checkout/sessions/${encodeURIComponent(checkout.checkout_session_id)}`;
      let { response, payload } = await stripeRequest(secretKey, sessionPath);
      if (!response.ok) throw new Error(stripeErrorMessage(payload, "Could not retrieve the Stripe session."));
      let session = payload as StripeSession;
      if (session.payment_status === "paid" || session.payment_status === "no_payment_required") {
        await fulfillPaidCheckout(adminClient, checkout.id, checkout.checkout_session_id);
        fulfilled += 1;
        continue;
      }
      if (session.status === "open") {
        const expired = await stripeRequest(secretKey, `${sessionPath}/expire`, "POST");
        if (expired.response.ok) {
          session = expired.payload as StripeSession;
        } else {
          const refreshed = await stripeRequest(secretKey, sessionPath);
          response = refreshed.response;
          payload = refreshed.payload;
          if (!response.ok) throw new Error(stripeErrorMessage(payload, "Could not recheck the Stripe session."));
          session = payload as StripeSession;
          if (session.payment_status === "paid" || session.payment_status === "no_payment_required") {
            await fulfillPaidCheckout(adminClient, checkout.id, checkout.checkout_session_id);
            fulfilled += 1;
            continue;
          }
        }
      }
      if (session.status === "expired") {
        await releaseCheckout(adminClient, checkout.id, "expired");
        released += 1;
      } else {
        await deferCheckoutReservation(adminClient, checkout.id);
        deferred += 1;
      }
    } catch (error) {
      deferred += 1;
      failures.push(`${checkout.id}: ${error instanceof Error ? error.message : "Stripe checkout cleanup failed."}`);
      try {
        await deferCheckoutReservation(adminClient, checkout.id);
      } catch (deferError) {
        failures.push(`${checkout.id}: ${deferError instanceof Error ? deferError.message : "Could not extend reservation."}`);
      }
    }
  }

  return { released, fulfilled, deferred, failures };
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return Response.json({ ok: true }, { headers: corsHeaders });
  }

  try {
    const supabaseUrl = Deno.env.get("SUPABASE_URL");
    const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    if (!supabaseUrl || !serviceRoleKey) {
      throw new HttpError("Supabase server configuration is incomplete.", 500);
    }
    const adminClient = createClient(supabaseUrl, serviceRoleKey, {
      auth: { autoRefreshToken: false, persistSession: false },
    });

    if (req.method !== "POST") return jsonResponse(405, { error: "Method not allowed." });
    const authHeader = req.headers.get("Authorization");
    const body = await req.json() as Record<string, unknown>;
    if (body.action === "cleanup_expired") {
      if (authHeader !== `Bearer ${serviceRoleKey}`) {
        return jsonResponse(401, { error: "Unauthorized cleanup request." });
      }
      const secretKey = Deno.env.get("STRIPE_SECRET_KEY") || "";
      if (!secretKey.startsWith("sk_")) {
        return jsonResponse(500, { error: "STRIPE_SECRET_KEY is not configured on the server." });
      }
      const result = await cleanupExpired(adminClient, secretKey);
      return jsonResponse(result.failures.length > 0 ? 500 : 200, result);
    }

    if (!authHeader) return jsonResponse(401, { error: "Missing authorization header." });
    const anonKey = Deno.env.get("SUPABASE_ANON_KEY");
    if (!anonKey) throw new HttpError("SUPABASE_ANON_KEY is not configured.", 500);
    const userClient = createClient(supabaseUrl, anonKey, {
      global: { headers: { Authorization: authHeader } },
      auth: { autoRefreshToken: false, persistSession: false },
    });
    const { data: userData, error: userError } = await userClient.auth.getUser();
    if (userError || !userData.user) return jsonResponse(401, { error: "Unauthorized." });

    const secretKey = Deno.env.get("STRIPE_SECRET_KEY") || "";
    if (!secretKey.startsWith("sk_")) {
      return jsonResponse(500, { error: "STRIPE_SECRET_KEY is not configured on the server." });
    }
    if (body.action === "create") {
      return await createFixedCheckout(body, userData.user.id, userClient, adminClient, secretKey);
    }
    if (body.action === "create_auction_payment") {
      return await createAuctionCheckout(body, userData.user.id, userClient, adminClient, secretKey);
    }
    if (body.action === "confirm" || body.action === "cancel") {
      const checkoutSessionId = typeof body.checkout_session_id === "string" ? body.checkout_session_id : "";
      if (!checkoutSessionId) throw new HttpError("Missing Stripe checkout session id.", 400);
      const result = body.action === "confirm"
        ? await confirmCheckout(checkoutSessionId, userData.user.id, adminClient, secretKey)
        : await cancelCheckout(checkoutSessionId, userData.user.id, adminClient, secretKey);
      return jsonResponse(200, result);
    }
    return jsonResponse(400, { error: "Unknown Stripe checkout action." });
  } catch (error) {
    const status = error instanceof HttpError ? error.status : 500;
    return jsonResponse(status, {
      error: error instanceof Error ? error.message : "Stripe checkout failed.",
    });
  }
});
