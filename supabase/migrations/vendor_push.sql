-- Push notifications to the vendor portal (/attend).
--
-- Four moments reach a vendor's phone, the four the office chose:
--   wo_assigned   a work order is issued to them (draft → live, or reassigned)
--   wo_sent_back  an item they marked done is sent back (status → disputed)
--   leave_decided their leave request is approved or declined
--   payslip_ready a month's payout becomes visible to them (released_at set)
--
-- The shape: each moment's trigger writes one row to vendor_push_outbox, then
-- pokes the vendor-push edge function through pg_net. The function claims
-- unsent rows, delivers them with Web Push to every device the vendor turned
-- notifications on for, and records the result. The poke carries nothing —
-- the outbox is the only source — so the function can be called by anybody
-- and the worst it does is deliver what was already due.
--
-- A vendor signs in with an attend_session token, never a Supabase user, so
-- their devices are registered through security-definer RPCs that take that
-- token. anon has no table access.

create extension if not exists pg_net with schema extensions;

-- ── devices ─────────────────────────────────────────────────────────────────
create table if not exists public.vendor_push_subs (
  id           uuid primary key default gen_random_uuid(),
  vendor_id    uuid not null references public.vendors(id) on delete cascade,
  endpoint     text not null unique,
  p256dh       text not null,
  auth         text not null,
  user_agent   text,
  created_at   timestamptz not null default now(),
  last_ok_at   timestamptz,
  fail_count   int not null default 0
);
create index if not exists vendor_push_subs_vendor on public.vendor_push_subs (vendor_id);

alter table public.vendor_push_subs enable row level security;
drop policy if exists vendor_push_subs_staff_read on public.vendor_push_subs;
create policy vendor_push_subs_staff_read on public.vendor_push_subs for select to authenticated using (true);

-- ── outbox ──────────────────────────────────────────────────────────────────
create table if not exists public.vendor_push_outbox (
  id          uuid primary key default gen_random_uuid(),
  vendor_id   uuid not null references public.vendors(id) on delete cascade,
  kind        text not null check (kind in ('wo_assigned','wo_sent_back','leave_decided','payslip_ready','test')),
  title       text not null,
  body        text not null,
  url         text not null default '/attend',
  tag         text,                       -- same tag replaces on the phone instead of stacking
  ref_id      uuid,
  created_at  timestamptz not null default now(),
  claimed_at  timestamptz,
  sent_at     timestamptz,
  attempts    int not null default 0,
  result      text                        -- 'sent n/m', 'no device', or the last error
);
create index if not exists vendor_push_outbox_unsent on public.vendor_push_outbox (created_at) where sent_at is null;

alter table public.vendor_push_outbox enable row level security;
drop policy if exists vendor_push_outbox_staff_read on public.vendor_push_outbox;
create policy vendor_push_outbox_staff_read on public.vendor_push_outbox for select to authenticated using (true);

-- viewers stay read-only on every public table (see viewer_role.sql)
drop trigger if exists trg_viewer_read_only on public.vendor_push_subs;
create trigger trg_viewer_read_only before insert or update or delete on public.vendor_push_subs
  for each statement execute function public.pulse_block_viewer();
drop trigger if exists trg_viewer_read_only on public.vendor_push_outbox;
create trigger trg_viewer_read_only before insert or update or delete on public.vendor_push_outbox
  for each statement execute function public.pulse_block_viewer();

-- ── enqueue + poke ──────────────────────────────────────────────────────────
create or replace function public.vendor_push_enqueue(
  p_vendor uuid, p_kind text, p_title text, p_body text, p_url text, p_tag text, p_ref uuid)
returns void
language plpgsql
security definer
set search_path = public, extensions
as $$
begin
  if p_vendor is null then return; end if;
  insert into public.vendor_push_outbox (vendor_id, kind, title, body, url, tag, ref_id)
  values (p_vendor, p_kind, p_title, left(p_body, 240), coalesce(p_url, '/attend'), p_tag, p_ref);

  -- Only wake the sender when there is a device to send to. Without one the
  -- row stays as the record of what would have been said.
  if exists (select 1 from public.vendor_push_subs where vendor_id = p_vendor) then
    perform net.http_post(
      url := 'https://pjetqnlvyuuejcuvkare.supabase.co/functions/v1/vendor-push',
      body := '{}'::jsonb,
      headers := '{"Content-Type":"application/json"}'::jsonb,
      timeout_milliseconds := 5000);
  end if;
exception when others then
  -- A notification must never be the reason an assignment, a leave decision
  -- or a payroll release fails to save.
  raise warning 'vendor_push_enqueue: %', sqlerrm;
end $$;
revoke all on function public.vendor_push_enqueue(uuid, text, text, text, text, text, uuid) from public, anon, authenticated;

-- The sender's claim: rows not yet sent, not claimed in the last two minutes
-- (a crashed run releases its rows), fewer than five attempts. SKIP LOCKED so
-- two runs never take the same row.
create or replace function public.vendor_push_claim(p_limit int default 50)
returns setof public.vendor_push_outbox
language sql
security definer
set search_path = public
as $$
  update public.vendor_push_outbox o
     set claimed_at = now(), attempts = o.attempts + 1
   where o.id in (
     select id from public.vendor_push_outbox
      where sent_at is null
        and attempts < 5
        and (claimed_at is null or claimed_at < now() - interval '2 minutes')
        and created_at > now() - interval '2 days'      -- old news is not news
      order by created_at
      limit p_limit
      for update skip locked)
  returning o.*;
$$;
revoke all on function public.vendor_push_claim(int) from public, anon, authenticated;
grant execute on function public.vendor_push_claim(int) to service_role;

-- ── the four moments ────────────────────────────────────────────────────────
create or replace function public.vendor_push_wo_assigned()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare live_now boolean; live_before boolean;
begin
  live_now := new.vendor_id is not null and coalesce(new.status, '') in ('assigned', 'in_progress');
  if not live_now then return new; end if;
  if tg_op = 'UPDATE' then
    live_before := old.vendor_id is not distinct from new.vendor_id
                   and coalesce(old.status, '') not in ('', 'draft');
    if live_before then return new; end if;
  end if;

  perform public.vendor_push_enqueue(
    new.vendor_id, 'wo_assigned',
    'New work order',
    concat_ws(' · ', 'PID ' || new.pid, new.trade,
              case when new.scheduled_start is not null
                   then 'from ' || to_char(new.scheduled_start, 'DD Mon') end),
    '/attend?tab=wo&wo=' || new.token,
    'wo-' || new.id, new.id);
  return new;
end $$;

drop trigger if exists trg_vendor_push_wo_assigned on public.work_orders;
create trigger trg_vendor_push_wo_assigned
  after insert or update of status, vendor_id on public.work_orders
  for each row execute function public.vendor_push_wo_assigned();

create or replace function public.vendor_push_wo_sent_back()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare w public.work_orders;
begin
  if new.status <> 'disputed' or old.status = 'disputed' then return new; end if;
  select * into w from public.work_orders where id = new.work_order_id;
  if w.vendor_id is null then return new; end if;

  perform public.vendor_push_enqueue(
    w.vendor_id, 'wo_sent_back',
    'Sent back · PID ' || coalesce(w.pid, ''),
    coalesce(new.description, 'An item') ||
      case when nullif(trim(new.dispute_reason), '') is not null then ' — ' || new.dispute_reason else '' end,
    '/attend?tab=wo&wo=' || w.token,
    'wo-back-' || new.id, new.id);
  return new;
end $$;

drop trigger if exists trg_vendor_push_wo_sent_back on public.work_order_items;
create trigger trg_vendor_push_wo_sent_back
  after update of status on public.work_order_items
  for each row execute function public.vendor_push_wo_sent_back();

create or replace function public.vendor_push_leave_decided()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare span text;
begin
  if old.status <> 'pending' or new.status not in ('approved', 'declined') then return new; end if;
  span := case when new.end_date is null or new.end_date = new.start_date
               then to_char(new.start_date, 'DD Mon')
               else to_char(new.start_date, 'DD Mon') || ' – ' || to_char(new.end_date, 'DD Mon') end;

  perform public.vendor_push_enqueue(
    new.vendor_id, 'leave_decided',
    case new.status when 'approved' then 'Leave approved' else 'Leave declined' end,
    span ||
      case when new.status = 'approved' and coalesce(new.unpaid_days, 0) > 0
           then ' · ' || trim(to_char(new.unpaid_days, 'FM990.0')) || ' unpaid' else '' end ||
      case when nullif(trim(new.decision_note), '') is not null then ' — ' || new.decision_note else '' end,
    '/attend?tab=leave',
    'leave-' || new.id, new.id);
  return new;
end $$;

drop trigger if exists trg_vendor_push_leave_decided on public.vendor_leaves;
create trigger trg_vendor_push_leave_decided
  after update of status on public.vendor_leaves
  for each row execute function public.vendor_push_leave_decided();

-- released_at is the moment the vendor can see the month (payroll_vendor_visibility.sql)
create or replace function public.vendor_push_payslip_ready()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare m date;
begin
  if new.released_at is null or old.released_at is not null or new.vendor_id is null then return new; end if;
  select period_month into m from public.vendor_payroll_periods where id = new.period_id;

  perform public.vendor_push_enqueue(
    new.vendor_id, 'payslip_ready',
    'Payslip ready',
    coalesce(to_char(m, 'FMMonth YYYY'), 'This month') || ' is in your Payroll tab.',
    '/attend?tab=payroll',
    'pay-' || new.id, new.id);
  return new;
end $$;

drop trigger if exists trg_vendor_push_payslip_ready on public.vendor_payouts;
create trigger trg_vendor_push_payslip_ready
  after update of released_at on public.vendor_payouts
  for each row execute function public.vendor_push_payslip_ready();

-- ── the portal's side ───────────────────────────────────────────────────────
create or replace function public.attend_push_subscribe(
  p_token text, p_endpoint text, p_p256dh text, p_auth text, p_ua text default null)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare s public.attend_session;
begin
  select * into s from public.attend_session a where a.token = p_token and a.expires_at > now();
  if s.token is null then raise exception 'Session expired — sign in again'; end if;
  if p_endpoint !~ '^https://' or length(p_endpoint) > 1000 then raise exception 'Not a push endpoint'; end if;

  -- A phone handed to another vendor follows whoever signed in last.
  insert into public.vendor_push_subs (vendor_id, endpoint, p256dh, auth, user_agent)
  values (s.vendor_id, p_endpoint, p_p256dh, p_auth, left(p_ua, 300))
  on conflict (endpoint) do update
     set vendor_id = excluded.vendor_id, p256dh = excluded.p256dh, auth = excluded.auth,
         user_agent = excluded.user_agent, fail_count = 0;
end $$;
revoke all on function public.attend_push_subscribe(text, text, text, text, text) from public;
grant execute on function public.attend_push_subscribe(text, text, text, text, text) to anon, authenticated;

create or replace function public.attend_push_unsubscribe(p_token text, p_endpoint text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare s public.attend_session;
begin
  select * into s from public.attend_session a where a.token = p_token and a.expires_at > now();
  if s.token is null then raise exception 'Session expired — sign in again'; end if;
  delete from public.vendor_push_subs where endpoint = p_endpoint and vendor_id = s.vendor_id;
end $$;
revoke all on function public.attend_push_unsubscribe(text, text) from public;
grant execute on function public.attend_push_unsubscribe(text, text) to anon, authenticated;

-- "Send me a test" — proves the whole path on the vendor's own phone.
create or replace function public.attend_push_test(p_token text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare s public.attend_session;
begin
  select * into s from public.attend_session a where a.token = p_token and a.expires_at > now();
  if s.token is null then raise exception 'Session expired — sign in again'; end if;
  if exists (select 1 from public.vendor_push_outbox
              where vendor_id = s.vendor_id and kind = 'test' and created_at > now() - interval '30 seconds') then
    return;   -- one test at a time
  end if;
  perform public.vendor_push_enqueue(s.vendor_id, 'test', 'Notifications are on',
    'Flent will tell you here about new work, leave and payslips.', '/attend', 'test', null);
end $$;
revoke all on function public.attend_push_test(text) from public;
grant execute on function public.attend_push_test(text) to anon, authenticated;
