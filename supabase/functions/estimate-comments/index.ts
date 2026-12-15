// Comments on standalone estimate pages (public/e/*.html).
// See migrations/static_estimate_comments.sql.
//
//   GET  ?page=<slug>                      → { ok, open, comments: [...] }
//   POST { page, item, name, body, hp }    → { ok, comment }
//
// Deployed with --no-verify-jwt: the landlord has no Pulse session. The page
// must be listed in static_estimate_pages. A POST that carries a Pulse session
// (Authorization: Bearer …) from an approved, non-viewer flent.in user is a
// Flent reply; anything else is a guest comment, rate limited by a salted hash
// of the caller's IP. Each new comment is posted to Slack #estimates.
//
// Secrets: SLACK_ESTIMATES_WEBHOOK_URL (already set), optional COMMENT_IP_SALT.
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "jsr:@supabase/supabase-js@2";

const SITE = "https://flent-fix.vercel.app";
const ORIGINS = new Set([SITE, "http://localhost:5173", "http://localhost:8765"]);
const PER_IP_HOUR = 15;      // guest comments per IP per hour
const PER_PAGE_HOUR = 60;    // all guest comments on one page per hour

const cors = (origin: string | null) => ({
  "Access-Control-Allow-Origin": origin && ORIGINS.has(origin) ? origin : SITE,
  "Access-Control-Allow-Headers": "authorization, content-type",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Vary": "Origin",
});

async function sha(s: string) {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, 32);
}
const clean = (v: unknown, max: number) => String(v ?? "").replace(/[\u0000-\u0008\u000B-\u001F\u007F]/g, "").trim().slice(0, max);
const slackEsc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

Deno.serve(async (req) => {
  const h = cors(req.headers.get("origin"));
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { ...h, "Content-Type": "application/json" } });
  if (req.method === "OPTIONS") return new Response("ok", { headers: h });

  const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
  const db = createClient(SUPABASE_URL, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
  const url = new URL(req.url);

  if (req.method === "GET") {
    const slug = clean(url.searchParams.get("page"), 80);
    const { data: page } = await db.from("static_estimate_pages").select("slug, comments_open").eq("slug", slug).maybeSingle();
    if (!page) return json({ ok: false, error: "Unknown estimate" }, 404);
    const { data, error } = await db.from("static_estimate_comments")
      .select("id, item_key, author_name, author_kind, body, created_at")
      .eq("page_slug", slug).is("hidden_at", null).order("created_at").limit(1000);
    if (error) return json({ ok: false, error: "Couldn't load comments" }, 500);
    return json({ ok: true, open: page.comments_open, comments: data });
  }

  if (req.method !== "POST") return json({ ok: false, error: "Method not allowed" }, 405);

  let b: Record<string, unknown>;
  try { b = await req.json(); } catch { return json({ ok: false, error: "Bad request" }, 400); }
  if (clean(b.hp, 100)) return json({ ok: true, comment: null });        // honeypot: pretend it worked

  const slug = clean(b.page, 80), item = clean(b.item, 40), body = clean(b.body, 1000);
  let name = clean(b.name, 60);
  if (!/^[a-z0-9-]{1,40}$/.test(item)) return json({ ok: false, error: "Bad item" }, 400);
  if (!body) return json({ ok: false, error: "Write a comment first" }, 400);

  const { data: page } = await db.from("static_estimate_pages").select("slug, title, comments_open").eq("slug", slug).maybeSingle();
  if (!page) return json({ ok: false, error: "Unknown estimate" }, 404);
  if (!page.comments_open) return json({ ok: false, error: "Comments are closed on this estimate" }, 403);

  // A Flent reply: a real Pulse session of an approved, non-viewer flent.in user.
  let kind: "guest" | "flent" = "guest", email: string | null = null;
  const auth = req.headers.get("authorization") ?? "";
  if (auth.startsWith("Bearer ") && auth.length > 60) {
    const who = await fetch(`${SUPABASE_URL}/auth/v1/user`, { headers: { Authorization: auth, apikey: Deno.env.get("SUPABASE_ANON_KEY")! } });
    if (who.ok) {
      const u = await who.json();
      const e = String(u?.email ?? "").toLowerCase();
      if (e.endsWith("@flent.in")) {
        const { data: prof } = await db.from("profiles").select("status, role, full_name").eq("id", u.id).maybeSingle();
        if (prof?.status === "approved" && prof?.role !== "viewer") {
          kind = "flent"; email = e;
          name = clean(prof.full_name, 60) || e.split("@")[0];
        }
      }
    }
  }
  if (!name) return json({ ok: false, error: "Add your name" }, 400);

  const ip = (req.headers.get("x-forwarded-for") ?? "").split(",")[0].trim() || "unknown";
  const ipHash = await sha(`${Deno.env.get("COMMENT_IP_SALT") ?? "pulse-estimates"}:${ip}`);
  if (kind === "guest") {
    const hourAgo = new Date(Date.now() - 3600_000).toISOString();
    const [{ count: byIp }, { count: byPage }] = await Promise.all([
      db.from("static_estimate_comments").select("id", { count: "exact", head: true }).eq("ip_hash", ipHash).gte("created_at", hourAgo),
      db.from("static_estimate_comments").select("id", { count: "exact", head: true }).eq("page_slug", slug).eq("author_kind", "guest").gte("created_at", hourAgo),
    ]);
    if ((byIp ?? 0) >= PER_IP_HOUR || (byPage ?? 0) >= PER_PAGE_HOUR)
      return json({ ok: false, error: "Too many comments for now — try again in an hour" }, 429);
  }

  const { data: row, error } = await db.from("static_estimate_comments")
    .insert({ page_slug: slug, item_key: item, author_name: name, author_kind: kind, author_email: email, body, ip_hash: ipHash })
    .select("id, item_key, author_name, author_kind, body, created_at").single();
  if (error) return json({ ok: false, error: "Couldn't save the comment" }, 500);

  // Slack: best effort, never blocks the comment.
  const hook = Deno.env.get("SLACK_ESTIMATES_WEBHOOK_URL");
  const itemLabel = clean(b.itemLabel, 120) || item;
  if (hook && kind === "guest") {
    const link = `${SITE}/e/${slug}.html#${item}`;
    await fetch(hook, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        text: `New comment on ${page.title} from ${name}`,
        blocks: [
          { type: "section", text: { type: "mrkdwn", text: `*💬 ${slackEsc(name)}* commented on *${slackEsc(page.title)}* · _${slackEsc(itemLabel)}_\n>${slackEsc(body).replace(/\n/g, "\n>")}` } },
          { type: "context", elements: [{ type: "mrkdwn", text: `<${link}|Open the estimate> to reply — sign into Pulse in the same browser first.` }] },
        ],
      }),
    }).catch(() => {});
  }
  return json({ ok: true, comment: row });
});
