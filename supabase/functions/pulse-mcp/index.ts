// Pulse MCP — Pulse's data and actions for an MCP client (Claude).
//
//   URL   https://<project>.supabase.co/functions/v1/pulse-mcp   (Streamable HTTP, stateless)
//   read  any confirmed @flent.in Pulse account
//   write mohosin@flent.in only            (see mcp_writers() in migrations/pulse_mcp.sql)
//
// Sign-in is Supabase's own OAuth 2.1 server: the client is sent to Pulse's
// /oauth/consent page, the person approves, and the client receives an ordinary
// Pulse user token. This function never holds a privileged key — every query
// below is made with the caller's own token, so row-level security, the
// view-only guard, the final-estimate lock and every "who did this" column
// behave exactly as they do in the app.
//
// Deploy with --no-verify-jwt: the function checks the token itself, and the
// gateway would otherwise reject the unauthenticated discovery request that
// tells a client where to sign in.
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient, type SupabaseClient } from "jsr:@supabase/supabase-js@2";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const ANON_KEY = Deno.env.get("SUPABASE_ANON_KEY")!;
const MCP_URL = `${SUPABASE_URL}/functions/v1/pulse-mcp`;
const ISSUER = `${SUPABASE_URL}/auth/v1`;
const APP_URL = "https://flent-fix.vercel.app";
const VERSION = "1.0.0";
const PROTOCOLS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
const MAX_TEXT = 90_000; // characters of JSON handed back per call

const CORS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "authorization, content-type, accept, mcp-protocol-version, mcp-session-id, x-client-info, apikey",
  "Access-Control-Expose-Headers": "WWW-Authenticate, Mcp-Session-Id",
};
const json = (body: unknown, status = 200, extra: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", ...CORS, ...extra } });

// ── what is kept back from read-only callers ────────────────────────────────
// Row-level security already decides which rows a Pulse user may see. These
// lists are narrower: sign-in material and bank / identity details that the
// structured read tools do not hand to anyone but the writer.
const HIDDEN_TABLES = new Set([
  "attend_session", "attend_login_attempts", "vendor_portal_credentials",
  "estimate_access_codes", "estimate_access_sessions", "estimate_access_attempts",
  "api_clients", "api_request_log", "webhook_subscriptions",
  "staff_push_subs", "vendor_push_subs", "v_utilities_api_secrets",
]);
const HIDDEN_COLUMNS: Record<string, string[]> = {
  vendors: ["bank_account_name", "bank_account_no", "bank_ifsc", "upi_id", "aadhaar_last4", "aadhaar_doc_path", "aadhaar_doc_url",
    "pan_number", "pan_doc_path", "pan_doc_url", "dl_number", "dl_doc_path", "dl_doc_url", "passbook_doc_url", "portal_password_hash"],
  vendor_payouts: ["upi_id", "bank_account_name", "bank_account_no", "bank_ifsc"],
  estimates: ["access_code_hash", "share_token"],
  work_orders: ["token"],
  vendor_invoices: ["token"],
  designer_brief: ["token"],
  property_utilities: ["wifi_password", "password", "lockbox_code"],
  property_access: ["lockbox_code"],
  recon_landlord_billing_rows: ["share_token"],
  v_utilities_api: ["wifi_password", "password", "lockbox_code"],
};
const IDENT = /^[a-z_][a-z0-9_]*$/;

type Caller = { email: string; read: boolean; write: boolean; viewer: boolean; name?: string; job?: string };
type Ctx = { sb: SupabaseClient; who: Caller; token: string };
type Tool = {
  name: string; title: string; description: string; write?: boolean; adminOnly?: boolean; destructive?: boolean;
  inputSchema: Record<string, unknown>;
  run: (a: Record<string, any>, c: Ctx) => Promise<{ data: unknown; target?: string; rows?: number; wrote?: boolean }>;
};
class ToolError extends Error {}
const fail = (m: string): never => { throw new ToolError(m); };

function table(a: Record<string, any>, c: Ctx): string {
  const t = String(a.table ?? "").trim().toLowerCase();
  if (!IDENT.test(t)) fail("`table` must be a plain table name, e.g. properties. Use list_tables to see them.");
  if (!c.who.write && HIDDEN_TABLES.has(t)) fail(`${t} holds sign-in material and is not readable through this connector.`);
  return t;
}

type Filter = { column: string; op: string; value: unknown };
const OPS = new Set(["eq", "neq", "gt", "gte", "lt", "lte", "like", "ilike", "in", "is", "contains", "not_null", "is_null"]);
function applyFilters(q: any, filters: Filter[] | undefined, t: string, c: Ctx) {
  for (const f of filters ?? []) {
    const col = String(f?.column ?? "");
    const op = String(f?.op ?? "eq");
    if (!/^[a-z_][a-z0-9_]*(->>?[a-z0-9_]+)*$/i.test(col)) fail(`Bad filter column "${col}".`);
    if (!OPS.has(op)) fail(`Unknown filter op "${op}". Use one of: ${[...OPS].join(", ")}.`);
    if (!c.who.write && (HIDDEN_COLUMNS[t] ?? []).includes(col.split("->")[0])) fail(`${t}.${col} cannot be filtered on.`);
    const v = f.value;
    if (op === "in") q = q.in(col, Array.isArray(v) ? v : [v]);
    else if (op === "is") q = q.is(col, v === "null" ? null : v);
    else if (op === "is_null") q = q.is(col, null);
    else if (op === "not_null") q = q.not(col, "is", null);
    else if (op === "contains") q = q.contains(col, v);
    else q = q.filter(col, op, v as any);
  }
  return q;
}
const filterSchema = {
  type: "array",
  description: "Conditions, all of which must hold. Each is {column, op, value}. op: eq, neq, gt, gte, lt, lte, like, ilike (use % as wildcard), in (value is an array), is_null, not_null, contains (arrays / json).",
  items: {
    type: "object",
    properties: { column: { type: "string" }, op: { type: "string" }, value: {} },
    required: ["column"],
  },
};

function strip(rows: any[], t: string, c: Ctx) {
  const hide = c.who.write ? [] : (HIDDEN_COLUMNS[t] ?? []);
  if (!hide.length) return rows;
  return rows.map((r) => { const o = { ...r }; for (const h of hide) delete o[h]; return o; });
}

async function count(c: Ctx, t: string, filters: Filter[] | undefined) {
  const { count: n, error } = await applyFilters(c.sb.from(t).select("*", { count: "exact", head: true }), filters, t, c);
  if (error) fail(error.message);
  return n ?? 0;
}

const GUIDE = `# Pulse — orientation

Pulse is Flent's internal operations app (flent-fix.vercel.app). Flent takes homes on from landlords, inspects them, estimates and carries out the repair and setup work with its own vendors, and hands the home over ready to live in. Pulse runs that from inspection to handover, plus the vendor workforce behind it.

## The spine: a property and its journey
- **properties** — one row per home. The key everywhere is **pid** (text, e.g. "247"; some are like "PPID37005"). Name, address, landlord, owner_email (the Flent person responsible), setup_date, handover_date, and a timestamp per milestone (estimate_final_at, setup_closed_at, qc_done_at, handover_done_at, closed_at ...). deleted_at = in the bin, archived_at = archived.
- The journey, in order: inspection → estimate → landlord decision → estimate final → work orders → setup day → QC → handover → payments logged → closed. \`get_property\` returns where a property is and what is blocking it; \`property_journey_state('all')\` (via call_function) gives that for every property.
- **inspections** / **inspection_line_items** / **line_item_media** — what was found, room by room, with photos.
- **estimates** / **estimate_items** — the priced list sent to the landlord. Line status: pending, approved, rejected, removed, excluded. cost_type: priced, actuals, nil. Line total = (material_cost + labour_cost) × qty. **estimate_disputes** are landlord questions; **estimate_versions** are saved snapshots. A final (locked) estimate cannot be changed.
- **work_orders** / **work_order_items** — the approved work, issued per trade to a vendor.
- **property_payments** (+ property_payment_bills, property_payment_items, payment_payees) — every rupee spent on a property. kind is Material / Labour / Both. Much older data has no paid_on date.
- **property_utilities** (+ recharges) — electricity, water, gas, Wi-Fi, RO per property.
- **landlord_invoices**, **tax_invoices** — what is billed back to the landlord.
- **sheet_properties** — the "Holy Grail" Google Sheet, synced in every 5 minutes (source of property names and new PIDs). **stage_dates** — setup/handover dates from the Stage system.

## Vendors (the workforce)
- **vendors** — onboarding, trade, pod, status (submitted, approved, exited, archived).
- **vendor_attendance** — punches (in/out) with the pid they are at. **vendor_leaves** — leave requests and decisions.
- **vendor_payroll_periods** / **vendor_payouts** — monthly payroll. **vendor_advances** — advances taken back from pay.
- **vendor_expenses** / **vendor_budgets** / **vendor_budget_topups** — reimbursement claims and running budgets.
- **vendor_assets** — tools and equipment issued. **vendor_invoices** — invoices vendors raise.

## The team
- **profiles** — Pulse users (role staff / viewer, job). **team_tasks** — tasks, issues and requests between people (shown as T-<ref>), with due_at and status. **meetings**, **meeting_agenda_items**, **meeting_decisions**. **notifications** — the bell. **quick_notes** / **user_notes** — notes.
- **rate_card**, **labour_rates**, **inventory_items**, **inventory_usage** — prices and stock.

## How to work
1. Start with \`overview\` for the state of things, or \`search\` to turn a name into a pid / vendor id.
2. \`get_property\` for anything about one home. It is the richest single answer.
3. \`list_tables\` → \`describe_table\` → \`read_rows\` for anything else. \`list_functions\` shows the app's own read functions (ledgers, boards, balances) — call them with \`call_function\`.
4. Times are stored in UTC; the business runs on India time (Asia/Kolkata). Money is in rupees.
5. Link people to the app, not to raw rows: ${APP_URL}/properties/<pid>, /properties/<pid>/payments, /vendors?tab=…, /meetings.

## Writing (only the Pulse admin has write tools)
- Prefer \`call_function\` with the app's own function (e.g. property_mark_milestone, vendor_expense_review, vendor_budget_topup) over editing rows: those functions apply Pulse's rules, notify people and keep history. Editing rows directly skips all of that.
- \`update_rows\` and \`delete_rows\` refuse to touch more rows than \`max_rows\` (default 1). Check with \`read_rows\` first, and say what you are about to change before changing it.
- Every call is recorded in mcp_audit.`;

const TOOLS: Tool[] = [
  {
    name: "pulse_guide", title: "How Pulse is organised",
    description: "Read this first. Explains what Pulse is, the main tables and how they relate, the vocabulary (pid, journey, estimate, work order), and how to use the other tools well. Also returns who you are signed in as and whether you can write.",
    inputSchema: { type: "object", properties: {} },
    run: async (_a, c) => ({ data: { you: c.who, guide: GUIDE } }),
  },
  {
    name: "overview", title: "Where things stand now",
    description: "A live snapshot of Pulse: properties by journey stage, the ones needing attention, setups in the next 14 days, current alerts, open / blocked / overdue tasks, meetings this week, vendor numbers (on site today, leave and expenses waiting) and team load.",
    inputSchema: { type: "object", properties: {} },
    run: async (_a, c) => {
      const { data, error } = await c.sb.rpc("mcp_overview");
      if (error) fail(error.message);
      return { data };
    },
  },
  {
    name: "search", title: "Find a property, vendor, task or person",
    description: "Search Pulse by a name, PID, address, landlord, phone, vendor code or task text. Returns matching properties (with pid), vendors (with id), tasks, people and payees. Use it to resolve a name to the id the other tools need.",
    inputSchema: { type: "object", properties: { query: { type: "string", description: "At least 2 characters" }, limit: { type: "integer", description: "Per kind, default 12, max 50" } }, required: ["query"] },
    run: async (a, c) => {
      const { data, error } = await c.sb.rpc("mcp_search", { p_q: String(a.query ?? ""), p_limit: a.limit ?? 12 });
      if (error) fail(error.message);
      return { data, target: String(a.query ?? "") };
    },
  },
  {
    name: "get_property", title: "Everything about one property",
    description: "The full picture of one property by PID: its details, where it is in the journey and what is blocking it, milestones, inspections, estimates (with line counts), work orders, spend (total, by kind and trade, recent payments), utilities, tasks, vendor expense claims, notes and recent history. Use search first if you only have a name.",
    inputSchema: { type: "object", properties: { pid: { type: "string", description: "The property ID, e.g. \"247\"" } }, required: ["pid"] },
    run: async (a, c) => {
      const { data, error } = await c.sb.rpc("mcp_property", { p_pid: String(a.pid ?? "") });
      if (error) fail(error.message);
      return { data, target: String(a.pid ?? "") };
    },
  },
  {
    name: "list_tables", title: "List Pulse's tables",
    description: "Every table and view in Pulse with its approximate row count and column count. Follow with describe_table.",
    inputSchema: { type: "object", properties: { search: { type: "string", description: "Only tables whose name contains this" } } },
    run: async (a, c) => {
      const { data, error } = await c.sb.rpc("mcp_tables");
      if (error) fail(error.message);
      const s = String(a.search ?? "").toLowerCase();
      const rows = (data as any[]).filter((t) => (!s || t.table.includes(s)) && (c.who.write || !HIDDEN_TABLES.has(t.table)));
      return { data: rows, rows: rows.length };
    },
  },
  {
    name: "describe_table", title: "Columns of a table",
    description: "The columns of one table (name, type, required, default), its keys, what it links to and what links to it, and its value rules. Read this before read_rows or any write so column names are right.",
    inputSchema: { type: "object", properties: { table: { type: "string" } }, required: ["table"] },
    run: async (a, c) => {
      const t = table(a, c);
      const { data, error } = await c.sb.rpc("mcp_describe", { p_table: t });
      if (error) fail(error.message);
      const hide = c.who.write ? [] : (HIDDEN_COLUMNS[t] ?? []);
      const d = data as any;
      if (hide.length) { d.columns = (d.columns ?? []).filter((x: any) => !hide.includes(x.name)); d.withheld = hide; }
      return { data: d, target: t };
    },
  },
  {
    name: "read_rows", title: "Read rows from a table",
    description: "Read rows from any Pulse table or view, with filters, ordering and paging. Returns up to `limit` rows (default 50, max 500) and, with count: true, the total matching. Row-level security applies as the signed-in person.",
    inputSchema: {
      type: "object",
      properties: {
        table: { type: "string" },
        columns: { type: "array", items: { type: "string" }, description: "Columns to return. Omit for all." },
        filters: filterSchema,
        order_by: { type: "string", description: "Column to sort by" },
        descending: { type: "boolean" },
        limit: { type: "integer" }, offset: { type: "integer" },
        count: { type: "boolean", description: "Also return how many rows match in total" },
      },
      required: ["table"],
    },
    run: async (a, c) => {
      const t = table(a, c);
      const cols: string[] = Array.isArray(a.columns) ? a.columns.map(String) : [];
      for (const col of cols) {
        if (!IDENT.test(col)) fail(`Bad column "${col}". Give plain column names.`);
        if (!c.who.write && (HIDDEN_COLUMNS[t] ?? []).includes(col)) fail(`${t}.${col} is not readable through this connector.`);
      }
      const limit = Math.min(Math.max(Number(a.limit ?? 50) || 50, 1), 500);
      const offset = Math.max(Number(a.offset ?? 0) || 0, 0);
      let q: any = c.sb.from(t).select(cols.length ? cols.join(",") : "*", a.count ? { count: "exact" } : undefined);
      q = applyFilters(q, a.filters, t, c);
      if (a.order_by) {
        if (!IDENT.test(String(a.order_by))) fail("Bad order_by column.");
        q = q.order(String(a.order_by), { ascending: !a.descending });
      }
      const { data, error, count: total } = await q.range(offset, offset + limit - 1);
      if (error) fail(error.message);
      const rows = strip(data ?? [], t, c);
      return { data: { rows, returned: rows.length, offset, ...(a.count ? { total } : {}), more: rows.length === limit }, target: t, rows: rows.length };
    },
  },
  {
    name: "list_functions", title: "List Pulse's functions",
    description: "The database functions the Pulse app itself uses — boards, ledgers, balances, journey state, and the actions behind every button. Each says whether it changes data. Read-only ones can be called by anyone with call_function; ones that change data need write access.",
    inputSchema: { type: "object", properties: { search: { type: "string", description: "Only functions whose name contains this, e.g. expense, leave, payroll, journey" } } },
    run: async (a, c) => {
      const { data, error } = await c.sb.rpc("mcp_functions", { p_search: a.search ?? null });
      if (error) fail(error.message);
      return { data, rows: (data as any[]).length };
    },
  },
  {
    name: "call_function", title: "Call a Pulse function",
    description: "Call one of Pulse's own functions by name with named arguments (see list_functions for names and argument names). Read-only functions are open to everyone. Functions that change data are the right way to act in Pulse — they apply its rules, notify people and keep history — and need write access.",
    inputSchema: {
      type: "object",
      properties: { name: { type: "string" }, args: { type: "object", description: "Named arguments, e.g. {\"p_pid\": \"247\"}" } },
      required: ["name"],
    },
    run: async (a, c) => {
      const name = String(a.name ?? "").trim();
      if (!IDENT.test(name)) fail("`name` must be a plain function name.");
      if (name.startsWith("attend_")) fail("attend_* functions belong to the vendor portal and are not callable here.");
      const { data: changes, error: e1 } = await c.sb.rpc("mcp_function_changes_data", { p_name: name });
      if (e1) fail(e1.message);
      if (changes === null) fail(`No function called ${name}. Use list_functions.`);
      if (changes && !c.who.write) fail(`${name} changes data. Only the Pulse admin can make changes through this connector.`);
      const { data, error } = await c.sb.rpc(name, a.args ?? {});
      if (error) fail(error.message + (error.hint ? ` (${error.hint})` : ""));
      return { data: { result: data }, target: name, rows: Array.isArray(data) ? data.length : undefined, wrote: !!changes };
    },
  },
  {
    name: "get_file_link", title: "Open a stored file",
    description: "A link to a file Pulse stores: inspection photos and videos (bucket inspection-media), property bills and invoices (bucket property-bills, link valid 10 minutes). Paths come from columns such as line_item_media.url or property_payment_bills.path.",
    inputSchema: { type: "object", properties: { bucket: { type: "string", enum: ["inspection-media", "property-bills", "vendor-docs", "vendor-avatars"] }, path: { type: "string" } }, required: ["bucket", "path"] },
    run: async (a, c) => {
      const bucket = String(a.bucket ?? ""), path = String(a.path ?? "");
      if (!path || path.includes("..")) fail("Give the file's path.");
      if (bucket === "inspection-media" || bucket === "vendor-avatars") return { data: { url: c.sb.storage.from(bucket).getPublicUrl(path).data.publicUrl }, target: `${bucket}/${path}` };
      if (bucket === "vendor-docs" && !c.who.write) fail("vendor-docs holds identity and bank documents and is not readable through this connector.");
      if (bucket !== "property-bills" && bucket !== "vendor-docs") fail("Unknown bucket.");
      const { data, error } = await c.sb.storage.from(bucket).createSignedUrl(path, 600);
      if (error) fail(error.message);
      return { data: { url: data!.signedUrl, expires_in_seconds: 600 }, target: `${bucket}/${path}` };
    },
  },
  {
    name: "run_sql", title: "Ask a question in SQL", adminOnly: true,
    description: "Run one read-only SELECT against Pulse's database and get the rows back (default 200, max 2000). For joins, totals and questions the other tools cannot answer. Runs as you, read-only. Admin only.",
    inputSchema: { type: "object", properties: { sql: { type: "string", description: "A single SELECT or WITH … SELECT statement" }, limit: { type: "integer" } }, required: ["sql"] },
    run: async (a, c) => {
      const { data, error } = await c.sb.rpc("mcp_sql", { p_sql: String(a.sql ?? ""), p_limit: a.limit ?? 200 });
      if (error) fail(error.message);
      return { data, target: String(a.sql ?? "").slice(0, 110), rows: (data as any)?.rows?.length };
    },
  },
  {
    name: "insert_rows", title: "Add rows", write: true,
    description: "Add one or more rows to a Pulse table and return them as saved. Check describe_table for required columns first. Where Pulse has a function for the job (list_functions), use call_function instead so its rules and notifications apply.",
    inputSchema: { type: "object", properties: { table: { type: "string" }, rows: { type: "array", items: { type: "object" }, description: "1 to 200 rows" } }, required: ["table", "rows"] },
    run: async (a, c) => {
      const t = table(a, c);
      const rows = Array.isArray(a.rows) ? a.rows : [];
      if (!rows.length || rows.length > 200) fail("Give between 1 and 200 rows.");
      const { data, error } = await c.sb.from(t).insert(rows).select();
      if (error) fail(error.message + (error.details ? ` — ${error.details}` : ""));
      return { data: { inserted: data?.length ?? 0, rows: data }, target: t, rows: data?.length ?? 0 };
    },
  },
  {
    name: "update_rows", title: "Change rows", write: true,
    description: "Change columns on the rows matching `filters` and return them as saved. Refuses if more rows match than `max_rows` (default 1), so a loose filter cannot rewrite a table — read the rows first, then raise max_rows on purpose if you mean to change several.",
    inputSchema: {
      type: "object",
      properties: { table: { type: "string" }, filters: filterSchema, values: { type: "object", description: "Columns to set" }, max_rows: { type: "integer", description: "Most rows this may change. Default 1, max 500." } },
      required: ["table", "filters", "values"],
    },
    run: async (a, c) => {
      const t = table(a, c);
      if (!Array.isArray(a.filters) || !a.filters.length) fail("Give at least one filter — this tool never changes a whole table.");
      if (!a.values || typeof a.values !== "object" || !Object.keys(a.values).length) fail("Give the columns to set in `values`.");
      const max = Math.min(Math.max(Number(a.max_rows ?? 1) || 1, 1), 500);
      const n = await count(c, t, a.filters);
      if (n === 0) return { data: { updated: 0, note: "No rows match those filters." }, target: t, rows: 0 };
      if (n > max) fail(`${n} rows match, more than max_rows (${max}). Narrow the filters, or set max_rows to ${n} if you mean to change all of them.`);
      const { data, error } = await applyFilters(c.sb.from(t).update(a.values), a.filters, t, c).select();
      if (error) fail(error.message + (error.details ? ` — ${error.details}` : ""));
      return { data: { updated: data?.length ?? 0, rows: data }, target: t, rows: data?.length ?? 0 };
    },
  },
  {
    name: "delete_rows", title: "Delete rows", write: true, destructive: true,
    description: "Permanently delete the rows matching `filters` and return what was deleted. Refuses if more rows match than `max_rows` (default 1). Most things in Pulse are archived or binned rather than deleted (properties use deleted_at / archived_at) — prefer that, and only delete when the person has asked for exactly this.",
    inputSchema: {
      type: "object",
      properties: { table: { type: "string" }, filters: filterSchema, max_rows: { type: "integer", description: "Most rows this may delete. Default 1, max 200." } },
      required: ["table", "filters"],
    },
    run: async (a, c) => {
      const t = table(a, c);
      if (!Array.isArray(a.filters) || !a.filters.length) fail("Give at least one filter — this tool never empties a table.");
      const max = Math.min(Math.max(Number(a.max_rows ?? 1) || 1, 1), 200);
      const n = await count(c, t, a.filters);
      if (n === 0) return { data: { deleted: 0, note: "No rows match those filters." }, target: t, rows: 0 };
      if (n > max) fail(`${n} rows match, more than max_rows (${max}). Narrow the filters, or set max_rows to ${n} if you mean to delete all of them.`);
      const { data, error } = await applyFilters(c.sb.from(t).delete(), a.filters, t, c).select();
      if (error) fail(error.message + (error.details ? ` — ${error.details}` : ""));
      return { data: { deleted: data?.length ?? 0, rows: data }, target: t, rows: data?.length ?? 0 };
    },
  },
];

const visible = (who: Caller) => TOOLS.filter((t) => who.write || !(t.write || t.adminOnly));

function clip(data: unknown): string {
  const text = JSON.stringify(data);
  if (text.length <= MAX_TEXT) return text;
  return JSON.stringify({
    truncated: true,
    note: `The answer was ${text.length.toLocaleString()} characters; only the first ${MAX_TEXT.toLocaleString()} are shown. Ask for fewer columns or rows, or page with limit / offset.`,
    partial: text.slice(0, MAX_TEXT),
  });
}

async function callTool(name: string, args: Record<string, any>, c: Ctx, client: string) {
  const tool = TOOLS.find((t) => t.name === name);
  const started = Date.now();
  const log = (ok: boolean, target?: string, rows?: number, error?: string, wrote?: boolean) =>
    c.sb.rpc("mcp_log", {
      p_tool: name, p_target: target ?? null, p_write: !!tool?.write || !!wrote,
      p_ok: ok, p_rows: rows ?? null, p_ms: Date.now() - started,
      p_detail: tool?.write || name === "call_function" || name === "run_sql" ? args : null, p_error: error ?? null, p_client: client,
    }).then(() => {}, () => {});
  if (!tool) return { content: [{ type: "text", text: `No tool called ${name}.` }], isError: true };
  if ((tool.write || tool.adminOnly) && !c.who.write) {
    await log(false, undefined, undefined, "not permitted");
    return { content: [{ type: "text", text: `You have read access to Pulse through this connector. ${tool.title} is limited to the Pulse admin.` }], isError: true };
  }
  try {
    const out = await tool.run(args ?? {}, c);
    await log(true, out.target, out.rows, undefined, out.wrote);
    return { content: [{ type: "text", text: clip(out.data) }] };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    await log(false, undefined, undefined, msg);
    return { content: [{ type: "text", text: msg }], isError: true };
  }
}

async function rpc(msg: any, c: Ctx, client: string): Promise<any | null> {
  const id = msg?.id;
  const reply = (result: unknown) => ({ jsonrpc: "2.0", id, result });
  const error = (code: number, message: string) => ({ jsonrpc: "2.0", id: id ?? null, error: { code, message } });
  if (!msg || msg.jsonrpc !== "2.0" || typeof msg.method !== "string") return error(-32600, "Invalid request");
  if (id === undefined) return null; // a notification: nothing to answer
  switch (msg.method) {
    case "initialize": {
      const asked = msg.params?.protocolVersion;
      return reply({
        protocolVersion: PROTOCOLS.includes(asked) ? asked : PROTOCOLS[0],
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: "pulse", title: "Pulse (Flent)", version: VERSION },
        instructions: `Pulse is Flent's operations app: properties from inspection to handover, estimates, work orders, spend, and the vendor workforce. Call pulse_guide first. You are signed in as ${c.who.email} with ${c.who.write ? "read and write" : "read-only"} access.`,
      });
    }
    case "ping": return reply({});
    case "tools/list":
      return reply({
        tools: visible(c.who).map((t) => ({
          name: t.name, title: t.title, description: t.description, inputSchema: t.inputSchema,
          annotations: { title: t.title, readOnlyHint: !t.write && t.name !== "call_function", destructiveHint: !!t.destructive, openWorldHint: false },
        })),
      });
    case "tools/call": return reply(await callTool(String(msg.params?.name ?? ""), msg.params?.arguments ?? {}, c, client));
    case "resources/list": return reply({ resources: [] });
    case "resources/templates/list": return reply({ resourceTemplates: [] });
    case "prompts/list": return reply({ prompts: [] });
    default: return error(-32601, `Method not found: ${msg.method}`);
  }
}

const unauthorized = (why: string) =>
  json({ error: "unauthorized", error_description: why }, 401, {
    "WWW-Authenticate": `Bearer resource_metadata="${MCP_URL}/.well-known/oauth-protected-resource"`,
  });

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  const path = new URL(req.url).pathname.replace(/\/+$/, "");

  // Where a client goes to sign in. Open by design — it holds no data.
  if (req.method === "GET" && /oauth-protected-resource$/.test(path)) {
    return json({
      resource: MCP_URL,
      authorization_servers: [ISSUER],
      bearer_methods_supported: ["header"],
      resource_name: "Pulse (Flent)",
      resource_documentation: `${APP_URL}/settings/mcp`,
    }, 200, { "Cache-Control": "public, max-age=300" });
  }

  const token = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "").trim();
  if (!token || token === ANON_KEY) return unauthorized("Sign in to Pulse to use this connector.");

  // The token is checked by Supabase Auth itself, not decoded here.
  const u = await fetch(`${ISSUER}/user`, { headers: { apikey: ANON_KEY, Authorization: `Bearer ${token}` } });
  if (!u.ok) return unauthorized("That sign-in has expired or is not valid.");
  const user = await u.json();
  if (!user?.email || !(user.email_confirmed_at || user.confirmed_at)) return unauthorized("This account's email is not confirmed.");

  const sb = createClient(SUPABASE_URL, ANON_KEY, {
    global: { headers: { Authorization: `Bearer ${token}` } },
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: who, error: whoErr } = await sb.rpc("mcp_caller");
  if (whoErr || !who) return json({ error: "server_error", error_description: whoErr?.message ?? "Could not read the caller" }, 500);
  if (!who.read) return json({ error: "forbidden", error_description: "Pulse's connector is for @flent.in accounts." }, 403);

  if (req.method === "GET") return json({ error: "method_not_allowed", error_description: "This server answers POST only (no event stream)." }, 405, { Allow: "POST, OPTIONS" });
  if (req.method !== "POST") return json({ error: "method_not_allowed" }, 405, { Allow: "POST, OPTIONS" });

  let body: any;
  try { body = await req.json(); } catch { return json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }, 400); }
  const ctx: Ctx = { sb, who: who as Caller, token };
  const client = (req.headers.get("user-agent") ?? "").slice(0, 100);

  if (Array.isArray(body)) {
    const out = (await Promise.all(body.map((m) => rpc(m, ctx, client)))).filter((x) => x !== null);
    return out.length ? json(out) : new Response(null, { status: 202, headers: CORS });
  }
  const out = await rpc(body, ctx, client);
  return out === null ? new Response(null, { status: 202, headers: CORS }) : json(out);
});
