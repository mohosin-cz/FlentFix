-- Pulse MCP (2026-12-17): the database side of the pulse-mcp edge function.
--
-- The function signs nobody in itself. An MCP client (Claude) gets a normal
-- Pulse user token through Supabase's OAuth server, and every read and write
-- the function makes is made WITH that token — so row-level security, the
-- view-only guard, final-estimate locks and every "who did this" column behave
-- exactly as they do in the app. Nothing here uses the service role.
--
-- Who may do what is decided in one place, mcp_caller():
--   read   any confirmed @flent.in account
--   write  mohosin@flent.in only
-- The edge function asks it on every call; the helpers below ask it again.

begin;

-- ── who is calling ─────────────────────────────────────────────────────────
create or replace function public.mcp_writers() returns text[]
language sql immutable as $$ select array['mohosin@flent.in'] $$;

create or replace function public.mcp_caller()
returns jsonb
language sql stable set search_path = public as $$
  select jsonb_build_object(
    'email', e,
    'read',  e like '%@flent.in' and e !~ '\s',
    'write', e = any(mcp_writers()),
    'viewer', pulse_is_viewer(),
    'name', (select full_name from profiles where lower(email) = e limit 1),
    'job',  (select job from profiles where lower(email) = e limit 1))
  from (select lower(coalesce(auth.jwt() ->> 'email', '')) e) x
$$;

create or replace function public.mcp_need_read() returns text
language plpgsql stable set search_path = public as $$
declare c jsonb := mcp_caller();
begin
  if not coalesce((c->>'read')::boolean, false) then raise exception 'Pulse MCP is for @flent.in accounts' using errcode = '42501'; end if;
  return c->>'email';
end $$;

-- ── audit: every tool call, who made it and what it touched ────────────────
create table if not exists public.mcp_audit (
  id         bigserial primary key,
  at         timestamptz not null default now(),
  email      text not null,
  tool       text not null,
  target     text,
  write      boolean not null default false,
  ok         boolean not null default true,
  rows       int,
  ms         int,
  detail     jsonb,
  error      text,
  client     text
);
create index if not exists mcp_audit_at_idx on public.mcp_audit (at desc);
create index if not exists mcp_audit_email_idx on public.mcp_audit (email, at desc);
alter table public.mcp_audit enable row level security;
drop policy if exists "own or admin read" on public.mcp_audit;
create policy "own or admin read" on public.mcp_audit for select to authenticated
  using (pulse_is_admin() or email = lower(coalesce(auth.jwt() ->> 'email', '')));
revoke all on public.mcp_audit from anon;
revoke insert, update, delete on public.mcp_audit from authenticated;

-- Written through this function only, so a caller cannot log as someone else.
create or replace function public.mcp_log(p_tool text, p_target text, p_write boolean, p_ok boolean, p_rows int, p_ms int,
  p_detail jsonb default null, p_error text default null, p_client text default null)
returns void
language plpgsql security definer set search_path = public as $$
declare e text := lower(coalesce(auth.jwt() ->> 'email', ''));
begin
  if e = '' then return; end if;
  insert into mcp_audit (email, tool, target, write, ok, rows, ms, detail, error, client)
  values (e, left(p_tool, 60), left(p_target, 120), coalesce(p_write, false), coalesce(p_ok, true), p_rows, p_ms,
          case when p_detail is null then null when length(p_detail::text) > 4000 then jsonb_build_object('truncated', left(p_detail::text, 3800)) else p_detail end,
          left(p_error, 500), left(p_client, 120));
exception when others then
  null;   -- the log must never be why a call fails
end $$;

-- ── the shape of Pulse ─────────────────────────────────────────────────────
create or replace function public.mcp_tables()
returns jsonb
language plpgsql stable set search_path = public as $$
begin
  perform mcp_need_read();
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'table', c.relname,
      'kind', case c.relkind when 'v' then 'view' when 'm' then 'view' else 'table' end,
      'rows', case when c.reltuples < 0 then null else c.reltuples::bigint end,
      'columns', (select count(*) from pg_attribute a where a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped),
      'readable', has_table_privilege(c.oid, 'select'),
      'about', obj_description(c.oid, 'pg_class')) order by c.relname)
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'public' and c.relkind in ('r', 'v', 'm')), '[]');
end $$;

create or replace function public.mcp_describe(p_table text)
returns jsonb
language plpgsql stable set search_path = public as $$
declare t oid;
begin
  perform mcp_need_read();
  select c.oid into t from pg_class c join pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'public' and c.relname = p_table and c.relkind in ('r', 'v', 'm');
  if t is null then raise exception 'No table or view called %', p_table; end if;
  return jsonb_build_object(
    'table', p_table,
    'about', obj_description(t, 'pg_class'),
    'rows', (select case when reltuples < 0 then null else reltuples::bigint end from pg_class where oid = t),
    'columns', (select jsonb_agg(jsonb_build_object(
                  'name', a.attname, 'type', format_type(a.atttypid, a.atttypmod), 'required', a.attnotnull and d.adbin is null,
                  'default', pg_get_expr(d.adbin, d.adrelid), 'about', col_description(t, a.attnum)) order by a.attnum)
                  from pg_attribute a left join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
                 where a.attrelid = t and a.attnum > 0 and not a.attisdropped),
    'keys', (select jsonb_agg(pg_get_constraintdef(k.oid)) from pg_constraint k where k.conrelid = t and k.contype in ('p', 'u')),
    'links', (select jsonb_agg(pg_get_constraintdef(k.oid)) from pg_constraint k where k.conrelid = t and k.contype = 'f'),
    'linked_from', (select jsonb_agg(distinct k.conrelid::regclass::text) from pg_constraint k where k.confrelid = t and k.contype = 'f'),
    'rules', (select jsonb_agg(pg_get_constraintdef(k.oid)) from pg_constraint k where k.conrelid = t and k.contype = 'c'));
end $$;

-- Functions the app itself calls. `changes_data` false means it only reads.
create or replace function public.mcp_functions(p_search text default null)
returns jsonb
language plpgsql stable set search_path = public as $$
begin
  perform mcp_need_read();
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'name', p.proname, 'args', pg_get_function_arguments(p.oid), 'returns', pg_get_function_result(p.oid),
      'changes_data', p.provolatile = 'v', 'about', obj_description(p.oid, 'pg_proc')) order by p.proname)
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.prokind = 'f' and p.prorettype <> 'trigger'::regtype
     and has_function_privilege(p.oid, 'execute')
     and p.proname not like 'mcp\_%' and p.proname not like 'attend\_%'
     and (p_search is null or p_search = '' or p.proname ilike '%' || p_search || '%')), '[]');
end $$;

-- Does calling this change anything? Any overload that might → yes.
create or replace function public.mcp_function_changes_data(p_name text)
returns boolean
language sql stable set search_path = public as $$
  select case when count(*) = 0 then null else bool_or(p.provolatile = 'v') end
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.proname = p_name and p.prokind = 'f'
$$;

-- ── free-form questions (write access only) ────────────────────────────────
-- One SELECT, run read-only as the caller, so row-level security still applies.
-- Limited to the writer because a free query can reach columns the structured
-- tools hide from everyone else (bank details, Wi-Fi passwords, link tokens).
create or replace function public.mcp_sql(p_sql text, p_limit int default 200)
returns jsonb
language plpgsql set search_path = public as $$
declare c jsonb := mcp_caller(); q text := btrim(coalesce(p_sql, '')); out jsonb; lim int := least(greatest(coalesce(p_limit, 200), 1), 2000);
begin
  if not coalesce((c->>'write')::boolean, false) then raise exception 'Free-form SQL is limited to the Pulse admin' using errcode = '42501'; end if;
  q := regexp_replace(q, ';\s*$', '');
  if q = '' then raise exception 'Give a SELECT statement'; end if;
  if q ~ ';' then raise exception 'One statement only'; end if;
  if q !~* '^\s*(select|with|table|values)\M' then raise exception 'Read-only: the statement must start with SELECT or WITH'; end if;
  perform set_config('transaction_read_only', 'on', true);
  execute format('select coalesce(jsonb_agg(to_jsonb(t)), ''[]'') from (select * from (%s) q limit %s) t', q, lim + 1) into out;
  return jsonb_build_object('rows', case when jsonb_array_length(out) > lim then out - lim else out end,
                            'truncated', jsonb_array_length(out) > lim, 'limit', lim);
end $$;

-- ── curated context ────────────────────────────────────────────────────────
create or replace function public.mcp_search(p_q text, p_limit int default 12)
returns jsonb
language plpgsql stable set search_path = public as $$
declare q text := btrim(coalesce(p_q, '')); pat text; lim int := least(greatest(coalesce(p_limit, 12), 1), 50);
begin
  perform mcp_need_read();
  if length(q) < 2 then raise exception 'Search for at least two characters'; end if;
  pat := '%' || replace(replace(q, '%', '\%'), '_', '\_') || '%';
  return jsonb_build_object(
    'properties', coalesce((select jsonb_agg(x) from (
        select p.pid, p.name, p.address, p.landlord_name, p.stage, split_part(p.owner_email, '@', 1) owner, p.setup_date, p.handover_date,
               p.archived_at is not null archived
          from properties p
         where p.deleted_at is null and (p.pid ilike pat or p.name ilike pat or p.address ilike pat or p.landlord_name ilike pat or p.landlord ilike pat)
         order by (p.pid = q) desc, p.created_at desc limit lim) x), '[]'),
    'vendors', coalesce((select jsonb_agg(x) from (
        select v.id, v.full_name, v.trade, v.status, v.vendor_code, v.phone, v.pod
          from vendors v where v.full_name ilike pat or v.vendor_code ilike pat or v.phone ilike pat or v.trade ilike pat
         order by (v.status = 'approved') desc, v.full_name limit lim) x), '[]'),
    'tasks', coalesce((select jsonb_agg(x) from (
        select 'T-' || t.ref ref, t.title, t.kind, t.status, t.pid, split_part(t.assigned_to, '@', 1) assigned_to, t.due_at
          from team_tasks t where t.title ilike pat or t.detail ilike pat or ('T-' || t.ref) ilike q
         order by t.created_at desc limit lim) x), '[]'),
    'people', coalesce((select jsonb_agg(x) from (
        select pr.email, pr.full_name, pr.role, pr.job, pr.status, pr.left_at is not null has_left
          from profiles pr where pr.full_name ilike pat or pr.email ilike pat limit lim) x), '[]'),
    'payees', coalesce((select jsonb_agg(x) from (
        select py.id, py.name, py.trade, py.phone from payment_payees py where py.name ilike pat limit lim) x), '[]'));
end $$;

-- Everything Pulse knows about one property, in one answer.
create or replace function public.mcp_property(p_pid text)
returns jsonb
language plpgsql stable set search_path = public as $$
declare p properties; pid_ text := btrim(coalesce(p_pid, '')); full_ boolean := coalesce((mcp_caller()->>'write')::boolean, false);
  safe jsonb;
begin
  perform mcp_need_read();
  select * into p from properties where pid = pid_ and deleted_at is null;
  if p.pid is null then
    if exists (select 1 from properties where pid = pid_) then raise exception 'PID % was deleted (it is in the bin)', pid_; end if;
    raise exception 'No property with PID %. Use search to find it by name.', pid_;
  end if;
  return jsonb_build_object(
    'property', to_jsonb(p),
    'sheet', (select to_jsonb(s) from sheet_properties s where s.pid = pid_ limit 1),
    'journey', (select to_jsonb(j) from property_journey_state('all') j where j.pid = pid_ limit 1),
    'milestones', property_milestones(pid_),
    'context', meeting_property_context(pid_),
    'inspections', coalesce((select jsonb_agg(to_jsonb(i) - 'config' order by i.created_at desc) from inspections i where i.pid = pid_), '[]'),
    'estimates', coalesce((select jsonb_agg((to_jsonb(e) - 'access_code_hash' - 'share_token') || jsonb_build_object(
          'lines', (select count(*) from estimate_items i where i.estimate_id = e.id and coalesce(i.status, 'pending') not in ('removed', 'excluded')),
          'approved_lines', (select count(*) from estimate_items i where i.estimate_id = e.id and i.status = 'approved'),
          'rejected_lines', (select count(*) from estimate_items i where i.estimate_id = e.id and i.status = 'rejected'),
          'query_messages', (select count(*) from estimate_disputes d where d.estimate_id = e.id))
          order by e.created_at desc) from estimates e where e.pid = pid_), '[]'),
    'work_orders', coalesce((select jsonb_agg((to_jsonb(w) - 'token') || jsonb_build_object(
          'items', (select count(*) from work_order_items i where i.work_order_id = w.id),
          'items_by_status', (select jsonb_object_agg(s, n) from (select coalesce(i.status, 'open') s, count(*) n from work_order_items i where i.work_order_id = w.id group by 1) x))
          order by w.created_at desc) from work_orders w where w.pid = pid_), '[]'),
    'payments', jsonb_build_object(
          'total', (select coalesce(sum(amount), 0) from property_payments where pid = pid_),
          'count', (select count(*) from property_payments where pid = pid_),
          'by_kind', (select jsonb_object_agg(kind, amt) from (select kind, sum(amount) amt from property_payments where pid = pid_ group by kind) x),
          'by_trade', (select jsonb_object_agg(coalesce(trade, 'none'), amt) from (select trade, sum(amount) amt from property_payments where pid = pid_ group by trade) x),
          'recent', coalesce((select jsonb_agg(x) from (select paid_on, payee_name, amount, kind, trade, description, source from property_payments
                               where pid = pid_ order by coalesce(paid_on, created_at::date) desc limit 20) x), '[]')),
    'utilities', coalesce((select jsonb_agg(case when full_ then to_jsonb(u) else to_jsonb(u) - 'wifi_password' - 'password' - 'lockbox_code' end)
                             from property_utilities u where u.pid = pid_), '[]'),
    'tasks', coalesce((select jsonb_agg(jsonb_build_object('ref', 'T-' || t.ref, 'title', t.title, 'kind', t.kind, 'status', t.status,
                                'assigned_to', split_part(t.assigned_to, '@', 1), 'due_at', t.due_at, 'blocked_reason', t.blocked_reason) order by t.created_at desc)
                         from team_tasks t where t.pid = pid_), '[]'),
    'vendor_expenses', coalesce((select jsonb_agg(jsonb_build_object('ref', 'EXP-' || e.ref, 'vendor', (select full_name from vendors where id = e.vendor_id),
                                'category', e.category, 'amount', coalesce(e.approved_amount, e.amount), 'spent_on', e.spent_on, 'status', e.status,
                                'in_payment_log', e.payment_id is not null) order by e.created_at desc)
                         from vendor_expenses e where e.pid = pid_ and e.status <> 'cancelled'), '[]'),
    'notes', coalesce((select jsonb_agg(jsonb_build_object('note', n.note, 'by', split_part(n.created_by, '@', 1), 'at', n.created_at) order by n.created_at desc)
                         from quick_notes n where n.pid = pid_), '[]'),
    'history', coalesce((select jsonb_agg(to_jsonb(y)) from (select j.stage, split_part(j.changed_by, '@', 1) changed_by, j.changed_at, j.notes
                                                        from property_journey j where j.pid = pid_ order by j.changed_at desc limit 30) y), '[]'),
    'app_link', 'https://flent-fix.vercel.app/properties/' || pid_);
end $$;

-- Where things stand across Pulse right now.
create or replace function public.mcp_overview()
returns jsonb
language plpgsql stable set search_path = public as $$
declare today date := (now() at time zone 'Asia/Kolkata')::date;
begin
  perform mcp_need_read();
  return jsonb_build_object(
    'today', today,
    'you', mcp_caller(),
    'properties', jsonb_build_object(
        'live', (select count(*) from properties where deleted_at is null and archived_at is null),
        'by_stage', (select jsonb_object_agg(stage_label, n) from (select stage_label, count(*) n from property_journey_state('all') group by 1 order by 2 desc) x),
        'needs_attention', coalesce((select jsonb_agg(x) from (
            select pid, property_name, split_part(owner_email, '@', 1) owner, stage_label, next_action_label, urgency, age_days, days_to_setup
              from property_journey_state('all') where urgency in ('overdue', 'high', 'urgent', 'now') order by age_days desc nulls last limit 25) x), '[]'),
        'setups_next_14_days', coalesce((select jsonb_agg(x) from (
            select pid, name, setup_date, handover_date, split_part(owner_email, '@', 1) owner from properties
             where deleted_at is null and setup_date between today and today + 14 order by setup_date) x), '[]')),
    'alerts', coalesce((select jsonb_agg(x) from (select category, pid, property_name, headline, detail, severity, overdue_by from alert_window('all') limit 40) x), '[]'),
    'tasks', jsonb_build_object(
        'open', (select count(*) from team_tasks where status in ('open', 'in_progress', 'blocked')),
        'blocked', (select count(*) from team_tasks where status = 'blocked'),
        'overdue', (select count(*) from team_tasks where status in ('open', 'in_progress', 'blocked') and due_at < now())),
    'meetings_next_7_days', coalesce((select jsonb_agg(x) from (select id, title, starts_at, status from meetings
                                       where starts_at between now() and now() + interval '7 days' and status <> 'cancelled' order by starts_at) x), '[]'),
    'vendors', jsonb_build_object(
        'active', (select count(*) from vendors where status = 'approved'),
        'on_site_today', (select count(distinct vendor_id) from vendor_attendance where (punched_at at time zone 'Asia/Kolkata')::date = today),
        'leave_pending', (select count(*) from vendor_leaves where status = 'pending'),
        'expenses_to_verify', (select count(*) from vendor_expenses where status = 'submitted'),
        'expenses_to_pay', (select coalesce(sum(coalesce(approved_amount, amount)), 0) from vendor_expenses where status = 'approved' and source = 'own')),
    'team', meeting_team_stats());
end $$;

-- ── grants ─────────────────────────────────────────────────────────────────
do $$
declare f text;
begin
  foreach f in array array['mcp_caller()', 'mcp_need_read()', 'mcp_tables()', 'mcp_describe(text)', 'mcp_functions(text)',
      'mcp_function_changes_data(text)', 'mcp_sql(text, int)', 'mcp_search(text, int)', 'mcp_property(text)', 'mcp_overview()',
      'mcp_log(text, text, boolean, boolean, int, int, jsonb, text, text)', 'mcp_writers()'] loop
    execute format('revoke all on function public.%s from public, anon', f);
    execute format('grant execute on function public.%s to authenticated', f);
  end loop;
end $$;

comment on table public.mcp_audit is 'Every Pulse MCP tool call: who, which tool, what it touched, whether it wrote.';

commit;
