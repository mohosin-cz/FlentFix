// Delivers the vendor push outbox (see migrations/vendor_push.sql).
//
// Woken by pg_net from the outbox triggers with an empty body. Anything in the
// request is ignored: the function claims due rows from vendor_push_outbox,
// sends each to every device its vendor registered, and writes the result back.
// So it is safe to deploy with --no-verify-jwt — calling it only delivers what
// was already due.
//
// Secrets (Supabase → Edge Functions → Secrets):
//   VAPID_PUBLIC_KEY   same value as VAPID_PUBLIC_KEY in src/utils/attendPush.js
//   VAPID_PRIVATE_KEY  its private half — never in the repo
//   VAPID_SUBJECT      optional, mailto: or https: contact for push services
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "jsr:@supabase/supabase-js@2";
import webpush from "npm:web-push@3.6.7";

type Row = {
  id: string; vendor_id: string; kind: string; title: string; body: string;
  url: string; tag: string | null; attempts: number;
};
type Sub = { id: string; vendor_id: string; endpoint: string; p256dh: string; auth: string; fail_count: number };

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

Deno.serve(async () => {
  const PUB = Deno.env.get("VAPID_PUBLIC_KEY");
  const PRIV = Deno.env.get("VAPID_PRIVATE_KEY");
  if (!PUB || !PRIV) return json({ ok: false, error: "VAPID keys are not set" }, 500);
  webpush.setVapidDetails(Deno.env.get("VAPID_SUBJECT") || "https://flent.in", PUB, PRIV);

  const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
    auth: { persistSession: false },
  });

  const { data: rows, error } = await db.rpc("vendor_push_claim", { p_limit: 50 });
  if (error) return json({ ok: false, error: error.message }, 500);
  const due = (rows ?? []) as Row[];
  if (!due.length) return json({ ok: true, sent: 0 });

  const vendorIds = [...new Set(due.map((r) => r.vendor_id))];
  const { data: subRows, error: subErr } = await db.from("vendor_push_subs")
    .select("id, vendor_id, endpoint, p256dh, auth, fail_count").in("vendor_id", vendorIds);
  if (subErr) return json({ ok: false, error: subErr.message }, 500);
  const subs = (subRows ?? []) as Sub[];

  const gone = new Set<string>();      // endpoints the push service says no longer exist
  const ok = new Set<string>();
  const failed = new Map<string, number>();
  let delivered = 0;

  for (const row of due) {
    const mine = subs.filter((s) => s.vendor_id === row.vendor_id && !gone.has(s.id));
    if (!mine.length) {
      await db.from("vendor_push_outbox").update({ sent_at: new Date().toISOString(), result: "no device" }).eq("id", row.id);
      continue;
    }
    const payload = JSON.stringify({ title: row.title, body: row.body, url: row.url, tag: row.tag ?? row.id, kind: row.kind });
    let n = 0;
    let lastErr = "";
    for (const s of mine) {
      try {
        await webpush.sendNotification(
          { endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } },
          payload,
          { TTL: 60 * 60 * 24, urgency: "high" },
        );
        n++; ok.add(s.id);
      } catch (e) {
        const code = (e as { statusCode?: number }).statusCode;
        if (code === 404 || code === 410) gone.add(s.id);
        else failed.set(s.id, (failed.get(s.id) ?? 0) + 1);
        lastErr = `${code ?? ""} ${(e as Error).message ?? e}`.trim().slice(0, 300);
      }
    }
    delivered += n;
    // Sent to at least one device counts as sent. All-failed rows go back for
    // another try on the next wake, up to the claim's attempt limit.
    await db.from("vendor_push_outbox").update(
      n > 0 || mine.every((s) => gone.has(s.id))
        ? { sent_at: new Date().toISOString(), result: n > 0 ? `sent ${n}/${mine.length}` : "device gone" }
        : { claimed_at: null, result: lastErr },
    ).eq("id", row.id);
  }

  if (gone.size) await db.from("vendor_push_subs").delete().in("id", [...gone]);
  if (ok.size) {
    await db.from("vendor_push_subs").update({ last_ok_at: new Date().toISOString(), fail_count: 0 }).in("id", [...ok]);
  }
  for (const [id, k] of failed) {
    const s = subs.find((x) => x.id === id)!;
    await db.from("vendor_push_subs").update({ fail_count: s.fail_count + k }).eq("id", id);
  }

  return json({ ok: true, rows: due.length, delivered, removed: gone.size });
});
