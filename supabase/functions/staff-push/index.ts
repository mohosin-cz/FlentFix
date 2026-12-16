// Delivers Pulse notifications to staff phones and desktops (see
// migrations/pulse_push.sql).
//
// Woken by pg_cron (staff_push_tick, every minute when something is due) or
// by staff_push_test. The request body is ignored: the function claims due
// rows from `notifications`, folds them into one push per person / property /
// type, sends each to every device that person turned on, and writes the
// result back on the rows. Safe to deploy with --no-verify-jwt — calling it
// only delivers what was already due.
//
// Secrets: VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY / VAPID_SUBJECT — the same
// pair the vendor portal uses (functions/vendor-push). The public half is also
// in src/utils/staffPush.js and must match.
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "jsr:@supabase/supabase-js@2";
import webpush from "npm:web-push@3.6.7";

type Row = {
  id: string; user_email: string; kind: string; pid: string | null;
  title: string; body: string | null; route: string | null; created_at: string;
};
type Sub = { id: string; user_email: string; endpoint: string; p256dh: string; auth: string; fail_count: number };
type Push = { rows: Row[]; title: string; body: string; url: string; tag: string };

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

const MAX_PER_PERSON = 5;   // more separate pushes than this in one wake → one summary

function pidLine(r: Row) {
  return r.pid && !r.title.includes(r.pid) ? `PID ${r.pid}` : "";
}

// One push for a group of rows of one person, one property, one type.
function fold(rows: Row[]): Push {
  const first = rows[0];
  const url = first.route || "/";
  const tag = `${first.kind}:${first.pid ?? first.id}`;
  if (rows.length === 1) {
    return { rows, url, tag: first.kind === "push_test" ? first.id : tag, title: first.title,
      body: [pidLine(first), first.body].filter(Boolean).join(" · ") };
  }
  const where = first.pid ? ` · ${first.pid}` : "";
  const names = rows.slice(0, 4).map((r) => r.title).join("\n");
  return { rows, url, tag, title: `${rows.length} updates${where}`,
    body: names + (rows.length > 4 ? `\n+${rows.length - 4} more` : "") };
}

function summary(pushes: Push[]): Push {
  const rows = pushes.flatMap((p) => p.rows);
  const pids = [...new Set(rows.map((r) => r.pid).filter(Boolean))];
  return {
    rows, url: "/", tag: "pulse-summary",
    title: `${rows.length} new updates in Pulse`,
    body: (pids.length ? `${pids.slice(0, 8).join(", ")}${pids.length > 8 ? "…" : ""} · ` : "") + "open the bell to see them",
  };
}

Deno.serve(async () => {
  const PUB = Deno.env.get("VAPID_PUBLIC_KEY");
  const PRIV = Deno.env.get("VAPID_PRIVATE_KEY");
  if (!PUB || !PRIV) return json({ ok: false, error: "VAPID keys are not set" }, 500);
  webpush.setVapidDetails(Deno.env.get("VAPID_SUBJECT") || "https://flent.in", PUB, PRIV);

  const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
    auth: { persistSession: false },
  });

  const { data, error } = await db.rpc("staff_push_claim", { p_limit: 300 });
  if (error) return json({ ok: false, error: error.message }, 500);
  const due = (data ?? []) as Row[];
  if (!due.length) return json({ ok: true, rows: 0 });

  const people = [...new Set(due.map((r) => r.user_email))];
  const { data: subRows, error: subErr } = await db.from("staff_push_subs")
    .select("id, user_email, endpoint, p256dh, auth, fail_count").in("user_email", people);
  if (subErr) return json({ ok: false, error: subErr.message }, 500);
  const subs = (subRows ?? []) as Sub[];

  const gone = new Set<string>();
  const ok = new Set<string>();
  const failed = new Map<string, number>();
  let delivered = 0;
  const now = () => new Date().toISOString();

  for (const email of people) {
    const mine = due.filter((r) => r.user_email === email);
    const groups = new Map<string, Row[]>();
    for (const r of mine) {
      const k = r.kind === "push_test" ? r.id : `${r.kind}|${r.pid ?? ""}`;
      groups.set(k, [...(groups.get(k) ?? []), r]);
    }
    let pushes = [...groups.values()].map(fold);
    if (pushes.length > MAX_PER_PERSON) pushes = [summary(pushes)];

    for (const p of pushes) {
      const devices = subs.filter((s) => s.user_email === email && !gone.has(s.id));
      const ids = p.rows.map((r) => r.id);
      if (!devices.length) {
        await db.from("notifications").update({ pushed_at: now(), push_result: "no device" }).in("id", ids);
        continue;
      }
      const payload = JSON.stringify({ title: p.title, body: p.body, url: p.url, tag: p.tag, ids });
      let n = 0, lastErr = "";
      for (const s of devices) {
        try {
          await webpush.sendNotification(
            { endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } },
            payload,
            { TTL: 60 * 60 * 12, urgency: "high", topic: p.tag.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 32) || undefined },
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
      await db.from("notifications").update(
        n > 0 || devices.every((s) => gone.has(s.id))
          ? { pushed_at: now(), push_result: n > 0 ? `sent ${n}/${devices.length}${p.rows.length > 1 ? ` · 1 push for ${p.rows.length}` : ""}` : "device gone" }
          : { push_claimed_at: null, push_result: lastErr },   // try again next wake
      ).in("id", ids);
    }
  }

  if (gone.size) await db.from("staff_push_subs").delete().in("id", [...gone]);
  if (ok.size) await db.from("staff_push_subs").update({ last_ok_at: now(), fail_count: 0 }).in("id", [...ok]);
  for (const [id, k] of failed) {
    const s = subs.find((x) => x.id === id)!;
    await db.from("staff_push_subs").update({ fail_count: s.fail_count + k }).eq("id", id);
  }
  return json({ ok: true, rows: due.length, delivered, removed: gone.size });
});
