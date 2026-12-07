import { createClient } from "npm:@supabase/supabase-js@2.57.4";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers":
    "Content-Type, Authorization, X-Client-Info, Apikey",
};

const maxWebhookBytes = 1024 * 1024;
const maxImageBytes = 8 * 1024 * 1024;
const imageHostAllowlist = new Set(["smile-results.s3.eu-west-1.amazonaws.com"]);
const encoder = new TextEncoder();

type JsonRecord = Record<string, unknown>;
type IdDocumentType = "national_id" | "passport" | "drivers_license";

function jsonResponse(body: JsonRecord, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function normalizedName(value: string): string {
  return value.normalize("NFKC").trim().replace(/\s+/g, " ").toLocaleLowerCase("en-US");
}

function idTypeFor(documentType: IdDocumentType): string {
  switch (documentType) {
    case "national_id":
      return "IDENTITY_CARD";
    case "passport":
      return "PASSPORT";
    case "drivers_license":
      return "DRIVERS_LICENSE";
  }
}

function parseFutureDate(value: unknown): string | null {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) return null;
  const today = new Date().toISOString().slice(0, 10);
  return value >= today ? value : null;
}

function safeCode(value: unknown, maxLength: number): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > maxLength || !/^[A-Za-z0-9._:-]+$/.test(trimmed)) return null;
  return trimmed;
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function constantTimeEqual(left: string, right: string): boolean {
  let difference = left.length ^ right.length;
  for (let index = 0; index < 44; index++) {
    difference |= (left.charCodeAt(index) || 0) ^ (right.charCodeAt(index) || 0);
  }
  return difference === 0;
}

async function verifyWebhookSignature(
  timestamp: string,
  partnerId: string,
  apiKey: string,
  receivedSignature: string,
): Promise<boolean> {
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(apiKey),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = await crypto.subtle.sign(
    "HMAC",
    key,
    encoder.encode(`${timestamp}${partnerId}sid_request`),
  );
  return constantTimeEqual(bytesToBase64(new Uint8Array(signature)), receivedSignature.trim());
}

async function readBoundedBody(
  response: { body: ReadableStream<Uint8Array> | null },
  maxBytes: number,
): Promise<Uint8Array | null> {
  if (!response.body) return null;
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) {
        await reader.cancel();
        return null;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const result = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    result.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return result;
}

function getCallbackImageLinks(value: unknown): Array<{ key: string; url: string }> {
  if (!isRecord(value)) return [];
  const allowedKeys = ["id_card_image", "id_card_back_image", "selfie_image"];
  return allowedKeys.flatMap((key) => {
    const url = value[key];
    return typeof url === "string" ? [{ key, url }] : [];
  });
}

async function persistExceptionImages(
  adminClient: ReturnType<typeof createClient>,
  bucket: string,
  submissionId: string,
  imageLinks: unknown,
): Promise<{ document: string | null; selfie: string | null; back: string | null }> {
  const saved: { document: string | null; selfie: string | null; back: string | null } = {
    document: null,
    selfie: null,
    back: null,
  };
  const resultKeys: Record<string, keyof typeof saved> = {
    id_card_image: "document",
    id_card_back_image: "back",
    selfie_image: "selfie",
  };

  for (const item of getCallbackImageLinks(imageLinks)) {
    let url: URL;
    try {
      url = new URL(item.url);
    } catch {
      continue;
    }
    if (
      url.protocol !== "https:" ||
      url.username ||
      url.password ||
      (url.port && url.port !== "443") ||
      !imageHostAllowlist.has(url.hostname.toLowerCase())
    ) {
      continue;
    }

    let response: Response;
    try {
      response = await fetch(url, {
        method: "GET",
        redirect: "error",
        signal: AbortSignal.timeout(8000),
      });
    } catch {
      continue;
    }
    if (!response.ok) continue;
    const contentType = response.headers.get("Content-Type")?.split(";")[0].trim().toLowerCase();
    const extension = contentType === "image/jpeg"
      ? "jpg"
      : contentType === "image/png"
      ? "png"
      : null;
    const contentLength = Number(response.headers.get("Content-Length"));
    if (
      !extension ||
      (Number.isFinite(contentLength) && contentLength > maxImageBytes)
    ) {
      continue;
    }
    let imageBytes: Uint8Array | null;
    try {
      imageBytes = await readBoundedBody(response, maxImageBytes);
    } catch {
      continue;
    }
    if (!imageBytes?.byteLength) continue;

    const path = `${submissionId}/${item.key}.${extension}`;
    try {
      const { error } = await adminClient.storage.from(bucket).upload(path, imageBytes, {
        contentType,
        upsert: true,
      });
      if (!error) saved[resultKeys[item.key]] = path;
    } catch {
      continue;
    }
  }
  return saved;
}

function fullNameMatches(payload: JsonRecord): boolean {
  const idFields = isRecord(payload.id_fields) ? payload.id_fields : null;
  const userInfo = isRecord(payload.user_provided_info) ? payload.user_provided_info : null;
  if (!idFields || !userInfo) return false;
  const extractedName = idFields.full_name;
  const givenNames = userInfo.given_names;
  const lastName = userInfo.last_name;
  if (
    typeof extractedName !== "string" ||
    typeof givenNames !== "string" ||
    typeof lastName !== "string"
  ) return false;
  return normalizedName(extractedName) === normalizedName(`${givenNames} ${lastName}`);
}

async function markStartFailed(
  adminClient: ReturnType<typeof createClient>,
  submissionId: string,
): Promise<string | null> {
  try {
    const { error } = await adminClient.rpc("fail_smile_id_verification", {
      p_submission_id: submissionId,
    });
    return error ? " The unused verification session could not be marked failed; refresh status or contact support." : null;
  } catch {
    return " The unused verification session could not be marked failed; refresh status or contact support.";
  }
}

async function startVerification(
  req: Request,
  body: JsonRecord,
  supabaseUrl: string,
  anonKey: string,
  serviceRoleKey: string,
  partnerId: string,
  apiKey: string,
  environment: string,
  appUrl: string,
): Promise<Response> {
  const authorization = req.headers.get("Authorization");
  if (!authorization?.startsWith("Bearer ")) {
    return jsonResponse({ error: "A valid bearer token is required." }, 401);
  }
  const userClient = createClient(supabaseUrl, anonKey, {
    global: { headers: { Authorization: authorization } },
    auth: { autoRefreshToken: false, persistSession: false },
  });
  const { data: userData, error: userError } = await userClient.auth.getUser();
  if (userError || !userData.user) {
    return jsonResponse({ error: "The bearer token is invalid or expired." }, 401);
  }

  const role = body.role;
  const documentType = body.documentType;
  if (
    (role !== "seller" && role !== "courier") ||
    !["national_id", "passport", "drivers_license"].includes(String(documentType)) ||
    (role === "courier" && documentType !== "drivers_license")
  ) {
    return jsonResponse({ error: "The selected role or document type is unsupported." }, 400);
  }
  if (role === "seller") {
    return jsonResponse({ error: "Seller verification now uses the private automated KYC flow." }, 410);
  }
  if (role === "seller" && typeof body.boutiqueId !== "string") {
    return jsonResponse({ error: "boutiqueId is required for seller verification." }, 400);
  }
  if (role === "courier" && body.boutiqueId !== undefined) {
    return jsonResponse({ error: "boutiqueId is not used for courier verification." }, 400);
  }

  let frontendUrl: URL;
  try {
    frontendUrl = new URL(appUrl);
  } catch {
    return jsonResponse({ error: "APP_URL is not configured with a valid policy URL." }, 503);
  }
  const isLocalFrontend = frontendUrl.protocol === "http:" &&
    ["localhost", "127.0.0.1"].includes(frontendUrl.hostname);
  if (frontendUrl.protocol !== "https:" && !isLocalFrontend) {
    return jsonResponse({ error: "APP_URL must use HTTPS, except for localhost development." }, 503);
  }
  const callbackBase = new URL(supabaseUrl);
  if (callbackBase.protocol !== "https:") {
    return jsonResponse({ error: "SUPABASE_URL must use HTTPS for verification callbacks." }, 503);
  }

  const adminClient = createClient(supabaseUrl, serviceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
  const { data: submissionId, error: startError } = await userClient.rpc(
    "start_smile_id_verification",
    {
      p_role: role,
      p_boutique_id: role === "seller" ? body.boutiqueId : null,
      p_document_type: documentType,
    },
  );
  if (startError || typeof submissionId !== "string") {
    return jsonResponse(
      { error: startError?.message || "Could not create a verification submission." },
      400,
    );
  }

  const callbackUrl = new URL("/functions/v1/smile-kyc", callbackBase);
  const idType = idTypeFor(documentType as IdDocumentType);
  const tokenForm = new FormData();
  tokenForm.set("product", "document_verification");
  tokenForm.set("partner_params", JSON.stringify({ submission_id: submissionId }));
  // The hosted SDK collects consent in-flow; APP_URL is the frontend partner_details.policy_url.
  tokenForm.set("payload", JSON.stringify({
    country: "PH",
    id_type: idType,
    callback_url: callbackUrl.toString(),
  }));

  let tokenResponse: Response;
  try {
    tokenResponse = await fetch(
      environment === "production"
        ? "https://api.smileidentity.com/v3/token"
        : "https://testapi.smileidentity.com/v3/token",
      {
        method: "POST",
        headers: {
          Accept: "application/json",
          "SmileID-Partner-ID": partnerId,
          "SmileID-API-Key": apiKey,
        },
        body: tokenForm,
        signal: AbortSignal.timeout(12000),
      },
    );
  } catch {
    const cleanupError = await markStartFailed(adminClient, submissionId);
    return jsonResponse({ error: `Smile ID token service is unavailable; retry the submission.${cleanupError || ""}` }, 502);
  }

  if (!tokenResponse.ok) {
    const cleanupError = await markStartFailed(adminClient, submissionId);
    return jsonResponse({ error: `Smile ID could not issue a verification token.${cleanupError || ""}` }, 502);
  }

  let tokenBody: unknown;
  try {
    tokenBody = await tokenResponse.json();
  } catch {
    tokenBody = null;
  }
  if (!isRecord(tokenBody) || typeof tokenBody.token !== "string" || !tokenBody.token) {
    const cleanupError = await markStartFailed(adminClient, submissionId);
    return jsonResponse({ error: `Smile ID returned an invalid token response.${cleanupError || ""}` }, 502);
  }

  return jsonResponse({
    submissionId,
    token: tokenBody.token,
    partnerId,
    environment,
    callbackUrl: callbackUrl.toString(),
    logoUrl: new URL("/brand-mark.svg", frontendUrl).toString(),
    policyUrl: new URL("/#/privacy", frontendUrl).toString(),
    idType,
  }, 200);
}

async function receiveWebhook(
  req: Request,
  supabaseUrl: string,
  serviceRoleKey: string,
  partnerId: string,
  apiKey: string,
): Promise<Response> {
  const timestamp = req.headers.get("Response-Timestamp");
  const signature = req.headers.get("Response-Signature");
  if (!timestamp || timestamp.length > 100 || !signature || signature.length > 100) {
    return jsonResponse({ error: "Missing Smile ID response signature headers." }, 401);
  }
  const validSignature = await verifyWebhookSignature(timestamp, partnerId, apiKey, signature);
  if (!validSignature) {
    return jsonResponse({ error: "Invalid Smile ID response signature." }, 401);
  }

  const contentLength = Number(req.headers.get("Content-Length"));
  if (Number.isFinite(contentLength) && contentLength > maxWebhookBytes) {
    return jsonResponse({ error: "Smile ID webhook payload is too large." }, 413);
  }
  if (!req.body) return jsonResponse({ error: "Smile ID webhook payload is empty." }, 400);
  const rawBody = await readBoundedBody(req, maxWebhookBytes);
  if (!rawBody) return jsonResponse({ error: "Smile ID webhook payload is too large." }, 413);

  let payload: unknown;
  try {
    payload = JSON.parse(new TextDecoder().decode(rawBody));
  } catch {
    return jsonResponse({ error: "Smile ID webhook payload is not valid JSON." }, 400);
  }
  if (!isRecord(payload) || payload.product !== "document_verification") {
    return jsonResponse({ error: "Unsupported Smile ID webhook payload." }, 400);
  }
  const partnerParams = isRecord(payload.partner_params) ? payload.partner_params : null;
  const submissionId = partnerParams?.submission_id;
  const urlSubmissionId = new URL(req.url).searchParams.get("submissionId");
  if (
    typeof submissionId !== "string" ||
    (urlSubmissionId !== null && submissionId !== urlSubmissionId) ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(submissionId)
  ) {
    return jsonResponse({ error: "Webhook submission reference is invalid or does not match its callback URL." }, 400);
  }
  if (typeof payload.partner_id === "string" && payload.partner_id !== partnerId) {
    return jsonResponse({ error: "Webhook partner identifier did not match." }, 401);
  }
  const providerStatusValue = payload.status;
  if (!["clear", "attention", "block", "error"].includes(String(providerStatusValue))) {
    return jsonResponse({ error: "Unsupported Smile ID result status." }, 400);
  }
  const providerStatus = String(providerStatusValue);

  const idFields = isRecord(payload.id_fields) ? payload.id_fields : {};
  const verifiedIdType = safeCode(idFields.id_type, 80);
  const verifiedCountry = typeof idFields.country === "string"
    ? idFields.country.trim().toUpperCase().slice(0, 20)
    : null;
  const isMatch = providerStatus === "clear" ? fullNameMatches(payload) : null;
  const providerReason = safeCode(payload.reason, 200);
  const providerJobId = safeCode(req.headers.get("SmileID-Job-ID"), 200) ||
    (isRecord(payload.partner_params) ? safeCode(payload.partner_params.job_id, 200) : null) ||
    safeCode(payload.job_id, 200);
  const expirationDate = providerStatus === "clear"
    ? parseFutureDate(idFields.expiration_date)
    : null;

  const supabase = createClient(supabaseUrl, serviceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
  const { data: sellerRows, error: sellerLookupError } = await supabase
    .from("seller_verification_submissions")
    .select("document_type,status,provider_reason,document_path,exception_document_path,exception_selfie_path,exception_back_path")
    .eq("id", submissionId)
    .eq("verification_method", "smile_id")
    .limit(1);
  if (sellerLookupError) {
    return jsonResponse({ error: "Legacy seller verification status could not be loaded." }, 500);
  }
  const isSeller = Boolean(sellerRows?.length);
  if (isSeller) {
    const legacyPaths = [
      sellerRows![0].document_path,
      sellerRows![0].exception_document_path,
      sellerRows![0].exception_selfie_path,
      sellerRows![0].exception_back_path,
    ].filter((path): path is string => typeof path === "string" && path.length > 0);
    if (legacyPaths.length > 0) {
      const { error: cleanupError } = await supabase.storage
        .from("seller-verification")
        .remove(legacyPaths);
      if (cleanupError) {
        return jsonResponse({ error: "Legacy seller verification images could not be deleted." }, 500);
      }
    }
    const { error: updateError } = await supabase
      .from("seller_verification_submissions")
      .update({
        document_path: null,
        exception_document_path: null,
        exception_selfie_path: null,
        exception_back_path: null,
        document_deleted_at: new Date().toISOString(),
      })
      .eq("id", submissionId);
    if (updateError) {
      return jsonResponse({ error: "Legacy seller verification status could not be cleared." }, 500);
    }
    return jsonResponse({ received: true }, 200);
  }
  let documentType: string | null = isSeller ? sellerRows![0].document_type : null;
  let currentStatus: string | null = isSeller ? sellerRows![0].status : null;
  let currentProviderReason: string | null = isSeller ? sellerRows![0].provider_reason : null;
  if (!isSeller) {
    const { data: courierRows, error: courierLookupError } = await supabase
      .from("courier_license_submissions")
      .select("document_type,status,provider_reason")
      .eq("id", submissionId)
      .eq("verification_method", "smile_id")
      .limit(1);
    if (courierLookupError) {
      return jsonResponse({ error: "Courier verification status could not be loaded." }, 500);
    }
    documentType = courierRows?.[0]?.document_type ?? null;
    currentStatus = courierRows?.[0]?.status ?? null;
    currentProviderReason = courierRows?.[0]?.provider_reason ?? null;
  }
  if (!documentType) {
    return jsonResponse({ error: "The Smile ID submission was not found." }, 404);
  }
  if (currentStatus !== "pending" && !(currentStatus === "failed" && currentProviderReason === "client_cancelled")) {
    return jsonResponse({ received: true }, 200);
  }
  const expectedIdType = idTypeFor(documentType as IdDocumentType);
  const cleanResult = providerStatus === "clear" &&
    isMatch === true &&
    verifiedCountry === "PH" &&
    verifiedIdType === expectedIdType &&
    (documentType !== "drivers_license" || expirationDate !== null) &&
    (isSeller || documentType === "drivers_license");
  const storedImages = !cleanResult
    ? await persistExceptionImages(
      supabase,
      isSeller ? "seller-verification" : "courier-verification",
      submissionId,
      payload.image_links,
    )
    : null;

  const { error: completionError } = await supabase.rpc("complete_smile_id_verification", {
    p_submission_id: submissionId,
    p_provider_job_id: providerJobId,
    p_provider_status: providerStatus,
    p_provider_reason: providerReason,
    p_name_match: isMatch,
    p_verified_id_type: verifiedIdType,
    p_verified_country: verifiedCountry,
    p_verified_expires_on: expirationDate,
    p_exception_document_path: storedImages?.document ?? null,
    p_exception_selfie_path: storedImages?.selfie ?? null,
    p_exception_back_path: storedImages?.back ?? null,
  });
  if (completionError) {
    const storedPaths = storedImages
      ? Object.values(storedImages).filter((path): path is string => path !== null)
      : [];
    if (storedPaths.length > 0) {
      const { error: cleanupError } = await supabase.storage
        .from(isSeller ? "seller-verification" : "courier-verification")
        .remove(storedPaths);
      if (cleanupError) {
        return jsonResponse({
          error: "Could not persist the verified result, and retained exception images could not be cleaned up.",
        }, 500);
      }
    }
    return jsonResponse({ error: "Could not persist the verified Smile ID result." }, 500);
  }
  return jsonResponse({ received: true }, 200);
}

Deno.serve(async (req: Request) => {
  try {
    if (req.method === "OPTIONS") {
      return new Response("ok", { headers: corsHeaders });
    }
    if (req.method !== "POST") {
      return jsonResponse({ error: "Use POST for Smile ID verification." }, 405);
    }

    const supabaseUrl = Deno.env.get("SUPABASE_URL");
    const anonKey = Deno.env.get("SUPABASE_ANON_KEY");
    const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    const partnerId = Deno.env.get("SMILE_ID_PARTNER_ID");
    const apiKey = Deno.env.get("SMILE_ID_API_KEY");
    const environment = (Deno.env.get("SMILE_ID_ENVIRONMENT") || "sandbox").toLowerCase();
    const appUrl = Deno.env.get("APP_URL");
    if (!supabaseUrl || !serviceRoleKey) {
      return jsonResponse({ error: "Supabase function secrets are not configured." }, 503);
    }
    if (!partnerId || !apiKey) {
      return jsonResponse({ error: "Smile ID credentials are not configured." }, 503);
    }
    if (req.headers.has("Response-Signature") || req.headers.has("Response-Timestamp")) {
      return await receiveWebhook(req, supabaseUrl, serviceRoleKey, partnerId, apiKey);
    }
    if (!anonKey) return jsonResponse({ error: "SUPABASE_ANON_KEY is not configured." }, 503);
    if (!/^[1-9]\d*$/.test(partnerId)) {
      return jsonResponse({ error: "SMILE_ID_PARTNER_ID must be numeric without leading zeroes." }, 503);
    }
    if (environment !== "sandbox" && environment !== "production") {
      return jsonResponse({ error: "SMILE_ID_ENVIRONMENT must be sandbox or production." }, 503);
    }
    if (!appUrl) return jsonResponse({ error: "APP_URL is not configured." }, 503);

    let body: unknown;
    try {
      if (!req.body) return jsonResponse({ error: "Request body must be valid JSON." }, 400);
      const rawBody = await readBoundedBody(req, 16 * 1024);
      if (!rawBody) return jsonResponse({ error: "Request body is too large." }, 413);
      body = JSON.parse(new TextDecoder().decode(rawBody));
    } catch {
      return jsonResponse({ error: "Request body must be valid JSON." }, 400);
    }
    if (!isRecord(body) || body.action !== "start") {
      return jsonResponse({ error: "Unsupported Smile ID action." }, 400);
    }
    return await startVerification(
      req,
      body,
      supabaseUrl,
      anonKey,
      serviceRoleKey,
      partnerId,
      apiKey,
      environment,
      appUrl,
    );
  } catch (error) {
    console.error("Smile ID request failed.", error instanceof Error ? error.message : "Unknown error");
    return jsonResponse({ error: "Smile ID service request failed." }, 500);
  }
});
