import { createClient } from "npm:@supabase/supabase-js@2.117.3";
import { corsHeaders as supabaseCorsHeaders } from "npm:@supabase/supabase-js@2.117.3/cors";

const corsHeaders = {
  ...supabaseCorsHeaders,
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Max-Age": "86400",
};

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

Deno.serve(async (request: Request): Promise<Response> => {
  if (request.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }
  if (request.method !== "POST") {
    return jsonResponse(405, { error: "Use POST to simulate a courier license." });
  }
  if (Deno.env.get("DEMO_BYPASS_ENABLED") !== "true") {
    return jsonResponse(404, { error: "The courier demo bypass is disabled." });
  }

  const authorization = request.headers.get("Authorization");
  if (!authorization?.startsWith("Bearer ")) {
    return jsonResponse(401, { error: "Sign in with an active courier account." });
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY");
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!supabaseUrl || !anonKey || !serviceRoleKey) {
    return jsonResponse(503, { error: "The courier demo service is not configured." });
  }

  const userClient = createClient(supabaseUrl, anonKey, {
    global: { headers: { Authorization: authorization } },
    auth: { autoRefreshToken: false, persistSession: false },
  });
  const { data: userData, error: userError } = await userClient.auth.getUser();
  if (userError || !userData.user) {
    return jsonResponse(401, { error: "Your session is invalid or expired. Sign in again." });
  }

  const adminClient = createClient(supabaseUrl, serviceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
  const { data: profile, error: profileError } = await adminClient
    .from("profiles")
    .select("role, account_status")
    .eq("id", userData.user.id)
    .maybeSingle();
  if (profileError) {
    console.error("Could not verify courier account for demo approval:", profileError.message);
    return jsonResponse(500, { error: "Could not verify your courier account." });
  }
  if (!profile || profile.role !== "courier" || profile.account_status !== "active") {
    return jsonResponse(403, { error: "Only an active courier account can use the demo bypass." });
  }

  const { data: approval, error: approvalError } = await adminClient.rpc(
    "simulate_courier_license_approval",
    { p_courier_id: userData.user.id },
  );
  if (approvalError) {
    console.error("Could not simulate courier license approval:", approvalError.message);
    return jsonResponse(500, { error: "Could not apply the simulated license approval." });
  }

  const result = Array.isArray(approval) ? approval[0] : approval;
  if (!isRecord(result)
    || typeof result.submission_id !== "string"
    || typeof result.verified_expires_on !== "string") {
    console.error("Courier demo approval returned an invalid result.");
    return jsonResponse(500, { error: "The simulated license approval returned an invalid result." });
  }

  return jsonResponse(200, {
    success: true,
    submissionId: result.submission_id,
    verifiedExpiresOn: result.verified_expires_on,
    simulated: true,
  });
});
