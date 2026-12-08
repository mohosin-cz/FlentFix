-- Vendor notifications, controlled from Pulse (/vendors?tab=notify).
--
-- Builds on vendor_push.sql. Adds:
--   · custom messages from staff — to one vendor, a picked set, or everyone —
--     with {placeholders} filled per vendor from their live state
--   · sending later (send_at), and a one-minute pg_cron tick that wakes the
--     sender for anything due, which also retries failed deliveries
--   · an on/off switch per automatic kind (vendor_push_settings)
--   · staff_push_audience(): every active vendor with what the page filters
--     on — phone on or not, checked in today, on site now, current work order,
--     due/overdue, on leave
--
-- Staff only = an approved Pulse profile that is not a viewer and has not left.

create extension if not exists pg_cron;

-- ── who may send ────────────────────────────────────────────────────────────
create or replace function public.pulse_is_staff()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (select 1 from public.profiles p
                  where p.id = auth.uid() and p.status = 'approved'
                    and coalesce(p.role, 'staff') <> 'viewer' and p.left_at is null);
$$;

-- ── outbox: custom kind, who sent it, batches, later ────────────────────────
alter table public.vendor_push_outbox drop constraint if exists vendor_push_outbox_kind_check;
alter table public.vendor_push_outbox add constraint vendor_push_outbox_kind_check
  check (kind in ('wo_assigned','wo_sent_back','leave_decided','payslip_ready','test','custom'));
alter table public.vendor_push_outbox add column if not exists sent_by   text;
alter table public.vendor_push_outbox add column if not exists batch_id  uuid;
alter table public.vendor_push_outbox add column if not exists preset    text;
alter table public.vendor_push_outbox add column if not exists send_at   timestamptz not null default now();
alter table public.vendor_push_outbox add column if not exists cancelled_at timestamptz;
create index if not exists vendor_push_outbox_batch on public.vendor_push_outbox (batch_id) where batch_id is not null;
create index if not exists vendor_push_outbox_recent on public.vendor_push_outbox (created_at desc);

-- the log page updates live
do $$ begin
  alter publication supabase_realtime add table public.vendor_push_outbox;
exception when duplicate_object then null; end $$;

-- Claim only what is due and not cancelled. The 2-day staleness window counts
-- from when it was due, so a message scheduled for next week is not "old news".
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
      where sent_at is null and cancelled_at is null
        and send_at <= now()
        and attempts < 5
        and (claimed_at is null or claimed_at < now() - interval '2 minutes')
        and send_at > now() - interval '2 days'
      order by send_at
      limit p_limit
      for update skip locked)
  returning o.*;
$$;
revoke all on function public.vendor_push_claim(int) from public, anon, authenticated;
grant execute on function public.vendor_push_claim(int) to service_role;

create or replace function public.vendor_push_poke()
returns void
language plpgsql
security definer
set search_path = public, extensions
as $$
begin
  perform net.http_post(
    url := 'https://pjetqnlvyuuejcuvkare.supabase.co/functions/v1/vendor-push',
    body := '{}'::jsonb,
    headers := '{"Content-Type":"application/json"}'::jsonb,
    timeout_milliseconds := 5000);
exception when others then
  raise warning 'vendor_push_poke: %', sqlerrm;
end $$;
revoke all on function public.vendor_push_poke() from public, anon, authenticated;

-- Every minute: anything due (scheduled, or a failed delivery waiting for
-- another try) to a vendor with a phone → wake the sender. Costs one cheap
-- query a minute when there is nothing to do.
create or replace function public.vendor_push_tick()
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if exists (select 1 from public.vendor_push_outbox o
              where o.sent_at is null and o.cancelled_at is null and o.send_at <= now()
                and o.attempts < 5 and o.send_at > now() - interval '2 days'
                and (o.claimed_at is null or o.claimed_at < now() - interval '2 minutes')
                and exists (select 1 from public.vendor_push_subs s where s.vendor_id = o.vendor_id)) then
    perform public.vendor_push_poke();
  end if;
end $$;
revoke all on function public.vendor_push_tick() from public, anon, authenticated;

do $$ begin
  perform cron.unschedule('vendor-push-tick');
exception when others then null; end $$;
select cron.schedule('vendor-push-tick', '* * * * *', 'select public.vendor_push_tick()');

-- ── automatic kinds on/off ──────────────────────────────────────────────────
create table if not exists public.vendor_push_settings (
  kind        text primary key check (kind in ('wo_assigned','wo_sent_back','leave_decided','payslip_ready')),
  enabled     boolean not null default true,
  updated_by  text,
  updated_at  timestamptz not null default now()
);
insert into public.vendor_push_settings (kind) values
  ('wo_assigned'), ('wo_sent_back'), ('leave_decided'), ('payslip_ready')
on conflict (kind) do nothing;

alter table public.vendor_push_settings enable row level security;
drop policy if exists vendor_push_settings_read on public.vendor_push_settings;
create policy vendor_push_settings_read on public.vendor_push_settings for select to authenticated using (true);
drop policy if exists vendor_push_settings_write on public.vendor_push_settings;
create policy vendor_push_settings_write on public.vendor_push_settings for update to authenticated
  using (public.pulse_is_staff()) with check (public.pulse_is_staff());
drop trigger if exists trg_viewer_read_only on public.vendor_push_settings;
create trigger trg_viewer_read_only before insert or update or delete on public.vendor_push_settings
  for each statement execute function public.pulse_block_viewer();

-- The automatic triggers go through here; a switched-off kind is not queued at
-- all (nothing to find later, nothing sent).
create or replace function public.vendor_push_enqueue(
  p_vendor uuid, p_kind text, p_title text, p_body text, p_url text, p_tag text, p_ref uuid)
returns void
language plpgsql
security definer
set search_path = public, extensions
as $$
begin
  if p_vendor is null then return; end if;
  if exists (select 1 from public.vendor_push_settings where kind = p_kind and not enabled) then return; end if;

  insert into public.vendor_push_outbox (vendor_id, kind, title, body, url, tag, ref_id)
  values (p_vendor, p_kind, p_title, left(p_body, 240), coalesce(p_url, '/attend'), p_tag, p_ref);

  if exists (select 1 from public.vendor_push_subs where vendor_id = p_vendor) then
    perform public.vendor_push_poke();
  end if;
exception when others then
  raise warning 'vendor_push_enqueue: %', sqlerrm;
end $$;
revoke all on function public.vendor_push_enqueue(uuid, text, text, text, text, text, uuid) from public, anon, authenticated;

-- ── who can be reached, and their state right now ───────────────────────────
create or replace function public.staff_push_audience()
returns table (
  vendor_id      uuid,
  full_name      text,
  phone          text,
  trade          text,
  team           text,
  devices        int,
  last_ok_at     timestamptz,
  last_sent_at   timestamptz,
  on_leave       boolean,
  checked_in_at  timestamptz,      -- first IN today (IST)
  on_clock       boolean,          -- last punch today is IN
  site_pid       text,             -- PID of today's last punch
  wo_pid         text,             -- current work order
  wo_property    text,
  wo_token       text,
  wo_end         date,
  open_wos       int,
  wo_due_today   boolean,
  wo_overdue     boolean
)
language plpgsql
stable
security definer
set search_path = public
as $$
declare today date := (now() at time zone 'Asia/Kolkata')::date;
begin
  if not public.pulse_is_staff() then raise exception 'Staff only'; end if;

  return query
  with v as (
    select x.* from public.vendors x
     where x.status = 'approved' and x.exited_at is null and x.archived_at is null
  ),
  punches as (
    select a.vendor_id,
           min(a.punched_at) filter (where a.punch_type = 'in') as first_in,
           (array_agg(a.punch_type order by a.punched_at desc))[1] as last_type,
           (array_agg(a.pid order by a.punched_at desc) filter (where a.pid is not null))[1] as last_pid
      from public.vendor_attendance a
     where (a.punched_at at time zone 'Asia/Kolkata')::date = today
     group by a.vendor_id
  ),
  wos as (
    select w.vendor_id, w.pid, w.token, w.scheduled_start, w.scheduled_end,
           count(*) over (partition by w.vendor_id) as n,
           -- the one that matters today: running today, else the next to start, else the oldest late one
           row_number() over (partition by w.vendor_id order by
             (coalesce(w.scheduled_start, today) <= today and coalesce(w.scheduled_end, today) >= today) desc,
             (w.scheduled_start > today) desc,
             w.scheduled_start nulls last, w.issued_at desc nulls last) as rk
      from public.work_orders w
     where w.status in ('assigned', 'in_progress') and w.vendor_id is not null
  )
  select v.id, v.full_name, v.phone, v.trade, v.team,
         (select count(*)::int from public.vendor_push_subs s where s.vendor_id = v.id),
         (select max(s.last_ok_at) from public.vendor_push_subs s where s.vendor_id = v.id),
         (select max(o.sent_at) from public.vendor_push_outbox o where o.vendor_id = v.id and o.result like 'sent%'),
         coalesce(public.vendor_on_leave(v.id, today), false),
         p.first_in,
         coalesce(p.last_type = 'in', false),
         p.last_pid,
         w.pid,
         nullif(pr.name, w.pid),
         w.token,
         w.scheduled_end,
         coalesce(w.n, 0)::int,
         coalesce(w.scheduled_end = today, false),
         coalesce(w.scheduled_end < today, false)
    from v
    left join punches p on p.vendor_id = v.id
    left join wos w on w.vendor_id = v.id and w.rk = 1
    left join public.properties pr on pr.pid = w.pid and pr.deleted_at is null
   order by v.full_name;
end $$;
revoke all on function public.staff_push_audience() from public, anon;
grant execute on function public.staff_push_audience() to authenticated;

-- ── send ────────────────────────────────────────────────────────────────────
-- Placeholders, filled per vendor:
--   {first_name} {name} {pid} {property} {site_pid} {wo_end} {today}
-- {pid}/{property} are the vendor's current work order (falling back to the
-- PID they punched in at today). A message that uses one is skipped for a
-- vendor who has none, rather than sent with a hole in it.
-- p_link: home | wo | leave | payroll
create or replace function public.staff_push_send(
  p_vendor_ids uuid[], p_title text, p_body text,
  p_link text default 'home', p_preset text default null, p_send_at timestamptz default null)
returns table (vendor_id uuid, full_name text, outcome text)
language plpgsql
security definer
set search_path = public
as $$
declare
  me     text := lower(coalesce(auth.jwt() ->> 'email', ''));
  batch  uuid := gen_random_uuid();
  due    timestamptz := greatest(coalesce(p_send_at, now()), now());
  later  boolean := p_send_at is not null and p_send_at > now() + interval '1 minute';
  needs_pid boolean := (coalesce(p_title, '') || coalesce(p_body, '')) ~ '\{(pid|property)\}';
  needs_site boolean := (coalesce(p_title, '') || coalesce(p_body, '')) ~ '\{site_pid\}';
  r record; t text; b text; u text; v_pid text; v_prop text; any_device boolean := false;
begin
  if not public.pulse_is_staff() then raise exception 'Staff only'; end if;
  if nullif(trim(p_title), '') is null then raise exception 'Add a title'; end if;
  if nullif(trim(p_body), '') is null then raise exception 'Add a message'; end if;
  if length(p_title) > 80 then raise exception 'Title is too long (80 max)'; end if;
  if length(p_body) > 400 then raise exception 'Message is too long (400 max)'; end if;
  if coalesce(p_link, 'home') not in ('home', 'wo', 'leave', 'payroll') then raise exception 'Unknown link'; end if;
  if coalesce(array_length(p_vendor_ids, 1), 0) = 0 then raise exception 'Pick at least one vendor'; end if;
  if array_length(p_vendor_ids, 1) > 300 then raise exception 'Too many vendors in one send'; end if;
  if p_send_at is not null and p_send_at > now() + interval '30 days' then raise exception 'Schedule within 30 days'; end if;

  for r in select a.* from public.staff_push_audience() a where a.vendor_id = any(p_vendor_ids) loop
    v_pid  := coalesce(r.wo_pid, r.site_pid);
    v_prop := coalesce(r.wo_property, case when v_pid is not null then (select nullif(pp.name, v_pid) from public.properties pp where pp.pid = v_pid and pp.deleted_at is null limit 1) end, 'PID ' || v_pid);

    if needs_pid and v_pid is null then
      vendor_id := r.vendor_id; full_name := r.full_name; outcome := 'skipped: no work order or site today'; return next; continue;
    end if;
    if needs_site and r.site_pid is null then
      vendor_id := r.vendor_id; full_name := r.full_name; outcome := 'skipped: not checked in at a PID today'; return next; continue;
    end if;

    t := p_title; b := p_body;
    t := replace(replace(replace(replace(replace(replace(replace(t,
           '{first_name}', split_part(coalesce(r.full_name, ''), ' ', 1)), '{name}', coalesce(r.full_name, '')),
           '{pid}', coalesce(v_pid, '')), '{property}', coalesce(v_prop, '')), '{site_pid}', coalesce(r.site_pid, '')),
           '{wo_end}', coalesce(to_char(r.wo_end, 'DD Mon'), '')), '{today}', to_char(now() at time zone 'Asia/Kolkata', 'DD Mon'));
    b := replace(replace(replace(replace(replace(replace(replace(b,
           '{first_name}', split_part(coalesce(r.full_name, ''), ' ', 1)), '{name}', coalesce(r.full_name, '')),
           '{pid}', coalesce(v_pid, '')), '{property}', coalesce(v_prop, '')), '{site_pid}', coalesce(r.site_pid, '')),
           '{wo_end}', coalesce(to_char(r.wo_end, 'DD Mon'), '')), '{today}', to_char(now() at time zone 'Asia/Kolkata', 'DD Mon'));

    u := case coalesce(p_link, 'home')
           when 'wo' then case when r.wo_token is not null then '/attend?tab=wo&wo=' || r.wo_token else '/attend?tab=wo' end
           when 'leave' then '/attend?tab=leave'
           when 'payroll' then '/attend?tab=payroll'
           else '/attend' end;

    if r.devices = 0 then
      insert into public.vendor_push_outbox (vendor_id, kind, title, body, url, tag, sent_by, batch_id, preset, send_at, sent_at, result)
      values (r.vendor_id, 'custom', t, b, u, 'custom-' || batch, me, batch, p_preset, due, now(), 'no device');
      vendor_id := r.vendor_id; full_name := r.full_name; outcome := 'no device'; return next;
    else
      insert into public.vendor_push_outbox (vendor_id, kind, title, body, url, tag, sent_by, batch_id, preset, send_at)
      values (r.vendor_id, 'custom', t, b, u, 'custom-' || batch, me, batch, p_preset, due);
      any_device := true;
      vendor_id := r.vendor_id; full_name := r.full_name; outcome := case when later then 'scheduled' else 'queued' end; return next;
    end if;
  end loop;

  if any_device and not later then perform public.vendor_push_poke(); end if;
end $$;
revoke all on function public.staff_push_send(uuid[], text, text, text, text, timestamptz) from public, anon;
grant execute on function public.staff_push_send(uuid[], text, text, text, text, timestamptz) to authenticated;

-- Cancel what has not gone yet — a whole scheduled batch, or one row.
create or replace function public.staff_push_cancel(p_batch uuid default null, p_id uuid default null)
returns int
language plpgsql
security definer
set search_path = public
as $$
declare n int;
begin
  if not public.pulse_is_staff() then raise exception 'Staff only'; end if;
  update public.vendor_push_outbox
     set cancelled_at = now(), result = 'cancelled by ' || lower(coalesce(auth.jwt() ->> 'email', ''))
   where sent_at is null and cancelled_at is null
     and ((p_batch is not null and batch_id = p_batch) or (p_id is not null and id = p_id));
  get diagnostics n = row_count;
  return n;
end $$;
revoke all on function public.staff_push_cancel(uuid, uuid) from public, anon;
grant execute on function public.staff_push_cancel(uuid, uuid) to authenticated;

-- Try a failed one again now: back in the queue with a fresh attempt budget.
create or replace function public.staff_push_retry(p_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if not public.pulse_is_staff() then raise exception 'Staff only'; end if;
  update public.vendor_push_outbox
     set attempts = 0, claimed_at = null, sent_at = null, cancelled_at = null, send_at = now(), result = 'retrying'
   where id = p_id;
  perform public.vendor_push_poke();
end $$;
revoke all on function public.staff_push_retry(uuid) from public, anon;
grant execute on function public.staff_push_retry(uuid) to authenticated;
