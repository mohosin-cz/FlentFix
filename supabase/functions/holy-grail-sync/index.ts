// Receives the Holy Grail's Properties tab from the Apps Script in
// scripts/holy-grail-sync.gs (every 5 minutes) and hands it to
// holy_grail_ingest(rows, 'live') — see migrations/holy_grail_live.sql.
//
// Deployed with --no-verify-jwt because Apps Script has no Supabase session;
// the shared secret in the x-sync-secret header is the lock instead.
// Only the columns Pulse uses are kept: anything else in a row (a PAN, say) is
// dropped here, before it can reach the database. The PoC contact fields go to
// a staff-only table.
//
// Secrets (Supabase → Edge Functions → Secrets):
//   HOLY_GRAIL_SYNC_SECRET   the same value as SECRET in the Apps Script
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "jsr:@supabase/supabase-js@2";

const FIELDS = [
  "pid", "property_name", "units", "maps_url", "flat_no", "floor", "landlord_name",
  "key_handover_date", "rent_start_date",
  // the landlord's point of contact — stored apart, staff-only (holy_grail_contacts.sql)
  "poc_name", "poc_phone", "poc_email",
] as const;
const MAX_ROWS = 5000;
const MAX_LEN = 500;

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

// constant-time compare, so the secret can't be guessed a character at a time
function same(a: string, b: string): boolean {
  const x = new TextEncoder().encode(a), y = new TextEncoder().encode(b);
  let diff = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return diff === 0;
}

Deno.serve(async (req) => {
  if (req.method !== "POST") return json({ ok: false, error: "POST only" }, 405);

  const SECRET = Deno.env.get("HOLY_GRAIL_SYNC_SECRET");
  if (!SECRET || SECRET.length < 32) return json({ ok: false, error: "sync secret is not set" }, 500);
  if (!same(req.headers.get("x-sync-secret") ?? "", SECRET)) return json({ ok: false, error: "unauthorised" }, 401);

  let body: { rows?: unknown };
  try { body = await req.json(); } catch { return json({ ok: false, error: "body is not JSON" }, 400); }
  if (!Array.isArray(body.rows)) return json({ ok: false, error: "rows must be an array" }, 400);
  if (body.rows.length === 0) return json({ ok: false, error: "no rows — refusing to treat an empty tab as the truth" }, 400);
  if (body.rows.length > MAX_ROWS) return json({ ok: false, error: `more than ${MAX_ROWS} rows` }, 413);

  const rows = body.rows
    .filter((r): r is Record<string, unknown> => !!r && typeof r === "object" && !Array.isArray(r))
    .map((r) => {
      const out: Record<string, string> = {};
      for (const f of FIELDS) {
        if (!(f in r)) continue;
        const v = r[f];
        out[f] = v == null ? "" : String(v).slice(0, MAX_LEN);
      }
      return out;
    });

  const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
    auth: { persistSession: false },
  });
  const { data, error } = await db.rpc("holy_grail_ingest", { p_rows: rows, p_source: "live" });
  if (error) return json({ ok: false, error: error.message }, 500);
  return json({ ok: true, ...data });
});
