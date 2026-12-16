-- Pulse notifications on phone and desktop (2026-12-16).
--
-- The bell (journey_alerts.sql) already writes one `notifications` row per
-- person per event. This file:
--
--   1. sends every new row as a Web Push to each device that person turned on
--      (staff_push_subs), through the staff-push edge function. Same VAPID
--      keys as the vendor portal (vendor_push.sql).
--   2. lets each person switch types off and hold pushes for quiet hours
--      (staff_push_prefs). The bell still shows everything.
--   3. adds the events the bell did not have yet: a property assigned to you,
--      every property-journey step (setup dates from Stage, QC, handover,
--      closing, payments, Wi-Fi/RO/pest…), a PID made without an inspection,
--      a new PID in the Holy Grail, a landlord comment on a shared estimate
--      page, and utility changes made in Pulse.
--   4. runs the clock-driven sweep (setup tomorrow, vendor due tomorrow…) from
--      pg_cron, so it happens even when nobody opens Pulse.
--
-- Delivery: every row waits ~40 s (push_after) so a burst — a landlord
-- approving 20 items — leaves as one push per person/property/type. The
-- minute cron (staff_push_tick) wakes the sender when something is due.
-- notifications.push_result is the record: 'sent 2/2', 'no device',
-- 'type off', 'held for quiet hours', 'seen in app', the error…

begin;

-- ---------------------------------------------------------------------------
-- 1 · Categories — the switches people see. Keep in step with
--     src/utils/staffPush.js CATEGORIES.
-- ---------------------------------------------------------------------------
create or replace function public.notification_category(p_kind text)
returns text language sql immutable as $$
  select case
    when p_kind in ('landlord_approved', 'landlord_queried', 'estimate_decided', 'estimate_unopened', 'estimate_comment') then 'estimates'
    when p_kind in ('vendor_completed', 'disputed_twice', 'execution_tomorrow', 'vendor_leave') then 'work'
    when p_kind in ('setup_tomorrow', 'handover_tomorrow', 'setup_update') then 'setups'
    when p_kind in ('property_assigned', 'property_update', 'pid_no_inspection', 'hg_new_pid') then 'properties'
    when p_kind = 'utility_update' then 'utilities'
    when p_kind like 'exploratory%' then 'exploratory'
    when p_kind = 'push_test' then 'test'
    else 'other'
  end
$$;

-- ---------------------------------------------------------------------------
-- 2 · Push state on each notification
-- ---------------------------------------------------------------------------
alter table public.notifications
  add column if not exists push_after      timestamptz,
  add column if not exists pushed_at       timestamptz,
  add column if not exists push_result     text,
  add column if not exists push_attempts   int not null default 0,
  add column if not exists push_claimed_at timestamptz;

-- Everything already in the bell is history: never push it.
update public.notifications
   set pushed_at = now(), push_result = 'before push'
 where pushed_at is null;

create index if not exists notifications_push_due_idx
  on public.notifications (push_after) where pushed_at is null;

create or replace function public.notifications_push_delay()
returns trigger language plpgsql as $$
begin
  if new.push_after is null then
    new.push_after := now() + interval '40 seconds';
  end if;
  return new;
end $$;

drop trigger if exists trg_notifications_push_delay on public.notifications;
create trigger trg_notifications_push_delay before insert on public.notifications
  for each row execute function public.notifications_push_delay();

-- ---------------------------------------------------------------------------
-- 3 · Devices and settings (personal: no viewer guard — a view-only person
--     may still get notified; writes go through the RPCs below)
-- ---------------------------------------------------------------------------
create table if not exists public.staff_push_subs (
  id          uuid primary key default gen_random_uuid(),
  user_email  text not null,
  endpoint    text not null unique,
  p256dh      text not null,
  auth        text not null,
  ua          text,
  label       text,
  created_at  timestamptz not null default now(),
  last_ok_at  timestamptz,
  fail_count  int not null default 0
);
create index if not exists staff_push_subs_user_idx on public.staff_push_subs (user_email);

create table if not exists public.staff_push_prefs (
  user_email     text primary key,
  off_categories text[] not null default '{}',
  quiet_on       boolean not null default true,
  quiet_start    int not null default 22 check (quiet_start between 0 and 23),
  quiet_end      int not null default 8  check (quiet_end between 0 and 23),
  updated_at     timestamptz not null default now()
);

alter table public.staff_push_subs  enable row level security;
alter table public.staff_push_prefs enable row level security;
revoke all on public.staff_push_subs, public.staff_push_prefs from public, anon, authenticated;
grant select on public.staff_push_subs, public.staff_push_prefs to authenticated;

drop policy if exists "own rows" on public.staff_push_subs;
create policy "own rows" on public.staff_push_subs for select to authenticated
  using (user_email = lower(coalesce(auth.jwt() ->> 'email', '')));
drop policy if exists "own rows" on public.staff_push_prefs;
create policy "own rows" on public.staff_push_prefs for select to authenticated
  using (user_email = lower(coalesce(auth.jwt() ->> 'email', '')));

-- who may register a device: any approved Pulse user, as themselves
create or replace function public.staff_push_me()
returns text language plpgsql stable security definer set search_path = public as $$
declare v text := lower(coalesce(auth.jwt() ->> 'email', ''));
begin
  if auth.uid() is null or v = '' then raise exception 'Sign in first'; end if;
  if not exists (select 1 from profiles where id = auth.uid() and status = 'approved') then
    raise exception 'Your Pulse account is not approved yet';
  end if;
  return v;
end $$;

create or replace function public.staff_push_subscribe(
  p_endpoint text, p_p256dh text, p_auth text, p_ua text default null, p_label text default null)
returns uuid language plpgsql security definer set search_path = public as $$
declare v_me text := staff_push_me(); v_id uuid;
begin
  if coalesce(p_endpoint, '') !~ '^https://' or coalesce(p_p256dh, '') = '' or coalesce(p_auth, '') = '' then
    raise exception 'That device did not give a push address';
  end if;
  -- an endpoint belongs to one browser; whoever signs in there now owns it
  insert into staff_push_subs (user_email, endpoint, p256dh, auth, ua, label)
  values (v_me, p_endpoint, p_p256dh, p_auth, left(p_ua, 400), left(p_label, 60))
  on conflict (endpoint) do update
     set user_email = excluded.user_email, p256dh = excluded.p256dh, auth = excluded.auth,
         ua = excluded.ua, label = coalesce(excluded.label, staff_push_subs.label), fail_count = 0
  returning id into v_id;
  return v_id;
end $$;

create or replace function public.staff_push_unsubscribe(p_endpoint text default null, p_id uuid default null)
returns int language plpgsql security definer set search_path = public as $$
declare v_me text := staff_push_me(); n int;
begin
  delete from staff_push_subs
   where user_email = v_me and (endpoint = p_endpoint or id = p_id);
  get diagnostics n = row_count;
  return n;
end $$;

create or replace function public.staff_push_prefs_get()
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v_me text := staff_push_me(); p staff_push_prefs;
begin
  select * into p from staff_push_prefs where user_email = v_me;
  return jsonb_build_object(
    'off_categories', coalesce(to_jsonb(p.off_categories), '[]'::jsonb),
    'quiet_on',       coalesce(p.quiet_on, true),
    'quiet_start',    coalesce(p.quiet_start, 22),
    'quiet_end',      coalesce(p.quiet_end, 8));
end $$;

create or replace function public.staff_push_prefs_set(
  p_off_categories text[], p_quiet_on boolean, p_quiet_start int, p_quiet_end int)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_me text := staff_push_me();
begin
  if p_quiet_start not between 0 and 23 or p_quiet_end not between 0 and 23 then
    raise exception 'Quiet hours are whole hours, 0–23';
  end if;
  insert into staff_push_prefs (user_email, off_categories, quiet_on, quiet_start, quiet_end, updated_at)
  values (v_me, coalesce(p_off_categories, '{}'), coalesce(p_quiet_on, true), p_quiet_start, p_quiet_end, now())
  on conflict (user_email) do update
     set off_categories = excluded.off_categories, quiet_on = excluded.quiet_on,
         quiet_start = excluded.quiet_start, quiet_end = excluded.quiet_end, updated_at = now();
  return staff_push_prefs_get();
end $$;

-- the person's own recent deliveries, for the settings page
create or replace function public.staff_push_log(p_limit int default 30)
returns table (id uuid, kind text, pid text, title text, created_at timestamptz, pushed_at timestamptz, push_result text, push_after timestamptz)
language sql stable security definer set search_path = public as $$
  select n.id, n.kind, n.pid, n.title, n.created_at, n.pushed_at, n.push_result, n.push_after
    from notifications n
   where n.user_email = staff_push_me()
     and coalesce(n.push_result, '') <> 'before push'
   order by n.created_at desc
   limit least(greatest(coalesce(p_limit, 30), 1), 100)
$$;

-- ---------------------------------------------------------------------------
-- 4 · Waking the sender
-- ---------------------------------------------------------------------------
create or replace function public.staff_push_wake()
returns void language plpgsql security definer set search_path = public as $$
begin
  perform net.http_post(
    url := 'https://pjetqnlvyuuejcuvkare.supabase.co/functions/v1/staff-push',
    body := '{}'::jsonb,
    headers := '{"Content-Type":"application/json"}'::jsonb,
    timeout_milliseconds := 5000);
exception when others then null;   -- a push never breaks anything else
end $$;

create or replace function public.staff_push_tick()
returns void language plpgsql security definer set search_path = public as $$
begin
  if exists (select 1 from notifications where pushed_at is null and push_after <= now()) then
    perform staff_push_wake();
  end if;
end $$;

-- "Send a test" — to me, now, past quiet hours and switches
create or replace function public.staff_push_test()
returns int language plpgsql security definer set search_path = public as $$
declare v_me text := staff_push_me(); n int;
begin
  select count(*) into n from staff_push_subs where user_email = v_me;
  insert into notifications (user_email, kind, pid, title, body, route, dedupe_key, push_after)
  values (v_me, 'push_test', null, 'Pulse notifications are on',
          'This is a test. Important updates will arrive like this.', '/settings/notifications',
          'push_test:' || extract(epoch from clock_timestamp())::text, now());
  perform staff_push_wake();
  return n;
end $$;

-- ---------------------------------------------------------------------------
-- 5 · Claim (sender only). Sorts out what should not be sent, then hands over
--     what is due. Quiet hours are Indian Standard Time.
-- ---------------------------------------------------------------------------
create or replace function public.staff_push_claim(p_limit int default 200)
returns table (id uuid, user_email text, kind text, pid text, title text, body text, route text, created_at timestamptz)
language plpgsql security definer set search_path = public as $$
#variable_conflict use_column
declare
  v_local timestamp := now() at time zone 'Asia/Kolkata';
  v_h     int := extract(hour from v_local);
begin
  update notifications n set pushed_at = now(), push_result = 'too old'
   where n.pushed_at is null and n.created_at < now() - interval '36 hours';

  update notifications n set pushed_at = now(), push_result = 'gave up: ' || coalesce(n.push_result, '')
   where n.pushed_at is null and n.push_attempts >= 5;

  update notifications n set pushed_at = now(), push_result = 'seen in app'
   where n.pushed_at is null and n.kind <> 'push_test'
     and (n.read_at is not null or n.dismissed_at is not null);

  update notifications n set pushed_at = now(), push_result = 'type off'
    from staff_push_prefs p
   where n.pushed_at is null and n.kind <> 'push_test'
     and p.user_email = n.user_email
     and notification_category(n.kind) = any (p.off_categories);

  update notifications n set pushed_at = now(), push_result = 'no device'
   where n.pushed_at is null and n.push_after <= now()
     and not exists (select 1 from staff_push_subs s where s.user_email = n.user_email);

  -- quiet hours: hold until they end (default 22:00–08:00, on)
  update notifications n
     set push_result = 'held for quiet hours',
         push_after = ((date_trunc('day', v_local) + make_interval(hours => q.qe)
                        + case when make_interval(hours => q.qe) <= (v_local - date_trunc('day', v_local)) then interval '1 day' else interval '0' end)
                       at time zone 'Asia/Kolkata')
    from (select n2.id, coalesce(p.quiet_on, true) qon, coalesce(p.quiet_start, 22) qs, coalesce(p.quiet_end, 8) qe
            from notifications n2 left join staff_push_prefs p on p.user_email = n2.user_email
           where n2.pushed_at is null and n2.push_after <= now() and n2.kind <> 'push_test') q
   where n.id = q.id and q.qon and q.qs <> q.qe
     and case when q.qs > q.qe then v_h >= q.qs or v_h < q.qe else v_h >= q.qs and v_h < q.qe end;

  return query
  with c as (
    select n.id from notifications n
     where n.pushed_at is null and n.push_after <= now()
       and (n.push_claimed_at is null or n.push_claimed_at < now() - interval '5 minutes')
     order by n.created_at
     limit least(greatest(coalesce(p_limit, 200), 1), 500)
     for update skip locked)
  update notifications n set push_claimed_at = now(), push_attempts = n.push_attempts + 1
    from c where n.id = c.id
  returning n.id, n.user_email, n.kind, n.pid, n.title, n.body, n.route, n.created_at;
end $$;

-- ---------------------------------------------------------------------------
-- 6 · Who else hears: setup ops, and a general insert helper
-- ---------------------------------------------------------------------------
create or replace function public.pulse_setup_ops()
returns text[] language sql stable security definer set search_path = public as $$
  select coalesce(array_agg(lower(email)), '{}') from profiles
   where job = 'setup_ops' and status = 'approved' and left_at is null and email is not null
$$;

create or replace function public.notify_people(
  p_emails text[], p_kind text, p_pid text, p_title text, p_body text, p_route text, p_dedupe text)
returns int language plpgsql security definer set search_path = public as $$
declare
  v_actor text := nullif(lower(coalesce(auth.jwt() ->> 'email', '')), '');
  n int;
begin
  insert into notifications (user_email, kind, pid, title, body, route, dedupe_key)
  select distinct e, p_kind, p_pid, left(p_title, 200), left(nullif(p_body, ''), 400), p_route, p_dedupe
    from (select nullif(lower(btrim(x)), '') e from unnest(p_emails) x) t
   where e is not null and e like '%@%' and (v_actor is null or e <> v_actor)
  on conflict (user_email, dedupe_key) do nothing;
  get diagnostics n = row_count;
  return n;
exception when others then
  return 0;   -- a notification must never be why a save fails
end $$;

-- owner + assignee of a live property
create or replace function public.property_people(p_pid text)
returns text[] language sql stable security definer set search_path = public as $$
  select coalesce(array_remove(array[nullif(lower(owner_email), ''), nullif(lower(assigned_to), '')], null), '{}')
    from properties where pid = p_pid and deleted_at is null
$$;

-- ---------------------------------------------------------------------------
-- 7 · New events
-- ---------------------------------------------------------------------------

-- 7a · A property assigned to you (owner or assignee changed to you)
create or replace function public.trg_notify_property_assigned()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_actor text := nullif(lower(coalesce(auth.jwt() ->> 'email', '')), '');
  v_new text; v_old text; r text;
  v_name text := nullif(new.name, new.pid);
begin
  if new.deleted_at is not null then return new; end if;
  foreach r in array array['owner', 'assignee'] loop
    v_new := nullif(lower(case r when 'owner' then new.owner_email else new.assigned_to end), '');
    v_old := case when tg_op = 'UPDATE' then nullif(lower(case r when 'owner' then old.owner_email else old.assigned_to end), '') end;
    if v_new is null or v_new is not distinct from v_old then continue; end if;
    perform notify_people(array[v_new], 'property_assigned', new.pid,
      'You''re now the ' || r || ' of ' || new.pid,
      concat_ws(' · ', v_name, case when v_actor is not null then 'by ' || split_part(v_actor, '@', 1) end),
      '/properties/' || new.pid,
      'assigned:' || new.pid || ':' || r || ':' || extract(epoch from now())::bigint);
  end loop;
  return new;
exception when others then
  return new;   -- a notification must never be why a save fails
end $$;

drop trigger if exists trg_notify_property_assigned on public.properties;
create trigger trg_notify_property_assigned
  after insert or update of owner_email, assigned_to on public.properties
  for each row execute function public.trg_notify_property_assigned();

-- 7b · Every step in a property's journey
create or replace function public.journey_stage_label(p_stage text)
returns text language sql immutable as $$
  select case p_stage
    when 'setup_date'                 then 'Setup date'
    when 'handover_date'              then 'Handover date'
    when 'inspection_done'            then 'Inspection done'
    when 'estimate_created'           then 'Estimate created'
    when 'estimate_shared'            then 'Estimate shared'
    when 'estimate_approved'          then 'Estimate approved'
    when 'estimate_rejected'          then 'Estimate rejected'
    when 'estimate_final'             then 'Estimate made final'
    when 'wo_shared'                  then 'Work order shared'
    when 'qc_done'                    then 'QC done'
    when 'setup_closed'               then 'Setup closed'
    when 'handover_done'              then 'Handover done'
    when 'invoice_created'            then 'Invoice created'
    when 'payments_logged'            then 'Payments logged'
    when 'closed'                     then 'Property closed'
    when 'closed_without_invoice'     then 'Closed without an invoice'
    when 'wifi_requested'             then 'Wi-Fi requested'
    when 'ro_requested'               then 'RO requested'
    when 'pest_booked'                then 'Pest control booked'
    when 'utility_planned'            then 'Utilities planned'
    when 'exploratory_linked'         then 'Exploratory visit linked'
    when 'journey_paused'             then 'Journey paused'
    when 'journey_resumed'            then 'Journey resumed'
    when 'created_without_inspection' then 'PID created without an inspection'
    else initcap(replace(p_stage, '_', ' '))
  end
$$;

create or replace function public.trg_notify_property_journey()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_setup boolean := new.stage in ('setup_date', 'handover_date', 'setup_closed', 'qc_done', 'handover_done',
                                   'wifi_requested', 'ro_requested', 'pest_booked', 'utility_planned', 'created_without_inspection');
  v_kind  text := case when new.stage = 'created_without_inspection' then 'pid_no_inspection'
                       when v_setup then 'setup_update' else 'property_update' end;
  v_by    text := lower(coalesce(new.changed_by, ''));
  v_who   text := case when v_by like '%@%' then 'by ' || split_part(v_by, '@', 1)
                       when v_by = 'stage' then 'from Stage' end;
  v_name  text;
  v_title text := journey_stage_label(new.stage);
  v_to    text[];
begin
  if new.stage = 'owner_changed' then return new; end if;   -- 7a says it better
  select nullif(name, pid) into v_name from properties where pid = new.pid and deleted_at is null;
  if not found then return new; end if;

  if new.stage in ('setup_date', 'handover_date') then
    v_title := case when new.notes like 'moved%' then v_title || ' moved'
                    when new.notes = 'undone' then v_title || ' removed'
                    else v_title || ' set' end;
  end if;

  v_to := property_people(new.pid);
  if v_setup then v_to := v_to || pulse_setup_ops(); end if;
  if new.stage = 'created_without_inspection' then v_to := v_to || pulse_admins(); end if;

  perform notify_people(v_to, v_kind, new.pid,
    v_title || ' · ' || new.pid,
    concat_ws(' · ', v_name,
              nullif(nullif(regexp_replace(coalesce(new.notes, ''), '^(marked|moved) · ', ''), 'marked'), 'undone'),
              v_who),
    '/properties/' || new.pid,
    'journey:' || new.id);
  return new;
exception when others then
  return new;   -- a notification must never be why a save fails
end $$;

drop trigger if exists trg_notify_property_journey on public.property_journey;
create trigger trg_notify_property_journey after insert on public.property_journey
  for each row execute function public.trg_notify_property_journey();

-- 7c · A new PID in the Holy Grail (sync upserts, so AFTER INSERT = genuinely new)
create or replace function public.trg_notify_hg_new_pid()
returns trigger language plpgsql security definer set search_path = public as $$
declare v_to text[] := pulse_setup_ops() || pulse_admins(); n int; r record;
begin
  select count(*) into n from ins;
  if n = 0 then return null; end if;
  if n > 15 then   -- a re-import, not news: one line instead of a flood
    perform notify_people(v_to, 'hg_new_pid', null, n || ' new PIDs in the Holy Grail',
      'Open Properties to see what is not in Pulse yet', '/properties',
      'hg_bulk:' || extract(epoch from now())::bigint);
    return null;
  end if;
  for r in select * from ins loop
    perform notify_people(v_to, 'hg_new_pid', r.pid, 'New in the Holy Grail · ' || r.pid,
      concat_ws(' · ', nullif(r.property_name, ''), nullif(r.landlord_name, ''), 'not in Pulse yet'),
      '/properties', 'hg_new:' || r.pid);
  end loop;
  return null;
exception when others then
  return null;   -- a notification must never be why a save fails
end $$;

drop trigger if exists trg_notify_hg_new_pid on public.sheet_properties;
create trigger trg_notify_hg_new_pid after insert on public.sheet_properties
  referencing new table as ins
  for each statement execute function public.trg_notify_hg_new_pid();

-- 7d · A landlord comment on a shared estimate page (public/e/*.html)
create or replace function public.trg_notify_estimate_comment()
returns trigger language plpgsql security definer set search_path = public as $$
declare v_title text; v_to text[];
begin
  if new.author_kind <> 'guest' then return new; end if;
  select title into v_title from static_estimate_pages where slug = new.page_slug;
  select pulse_admins() || coalesce(array_agg(distinct lower(author_email)) filter (where author_email is not null), '{}')
    into v_to from static_estimate_comments where page_slug = new.page_slug and author_kind = 'flent';
  perform notify_people(v_to, 'estimate_comment', null,
    new.author_name || ' commented on ' || coalesce(v_title, 'an estimate'),
    left(new.body, 200),
    '/e/' || new.page_slug || '.html#' || new.item_key,
    'est_comment:' || new.id);
  return new;
exception when others then
  return new;   -- a notification must never be why a save fails
end $$;

drop trigger if exists trg_notify_estimate_comment on public.static_estimate_comments;
create trigger trg_notify_estimate_comment after insert on public.static_estimate_comments
  for each row execute function public.trg_notify_estimate_comment();

-- 7e · Utility changes made in Pulse (the sheet import has no signed-in user
--      and is skipped). Secrets are named, never sent.
create or replace function public.trg_notify_utility_change()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_actor text := nullif(lower(coalesce(auth.jwt() ->> 'email', '')), '');
  r       public.property_utilities;
  v_type  text;
  v_what  text[] := '{}';
  v_verb  text;
begin
  if v_actor is null then return null; end if;
  if tg_op = 'DELETE' then r := old; else r := new; end if;
  v_type := coalesce(nullif(r.custom_type, ''),
              case r.utility_type when 'wifi' then 'Wi-Fi' when 'water_purifier' then 'Water purifier'
                                  when 'pest_control' then 'Pest control'
                                  else initcap(replace(coalesce(r.utility_type, 'utility'), '_', ' ')) end);
  if tg_op = 'UPDATE' then
    if new.provider        is distinct from old.provider        then v_what := array_append(v_what, 'provider'); end if;
    if new.plan_type       is distinct from old.plan_type       then v_what := array_append(v_what, 'plan'); end if;
    if new.account_number  is distinct from old.account_number  then v_what := array_append(v_what, 'account no.'); end if;
    if new.billing_amount  is distinct from old.billing_amount  then v_what := array_append(v_what, ('amount ₹' || coalesce(new.billing_amount::text, '—'))); end if;
    if new.billing_cycle   is distinct from old.billing_cycle   then v_what := array_append(v_what, 'billing cycle'); end if;
    if new.status          is distinct from old.status          then v_what := array_append(v_what, ('status ' || coalesce(new.status, '—'))); end if;
    if new.start_date      is distinct from old.start_date      then v_what := array_append(v_what, 'start date'); end if;
    if new.last_recharged_on is distinct from old.last_recharged_on then v_what := array_append(v_what, ('recharged ' || coalesce(to_char(new.last_recharged_on, 'DD Mon'), '—'))); end if;
    if new.ssid            is distinct from old.ssid            then v_what := array_append(v_what, 'Wi-Fi name'); end if;
    if new.wifi_password   is distinct from old.wifi_password   then v_what := array_append(v_what, 'Wi-Fi password'); end if;
    if new.password        is distinct from old.password and new.wifi_password is not distinct from old.wifi_password then v_what := array_append(v_what, 'password'); end if;
    if new.lockbox_code    is distinct from old.lockbox_code    then v_what := array_append(v_what, 'lockbox code'); end if;
    if new.invoice_link    is distinct from old.invoice_link    then v_what := array_append(v_what, 'invoice'); end if;
    if new.notes           is distinct from old.notes           then v_what := array_append(v_what, 'notes'); end if;
    if cardinality(v_what) = 0 then return null; end if;
  end if;
  v_verb := case tg_op when 'INSERT' then 'added' when 'DELETE' then 'removed' else 'updated' end;
  perform notify_people(property_people(r.pid) || pulse_setup_ops(), 'utility_update', r.pid,
    v_type || ' ' || v_verb || ' · ' || r.pid,
    concat_ws(' · ', nullif(r.provider, ''), nullif(array_to_string(v_what, ', '), ''), 'by ' || split_part(v_actor, '@', 1)),
    '/properties/' || r.pid || '/utilities',
    -- one per utility per change kind per 15 minutes: a run of edits is one push
    'utility:' || r.id || ':' || lower(tg_op) || ':' || (extract(epoch from now())::bigint / 900));
  return null;
exception when others then
  return null;   -- a notification must never be why a save fails
end $$;

drop trigger if exists trg_notify_utility_change on public.property_utilities;
create trigger trg_notify_utility_change after insert or update or delete on public.property_utilities
  for each row execute function public.trg_notify_utility_change();

-- ---------------------------------------------------------------------------
-- 8 · Grants
-- ---------------------------------------------------------------------------
revoke all on function public.staff_push_me()                                        from public, anon;
revoke all on function public.staff_push_subscribe(text, text, text, text, text)     from public, anon;
revoke all on function public.staff_push_unsubscribe(text, uuid)                     from public, anon;
revoke all on function public.staff_push_prefs_get()                                 from public, anon;
revoke all on function public.staff_push_prefs_set(text[], boolean, int, int)        from public, anon;
revoke all on function public.staff_push_log(int)                                    from public, anon;
revoke all on function public.staff_push_test()                                      from public, anon;
grant execute on function public.staff_push_subscribe(text, text, text, text, text)  to authenticated;
grant execute on function public.staff_push_unsubscribe(text, uuid)                  to authenticated;
grant execute on function public.staff_push_prefs_get()                              to authenticated;
grant execute on function public.staff_push_prefs_set(text[], boolean, int, int)     to authenticated;
grant execute on function public.staff_push_log(int)                                 to authenticated;
grant execute on function public.staff_push_test()                                   to authenticated;

revoke all on function public.staff_push_claim(int)  from public, anon, authenticated;
revoke all on function public.staff_push_wake()      from public, anon, authenticated;
revoke all on function public.staff_push_tick()      from public, anon, authenticated;
revoke all on function public.notify_people(text[], text, text, text, text, text, text) from public, anon, authenticated;
revoke all on function public.property_people(text)  from public, anon, authenticated;
revoke all on function public.pulse_setup_ops()      from public, anon, authenticated;
grant execute on function public.staff_push_claim(int) to service_role;

commit;

-- ---------------------------------------------------------------------------
-- 9 · Schedules (outside the transaction: cron.schedule is idempotent by name)
-- ---------------------------------------------------------------------------
select cron.schedule('staff-push-tick', '* * * * *', 'select public.staff_push_tick()');
select cron.schedule('journey-alerts-sweep', '*/15 * * * *', 'select public.journey_alerts_sweep()');
