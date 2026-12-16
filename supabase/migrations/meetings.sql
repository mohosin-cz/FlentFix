-- Meetings · Phase 1 (2026-12-17).
--
-- One place for the team's meetings: recurring series and on-the-fly ones, an
-- agenda drafted from Pulse (carry-overs, blockers, overdue tasks, properties
-- going wrong, setups this week, new properties), decisions, and tasks /
-- issues / requests between Pulse users with a TAT.
--
--   meeting_series        the weekly meetings (weekday + time, India time)
--   meetings              one row per occurrence, or an ad-hoc meeting
--   meeting_agenda_items  the agenda; source_key stops a suggestion landing twice
--   meeting_decisions     what was decided, optionally about a PID
--   team_tasks            task | issue | request, requester → assignee, due_at = TAT
--   team_task_events      history + comments
--
-- Everything tells people through `notifications` (journey_alerts.sql), which
-- pulse_push.sql already sends to phones and desktops: meeting reminders, a new
-- task, blocked, done, due soon, overdue, comments.
--
-- meetings_tick() runs every 5 minutes from pg_cron: creates the next two
-- weeks of occurrences, sends reminders, and chases due / overdue tasks.
--
-- Phase 2 (Slack tickets) and Phase 3 (recording, transcript, summary) add to
-- these tables; nothing here depends on them.

begin;

-- ---------------------------------------------------------------------------
-- 1 · Tables
-- ---------------------------------------------------------------------------
create table if not exists public.meeting_series (
  id           uuid primary key default gen_random_uuid(),
  title        text not null check (length(btrim(title)) between 2 and 120),
  kind         text not null default 'team' check (kind in ('team', 'property_review', 'tickets', 'one_on_one', 'other')),
  weekday      int  not null check (weekday between 0 and 6),          -- 0 = Sunday, India time
  start_time   time not null,
  duration_min int  not null default 45 check (duration_min between 5 and 480),
  attendees    text[] not null default '{}',
  description  text,
  active       boolean not null default true,
  created_by   text,
  created_at   timestamptz not null default now()
);

create table if not exists public.meetings (
  id              uuid primary key default gen_random_uuid(),
  series_id       uuid references public.meeting_series(id) on delete set null,
  title           text not null check (length(btrim(title)) between 2 and 120),
  kind            text not null default 'team' check (kind in ('team', 'property_review', 'tickets', 'one_on_one', 'other')),
  starts_at       timestamptz not null,
  duration_min    int not null default 45 check (duration_min between 5 and 480),
  attendees       text[] not null default '{}',
  status          text not null default 'scheduled' check (status in ('scheduled', 'live', 'done', 'cancelled')),
  started_at      timestamptz,
  ended_at        timestamptz,
  notes           text,
  summary         text,
  created_by      text,
  created_at      timestamptz not null default now(),
  reminded_at     timestamptz,
  day_reminded_at timestamptz,
  unique (series_id, starts_at)
);
create index if not exists meetings_when_idx on public.meetings (starts_at);

create table if not exists public.team_tasks (
  id             uuid primary key default gen_random_uuid(),
  ref            bigserial unique,                                    -- T-12, for talking about it
  title          text not null check (length(btrim(title)) between 2 and 200),
  detail         text,
  kind           text not null default 'task' check (kind in ('task', 'issue', 'request')),
  pid            text,
  requested_by   text not null,
  assigned_to    text not null,
  priority       text not null default 'normal' check (priority in ('low', 'normal', 'high', 'urgent')),
  due_at         timestamptz,                                         -- the TAT
  status         text not null default 'open' check (status in ('open', 'in_progress', 'blocked', 'done', 'cancelled')),
  blocked_reason text,
  meeting_id     uuid references public.meetings(id) on delete set null,
  agenda_item_id uuid,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  started_at     timestamptz,
  done_at        timestamptz,
  done_by        text
);
create index if not exists team_tasks_assignee_idx on public.team_tasks (assigned_to, status);
create index if not exists team_tasks_pid_idx      on public.team_tasks (pid);
create index if not exists team_tasks_due_idx      on public.team_tasks (due_at) where status not in ('done', 'cancelled');

create table if not exists public.meeting_agenda_items (
  id           uuid primary key default gen_random_uuid(),
  meeting_id   uuid not null references public.meetings(id) on delete cascade,
  position     int  not null default 0,
  title        text not null check (length(btrim(title)) between 1 and 240),
  kind         text not null default 'topic' check (kind in ('topic', 'property', 'task', 'blocker', 'ticket')),
  pid          text,
  task_id      uuid references public.team_tasks(id) on delete set null,
  source       text not null default 'manual' check (source in ('manual', 'carryover', 'auto')),
  source_key   text,
  detail       text,
  notes        text,
  status       text not null default 'pending' check (status in ('pending', 'discussed', 'skipped', 'carried')),
  owner_email  text,
  created_by   text,
  created_at   timestamptz not null default now(),
  discussed_at timestamptz,
  unique (meeting_id, source_key)
);
create index if not exists meeting_agenda_meeting_idx on public.meeting_agenda_items (meeting_id, position);

create table if not exists public.meeting_decisions (
  id             uuid primary key default gen_random_uuid(),
  meeting_id     uuid not null references public.meetings(id) on delete cascade,
  agenda_item_id uuid references public.meeting_agenda_items(id) on delete set null,
  pid            text,
  body           text not null check (length(btrim(body)) between 2 and 1000),
  created_by     text,
  created_at     timestamptz not null default now()
);
create index if not exists meeting_decisions_pid_idx on public.meeting_decisions (pid);

create table if not exists public.team_task_events (
  id         bigserial primary key,
  task_id    uuid not null references public.team_tasks(id) on delete cascade,
  at         timestamptz not null default now(),
  by         text,
  kind       text not null check (kind in ('created', 'status', 'reassigned', 'due', 'priority', 'comment')),
  note       text,
  old_value  text,
  new_value  text
);
create index if not exists team_task_events_task_idx on public.team_task_events (task_id, at);

-- ---------------------------------------------------------------------------
-- 2 · Access: all staff read and write; view-only people read
-- ---------------------------------------------------------------------------
do $$
declare t text;
begin
  foreach t in array array['meeting_series', 'meetings', 'meeting_agenda_items', 'meeting_decisions', 'team_tasks', 'team_task_events'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from public, anon', t);
    execute format('grant select, insert, update, delete on public.%I to authenticated', t);
    execute format('drop policy if exists "staff all" on public.%I', t);
    execute format('create policy "staff all" on public.%I for all to authenticated using (public.pulse_is_staff() or public.pulse_is_viewer()) with check (public.pulse_is_staff())', t);
    execute format('drop trigger if exists trg_viewer_read_only on public.%I', t);
    execute format('create trigger trg_viewer_read_only before insert or update or delete on public.%I for each statement execute function public.pulse_block_viewer()', t);
  end loop;
end $$;
grant usage, select on sequence public.team_tasks_ref_seq, public.team_task_events_id_seq to authenticated;

-- ---------------------------------------------------------------------------
-- 3 · Notification types → the switches on /settings/notifications
--     (replaces pulse_push.sql's version; keep in step with staffPush.js)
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
    when p_kind like 'meeting%' then 'meetings'
    when p_kind like 'task%' then 'tasks'
    when p_kind = 'push_test' then 'test'
    else 'other'
  end
$$;

create or replace function public.pulse_me()
returns text language sql stable as $$
  select nullif(lower(coalesce(auth.jwt() ->> 'email', '')), '')
$$;

create or replace function public.pulse_short_name(p_email text)
returns text language sql stable security definer set search_path = public as $$
  select coalesce(
    (select nullif(split_part(btrim(full_name), ' ', 1), '') from profiles where lower(email) = lower(p_email) limit 1),
    initcap(split_part(split_part(coalesce(p_email, ''), '@', 1), '.', 1)))
$$;

-- "today 5:30 pm" · "tomorrow 11 am" · "Fri 19 Dec, 4 pm" — India time
create or replace function public.pulse_when(p_at timestamptz)
returns text language sql stable as $$
  select case
    when p_at is null then null
    when (p_at at time zone 'Asia/Kolkata')::date = (now() at time zone 'Asia/Kolkata')::date then 'today '
    when (p_at at time zone 'Asia/Kolkata')::date = (now() at time zone 'Asia/Kolkata')::date + 1 then 'tomorrow '
    else to_char(p_at at time zone 'Asia/Kolkata', 'Dy DD Mon, ')
  end || btrim(to_char(p_at at time zone 'Asia/Kolkata', 'HH12:MI am'))
$$;

-- ---------------------------------------------------------------------------
-- 4 · Tasks: stamps, history, notifications
-- ---------------------------------------------------------------------------
create or replace function public.team_tasks_stamp()
returns trigger language plpgsql as $$
declare v_me text := pulse_me();
begin
  new.assigned_to  := lower(btrim(new.assigned_to));
  new.title        := btrim(new.title);
  new.pid          := nullif(btrim(coalesce(new.pid, '')), '');
  if tg_op = 'INSERT' then
    new.requested_by := lower(btrim(coalesce(v_me, new.requested_by)));
    new.created_at   := now();
  else
    new.requested_by := old.requested_by;
    new.ref          := old.ref;
    new.created_at   := old.created_at;
  end if;
  new.updated_at := now();
  if new.status = 'blocked' and coalesce(btrim(new.blocked_reason), '') = '' then
    raise exception 'Say what is blocking it';
  end if;
  if new.status <> 'blocked' then new.blocked_reason := null; end if;
  if new.status = 'in_progress' and new.started_at is null then new.started_at := now(); end if;
  if new.status = 'done' and (tg_op = 'INSERT' or old.status <> 'done') then
    new.done_at := now(); new.done_by := v_me;
  elsif new.status <> 'done' then
    new.done_at := null; new.done_by := null;
  end if;
  return new;
end $$;

drop trigger if exists trg_team_tasks_stamp on public.team_tasks;
create trigger trg_team_tasks_stamp before insert or update on public.team_tasks
  for each row execute function public.team_tasks_stamp();

create or replace function public.team_tasks_after()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_me    text := pulse_me();
  v_by    text := coalesce(pulse_short_name(v_me), 'Pulse');
  v_route text := '/meetings?tab=tasks&task=' || new.id;
  v_what  text := case new.kind when 'issue' then 'issue' when 'request' then 'request' else 'task' end;
  v_tail  text := concat_ws(' · ', case when new.pid is not null then 'PID ' || new.pid end,
                                   case when new.due_at is not null then 'due ' || pulse_when(new.due_at) end,
                                   case when new.priority in ('high', 'urgent') then new.priority end);
begin
  if tg_op = 'INSERT' then
    insert into team_task_events (task_id, by, kind, new_value) values (new.id, v_me, 'created', new.assigned_to);
    perform notify_people(array[new.assigned_to], 'task_assigned', new.pid,
      'New ' || v_what || ' from ' || v_by || ': ' || new.title, v_tail, v_route,
      'task_assigned:' || new.id || ':' || new.assigned_to);
    return new;
  end if;

  if new.assigned_to is distinct from old.assigned_to then
    insert into team_task_events (task_id, by, kind, old_value, new_value) values (new.id, v_me, 'reassigned', old.assigned_to, new.assigned_to);
    perform notify_people(array[new.assigned_to], 'task_assigned', new.pid,
      v_by || ' gave you a ' || v_what || ': ' || new.title, v_tail, v_route,
      'task_assigned:' || new.id || ':' || new.assigned_to || ':' || extract(epoch from now())::bigint);
  end if;

  if new.status is distinct from old.status then
    insert into team_task_events (task_id, by, kind, old_value, new_value, note)
    values (new.id, v_me, 'status', old.status, new.status, new.blocked_reason);
    if new.status = 'blocked' then
      perform notify_people(array[new.requested_by, new.assigned_to], 'task_blocked', new.pid,
        'Blocked: ' || new.title, concat_ws(' · ', new.blocked_reason, 'by ' || v_by), v_route,
        'task_blocked:' || new.id || ':' || extract(epoch from now())::bigint);
    elsif new.status = 'done' then
      perform notify_people(array[new.requested_by], 'task_done', new.pid,
        'Done: ' || new.title, 'by ' || v_by, v_route, 'task_done:' || new.id || ':' || extract(epoch from now())::bigint);
    elsif old.status in ('done', 'cancelled') then
      perform notify_people(array[new.assigned_to, new.requested_by], 'task_reopened', new.pid,
        'Reopened: ' || new.title, 'by ' || v_by, v_route, 'task_reopened:' || new.id || ':' || extract(epoch from now())::bigint);
    elsif new.status = 'cancelled' then
      perform notify_people(array[new.assigned_to, new.requested_by], 'task_cancelled', new.pid,
        'Cancelled: ' || new.title, 'by ' || v_by, v_route, 'task_cancelled:' || new.id);
    end if;
  end if;

  if new.due_at is distinct from old.due_at then
    insert into team_task_events (task_id, by, kind, old_value, new_value)
    values (new.id, v_me, 'due', pulse_when(old.due_at), pulse_when(new.due_at));
    perform notify_people(array[new.assigned_to, new.requested_by], 'task_due_changed', new.pid,
      'Due date changed: ' || new.title,
      concat_ws(' → ', coalesce(pulse_when(old.due_at), 'no date'), coalesce(pulse_when(new.due_at), 'no date')) || ' · by ' || v_by,
      v_route, 'task_due:' || new.id || ':' || extract(epoch from now())::bigint);
  end if;

  if new.priority is distinct from old.priority then
    insert into team_task_events (task_id, by, kind, old_value, new_value) values (new.id, v_me, 'priority', old.priority, new.priority);
  end if;
  return new;
exception when others then
  return new;   -- history and notifications never block a save
end $$;

drop trigger if exists trg_team_tasks_after on public.team_tasks;
create trigger trg_team_tasks_after after insert or update on public.team_tasks
  for each row execute function public.team_tasks_after();

-- comments: the client inserts kind = 'comment' only, as itself
create or replace function public.team_task_events_guard()
returns trigger language plpgsql as $$
begin
  if pulse_me() is not null and pg_trigger_depth() = 1 then
    if new.kind <> 'comment' then raise exception 'Only comments can be added by hand'; end if;
    if coalesce(btrim(new.note), '') = '' then raise exception 'Write the comment first'; end if;
    new.by := pulse_me(); new.at := now(); new.note := left(btrim(new.note), 2000);
  end if;
  return new;
end $$;

drop trigger if exists trg_team_task_events_guard on public.team_task_events;
create trigger trg_team_task_events_guard before insert on public.team_task_events
  for each row execute function public.team_task_events_guard();

create or replace function public.team_task_comment_notify()
returns trigger language plpgsql security definer set search_path = public as $$
declare t team_tasks;
begin
  if new.kind <> 'comment' then return new; end if;
  select * into t from team_tasks where id = new.task_id;
  perform notify_people(array[t.assigned_to, t.requested_by], 'task_comment', t.pid,
    pulse_short_name(new.by) || ' on "' || left(t.title, 80) || '"', left(new.note, 200),
    '/meetings?tab=tasks&task=' || t.id, 'task_comment:' || new.id);
  update team_tasks set updated_at = now() where id = t.id;
  return new;
exception when others then
  return new;
end $$;

drop trigger if exists trg_team_task_comment_notify on public.team_task_events;
create trigger trg_team_task_comment_notify after insert on public.team_task_events
  for each row execute function public.team_task_comment_notify();

-- ---------------------------------------------------------------------------
-- 5 · Meetings: stamps, occurrences, carry-over
-- ---------------------------------------------------------------------------
create or replace function public.meetings_stamp()
returns trigger language plpgsql as $$
declare v_me text := pulse_me();
begin
  new.attendees := coalesce((select array_agg(distinct lower(btrim(a))) from unnest(new.attendees) a where btrim(a) <> ''), '{}');
  if tg_op = 'INSERT' then
    new.created_by := coalesce(v_me, new.created_by);
    return new;
  end if;
  if new.status = 'live' and old.status <> 'live' then new.started_at := coalesce(new.started_at, now()); end if;
  if new.status = 'done' and old.status <> 'done' then
    new.ended_at := now();
    new.started_at := coalesce(new.started_at, new.ended_at);
  end if;
  if new.starts_at is distinct from old.starts_at then new.reminded_at := null; new.day_reminded_at := null; end if;
  return new;
end $$;

drop trigger if exists trg_meetings_stamp on public.meetings;
create trigger trg_meetings_stamp before insert or update on public.meetings
  for each row execute function public.meetings_stamp();

create or replace function public.meetings_after()
returns trigger language plpgsql security definer set search_path = public as $$
declare v_by text := pulse_short_name(pulse_me());
begin
  if tg_op = 'INSERT' then
    if new.series_id is null and new.status = 'scheduled' then    -- an on-the-fly meeting: tell the room
      perform notify_people(new.attendees, 'meeting_scheduled', null,
        'Meeting: ' || new.title, pulse_when(new.starts_at) || ' · ' || new.duration_min || ' min · set up by ' || coalesce(v_by, 'Pulse'),
        '/meetings/' || new.id, 'meeting_scheduled:' || new.id);
    end if;
    return new;
  end if;
  if new.status = 'done' and old.status <> 'done' then
    -- what was not reached is offered to the next meeting of the series
    update meeting_agenda_items set status = 'carried' where meeting_id = new.id and status = 'pending';
  end if;
  if new.status = 'cancelled' and old.status <> 'cancelled' then
    perform notify_people(new.attendees, 'meeting_cancelled', null, 'Cancelled: ' || new.title,
      pulse_when(new.starts_at) || coalesce(' · by ' || v_by, ''), '/meetings', 'meeting_cancelled:' || new.id);
  elsif new.starts_at is distinct from old.starts_at and new.status = 'scheduled' then
    perform notify_people(new.attendees, 'meeting_moved', null, 'Moved: ' || new.title,
      pulse_when(old.starts_at) || ' → ' || pulse_when(new.starts_at) || coalesce(' · by ' || v_by, ''),
      '/meetings/' || new.id, 'meeting_moved:' || new.id || ':' || extract(epoch from new.starts_at)::bigint);
  end if;
  return new;
exception when others then
  return new;
end $$;

drop trigger if exists trg_meetings_after on public.meetings;
create trigger trg_meetings_after after insert or update on public.meetings
  for each row execute function public.meetings_after();

create or replace function public.agenda_items_stamp()
returns trigger language plpgsql as $$
begin
  if tg_op = 'INSERT' then
    new.created_by := coalesce(pulse_me(), new.created_by);
    if new.position = 0 then
      select coalesce(max(position), 0) + 10 into new.position from meeting_agenda_items where meeting_id = new.meeting_id;
    end if;
  elsif new.status = 'discussed' and old.status <> 'discussed' then
    new.discussed_at := now();
  end if;
  new.pid := nullif(btrim(coalesce(new.pid, '')), '');
  return new;
end $$;

drop trigger if exists trg_agenda_items_stamp on public.meeting_agenda_items;
create trigger trg_agenda_items_stamp before insert or update on public.meeting_agenda_items
  for each row execute function public.agenda_items_stamp();

create or replace function public.meeting_decisions_stamp()
returns trigger language plpgsql as $$
begin
  new.created_by := coalesce(pulse_me(), new.created_by);
  new.pid := nullif(btrim(coalesce(new.pid, '')), '');
  return new;
end $$;

drop trigger if exists trg_meeting_decisions_stamp on public.meeting_decisions;
create trigger trg_meeting_decisions_stamp before insert on public.meeting_decisions
  for each row execute function public.meeting_decisions_stamp();

-- the next two weeks of every active series
create or replace function public.meetings_generate()
returns int language plpgsql security definer set search_path = public as $$
declare n int;
begin
  insert into meetings (series_id, title, kind, starts_at, duration_min, attendees, created_by)
  select s.id, s.title, s.kind, (d::date + s.start_time) at time zone 'Asia/Kolkata', s.duration_min, s.attendees, s.created_by
    from meeting_series s
    cross join generate_series((now() at time zone 'Asia/Kolkata')::date, (now() at time zone 'Asia/Kolkata')::date + 14, interval '1 day') d
   where s.active
     and extract(dow from d)::int = s.weekday
     and (d::date + s.start_time) at time zone 'Asia/Kolkata' > now() - interval '1 hour'
  on conflict (series_id, starts_at) do nothing;
  get diagnostics n = row_count;
  return n;
end $$;

-- a series changed: untouched future occurrences follow it
create or replace function public.meeting_series_after()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'UPDATE' then
    delete from meetings m
     where m.series_id = new.id and m.status = 'scheduled' and m.starts_at > now()
       and coalesce(m.notes, '') = ''
       and not exists (select 1 from meeting_agenda_items a where a.meeting_id = m.id);
    update meetings m set title = new.title, kind = new.kind, attendees = new.attendees
     where m.series_id = new.id and m.status = 'scheduled' and m.starts_at > now();
  end if;
  perform meetings_generate();
  return new;
end $$;

drop trigger if exists trg_meeting_series_after on public.meeting_series;
create trigger trg_meeting_series_after after insert or update on public.meeting_series
  for each row execute function public.meeting_series_after();

create or replace function public.meeting_series_stamp()
returns trigger language plpgsql as $$
begin
  new.attendees := coalesce((select array_agg(distinct lower(btrim(a))) from unnest(new.attendees) a where btrim(a) <> ''), '{}');
  if tg_op = 'INSERT' then new.created_by := coalesce(pulse_me(), new.created_by); end if;
  return new;
end $$;

drop trigger if exists trg_meeting_series_stamp on public.meeting_series;
create trigger trg_meeting_series_stamp before insert or update on public.meeting_series
  for each row execute function public.meeting_series_stamp();

-- ---------------------------------------------------------------------------
-- 6 · The clock: occurrences, reminders, due and overdue tasks
-- ---------------------------------------------------------------------------
create or replace function public.meetings_tick()
returns void language plpgsql security definer set search_path = public as $$
declare
  m record; t record;
  v_local timestamp := now() at time zone 'Asia/Kolkata';
  n int;
begin
  perform meetings_generate();

  -- the morning of: "today 4 pm · 6 on the agenda" (once, from 8:30)
  if v_local::time >= time '08:30' then
    for m in select * from meetings
              where status = 'scheduled' and day_reminded_at is null
                and (starts_at at time zone 'Asia/Kolkata')::date = v_local::date
                and starts_at > now() + interval '90 minutes' loop
      select count(*) into n from meeting_agenda_items where meeting_id = m.id;
      perform notify_people(m.attendees, 'meeting_today', null,
        m.title || ' · ' || pulse_when(m.starts_at),
        case when n > 0 then n || ' on the agenda · add yours before it starts' else 'No agenda yet · add what you want discussed' end,
        '/meetings/' || m.id, 'meeting_today:' || m.id || ':' || v_local::date);
      update meetings set day_reminded_at = now() where id = m.id;
    end loop;
  end if;

  -- 15 minutes before
  for m in select * from meetings
            where status = 'scheduled' and reminded_at is null
              and starts_at between now() - interval '5 minutes' and now() + interval '16 minutes' loop
    perform notify_people(m.attendees, 'meeting_reminder', null,
      m.title || ' starts ' || case when m.starts_at <= now() + interval '1 minute' then 'now'
                                    else 'in ' || greatest(1, round(extract(epoch from m.starts_at - now()) / 60))::int || ' min' end,
      'Open it for the agenda and the property context', '/meetings/' || m.id,
      'meeting_reminder:' || m.id || ':' || extract(epoch from m.starts_at)::bigint);
    update meetings set reminded_at = now() where id = m.id;
  end loop;

  -- due within 2 hours
  for t in select * from team_tasks
            where status in ('open', 'in_progress', 'blocked') and due_at between now() and now() + interval '2 hours' loop
    perform notify_people(array[t.assigned_to], 'task_due_soon', t.pid,
      'Due ' || pulse_when(t.due_at) || ': ' || t.title,
      concat_ws(' · ', case when t.pid is not null then 'PID ' || t.pid end, 'from ' || pulse_short_name(t.requested_by)),
      '/meetings?tab=tasks&task=' || t.id, 'task_due_soon:' || t.id || ':' || extract(epoch from t.due_at)::bigint);
  end loop;

  -- overdue: when it tips over, then once a day (after 9:30) — assignee and requester
  for t in select * from team_tasks
            where status in ('open', 'in_progress', 'blocked') and due_at < now() and due_at > now() - interval '30 days' loop
    if (t.due_at at time zone 'Asia/Kolkata')::date = v_local::date or v_local::time >= time '09:30' then
      perform notify_people(array[t.assigned_to, t.requested_by], 'task_overdue', t.pid,
        'Overdue: ' || t.title,
        concat_ws(' · ', 'was due ' || pulse_when(t.due_at), pulse_short_name(t.assigned_to) || ' has it',
                         case when t.status = 'blocked' then 'blocked: ' || t.blocked_reason end),
        '/meetings?tab=tasks&task=' || t.id,
        'task_overdue:' || t.id || ':' || extract(epoch from t.due_at)::bigint || ':' || v_local::date);
    end if;
  end loop;
end $$;

-- ---------------------------------------------------------------------------
-- 7 · Agenda suggestions — what Pulse thinks this meeting should cover
-- ---------------------------------------------------------------------------
create or replace function public.meeting_agenda_suggestions(p_meeting uuid)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  m    meetings;
  prev uuid;
  res  jsonb;
begin
  if not (pulse_is_staff() or pulse_is_viewer()) then raise exception 'Staff only'; end if;
  select * into m from meetings where id = p_meeting;
  if not found then raise exception 'No such meeting'; end if;
  if m.series_id is not null then
    select id into prev from meetings
     where series_id = m.series_id and starts_at < m.starts_at and status in ('done', 'live')
     order by starts_at desc limit 1;
  end if;

  with s as (
    -- 1 · not reached last time
    select 1 ord, 'carryover' grp, 'carry:' || a.id source_key, a.kind, a.title, a.pid, a.task_id, a.detail
      from meeting_agenda_items a where a.meeting_id = prev and a.status in ('carried', 'pending')
    union all
    -- 2 · blocked tasks
    select 2, 'blockers', 'task:' || t.id, 'blocker', 'Blocked: ' || t.title, t.pid, t.id,
           concat_ws(' · ', pulse_short_name(t.assigned_to) || ' has it', t.blocked_reason)
      from team_tasks t where t.status = 'blocked'
    union all
    -- 3 · overdue tasks
    select 3, 'overdue', 'task:' || t.id, 'task', 'Overdue: ' || t.title, t.pid, t.id,
           concat_ws(' · ', pulse_short_name(t.assigned_to) || ' has it', 'was due ' || pulse_when(t.due_at))
      from team_tasks t where t.status in ('open', 'in_progress') and t.due_at < now()
    union all
    -- 4 · still open from the last meeting of this series
    select 4, 'followups', 'task:' || t.id, 'task', t.title, t.pid, t.id,
           concat_ws(' · ', pulse_short_name(t.assigned_to) || ' has it', t.status, 'due ' || pulse_when(t.due_at))
      from team_tasks t where t.meeting_id = prev and t.status in ('open', 'in_progress')
       and (t.due_at is null or t.due_at >= now())
    union all
    -- 5 · properties going wrong (the alert window, whole team)
    select 5, 'attention', 'alert:' || w.pid || ':' || w.category, 'property', w.headline, w.pid, null::uuid,
           concat_ws(' · ', w.property_name, w.detail, case when w.overdue_by > 0 then 'over by ' || w.overdue_by || 'd' end)
      from (select * from alert_window('all') order by case severity when 'red' then 0 when 'high' then 0 else 1 end, overdue_by desc nulls last limit 20) w
    union all
    -- 6 · setups in the next 7 days
    select 6, 'setups', 'setup:' || p.pid || ':' || p.setup_date, 'property',
           'Setup ' || to_char(p.setup_date, 'Dy DD Mon') || ' · ' || p.pid, p.pid, null::uuid,
           concat_ws(' · ', nullif(p.name, p.pid), 'owner ' || pulse_short_name(p.owner_email))
      from properties p
     where p.deleted_at is null and p.archived_at is null and p.closed_at is null and p.setup_closed_at is null
       and p.setup_date between (now() at time zone 'Asia/Kolkata')::date and (now() at time zone 'Asia/Kolkata')::date + 7
    union all
    -- 7 · new in Pulse in the last 7 days
    select 7, 'new', 'new:' || p.pid, 'property', 'New property · ' || p.pid, p.pid, null::uuid,
           concat_ws(' · ', nullif(p.name, p.pid), 'owner ' || pulse_short_name(p.owner_email),
                            case when p.no_inspection_reason is not null then 'no inspection yet' end)
      from properties p
     where p.deleted_at is null and p.archived_at is null and p.created_at > now() - interval '7 days'
  ), d as (
    -- one row per key, the earliest group wins; nothing already on the agenda
    select distinct on (source_key) * from s
     where not exists (select 1 from meeting_agenda_items a where a.meeting_id = p_meeting
                          and (a.source_key = s.source_key or (s.task_id is not null and a.task_id = s.task_id)))
     order by source_key, ord
  )
  select coalesce(jsonb_agg(jsonb_build_object('group', grp, 'source_key', source_key, 'kind', kind, 'title', title,
                                               'pid', pid, 'task_id', task_id, 'detail', detail) order by ord, pid nulls last, title), '[]')
    into res from d;
  return res;
end $$;

-- ---------------------------------------------------------------------------
-- 8 · Property context — everything worth knowing while a PID is on the table
-- ---------------------------------------------------------------------------
create or replace function public.meeting_property_context(p_pid text)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  p properties; j record; res jsonb;
begin
  if not (pulse_is_staff() or pulse_is_viewer()) then raise exception 'Staff only'; end if;
  select * into p from properties where pid = p_pid and deleted_at is null;
  if not found then
    return jsonb_build_object('pid', p_pid, 'found', false,
      'sheet', (select to_jsonb(s) from (select property_name, landlord_name from sheet_properties where pid = p_pid) s));
  end if;
  select stage_label, blocked_on, age_days, next_action_label, urgency, waiting_on, days_to_setup
    into j from property_journey_state('all') where pid = p_pid limit 1;

  res := jsonb_build_object(
    'found', true, 'pid', p.pid, 'name', nullif(p.name, p.pid), 'type', p.type, 'landlord', coalesce(nullif(p.landlord_name, ''), nullif(p.landlord, '')),
    'owner', p.owner_email, 'owner_name', pulse_short_name(p.owner_email),
    'assignee', p.assigned_to, 'assignee_name', case when p.assigned_to is not null then pulse_short_name(p.assigned_to) end,
    'created_at', p.created_at, 'age_days', (now()::date - p.created_at::date),
    'setup_date', p.setup_date, 'handover_date', p.handover_date, 'closed_at', p.closed_at,
    'paused', p.journey_paused_at is not null, 'no_inspection_reason', p.no_inspection_reason,
    'stage', j.stage_label, 'blocked_on', j.blocked_on, 'stage_age_days', j.age_days, 'next_action', j.next_action_label,
    'urgency', j.urgency, 'waiting_on', j.waiting_on, 'days_to_setup', j.days_to_setup,
    'milestones', jsonb_build_object('estimate_final', p.estimate_final_at, 'wo_shared', p.wo_shared_at, 'setup_closed', p.setup_closed_at,
                                     'qc_done', p.qc_done_at, 'handover_done', p.handover_done_at, 'payments_logged', p.payments_logged_at),
    'estimate', (select jsonb_build_object('id', e.id, 'status', e.status, 'total', e.total, 'sent_total', e.sent_total, 'sent_at', e.sent_at, 'approved_at', e.approved_at)
                   from estimates e where e.pid = p.pid order by e.created_at desc limit 1),
    'spend', (select jsonb_build_object('total', coalesce(sum(amount), 0), 'count', count(*), 'last_on', max(paid_on),
                       'by_kind', coalesce((select jsonb_object_agg(k, v) from (select coalesce(kind, 'other') k, sum(amount) v from property_payments where pid = p.pid group by 1) x), '{}'))
                from property_payments where pid = p.pid),
    'work_orders', (select jsonb_build_object('total', count(*),
                       'open', count(*) filter (where verified_at is null and status not in ('cancelled')),
                       'vendor_done', count(*) filter (where vendor_completed_at is not null and verified_at is null),
                       'next_start', min(scheduled_start) filter (where scheduled_start >= current_date and vendor_completed_at is null),
                       'trades', coalesce(jsonb_agg(distinct trade) filter (where verified_at is null), '[]'))
                      from work_orders where pid = p.pid),
    'utilities', (select count(*) from property_utilities where pid = p.pid),
    'tasks', coalesce((select jsonb_agg(jsonb_build_object('id', t.id, 'ref', t.ref, 'title', t.title, 'status', t.status, 'assigned_to', t.assigned_to,
                                 'assignee_name', pulse_short_name(t.assigned_to), 'due_at', t.due_at, 'priority', t.priority, 'blocked_reason', t.blocked_reason)
                                 order by (t.status = 'blocked') desc, t.due_at nulls last)
                         from team_tasks t where t.pid = p.pid and t.status not in ('done', 'cancelled')), '[]'),
    'decisions', coalesce((select jsonb_agg(x order by x.created_at desc) from (
                     select d.body, d.created_at, m.title meeting, m.id meeting_id from meeting_decisions d join meetings m on m.id = d.meeting_id
                      where d.pid = p.pid order by d.created_at desc limit 6) x), '[]'),
    'recent', coalesce((select jsonb_agg(x order by x.changed_at desc) from (
                     select journey_stage_label(stage) label, changed_at, pulse_short_name(changed_by) by_name
                       from property_journey where pid = p.pid order by changed_at desc limit 5) x), '[]'));
  return res;
end $$;

-- ---------------------------------------------------------------------------
-- 9 · Team — who is carrying what, and how they are closing
-- ---------------------------------------------------------------------------
create or replace function public.meeting_team_stats()
returns jsonb language sql stable security definer set search_path = public as $$
  select case when not (pulse_is_staff() or pulse_is_viewer()) then '[]'::jsonb else
    coalesce(jsonb_agg(jsonb_build_object(
      'email', lower(pr.email), 'name', coalesce(nullif(pr.full_name, ''), split_part(pr.email, '@', 1)), 'job', pr.job,
      'open',        (select count(*) from team_tasks t where t.assigned_to = lower(pr.email) and t.status in ('open', 'in_progress')),
      'blocked',     (select count(*) from team_tasks t where t.assigned_to = lower(pr.email) and t.status = 'blocked'),
      'overdue',     (select count(*) from team_tasks t where t.assigned_to = lower(pr.email) and t.status in ('open', 'in_progress', 'blocked') and t.due_at < now()),
      'waiting_on_others', (select count(*) from team_tasks t where t.requested_by = lower(pr.email) and t.assigned_to <> lower(pr.email) and t.status in ('open', 'in_progress', 'blocked')),
      'done_30d',    (select count(*) from team_tasks t where t.assigned_to = lower(pr.email) and t.status = 'done' and t.done_at > now() - interval '30 days'),
      'on_time_30d', (select count(*) from team_tasks t where t.assigned_to = lower(pr.email) and t.status = 'done' and t.done_at > now() - interval '30 days' and (t.due_at is null or t.done_at <= t.due_at)),
      'avg_close_hours', (select round(avg(extract(epoch from t.done_at - t.created_at) / 3600)::numeric, 1) from team_tasks t where t.assigned_to = lower(pr.email) and t.status = 'done' and t.done_at > now() - interval '30 days'),
      'properties',  (select count(*) from properties p where p.deleted_at is null and p.archived_at is null and p.closed_at is null and lower(p.owner_email) = lower(pr.email)),
      'setups_7d',   (select count(*) from properties p where p.deleted_at is null and p.closed_at is null and lower(p.owner_email) = lower(pr.email)
                         and p.setup_date between current_date and current_date + 7)
    ) order by lower(coalesce(nullif(pr.full_name, ''), pr.email))), '[]') end
    from profiles pr
   where pr.status = 'approved' and pr.left_at is null and coalesce(pr.role, 'staff') <> 'viewer' and pr.email is not null
$$;

-- ---------------------------------------------------------------------------
-- 10 · Grants
-- ---------------------------------------------------------------------------
revoke all on function public.meetings_generate()                 from public, anon, authenticated;
revoke all on function public.meetings_tick()                     from public, anon, authenticated;
revoke all on function public.meeting_agenda_suggestions(uuid)    from public, anon;
revoke all on function public.meeting_property_context(text)      from public, anon;
revoke all on function public.meeting_team_stats()                from public, anon;
grant execute on function public.meeting_agenda_suggestions(uuid) to authenticated;
grant execute on function public.meeting_property_context(text)   to authenticated;
grant execute on function public.meeting_team_stats()             to authenticated;

-- live updates in the meeting room
do $$
declare t text;
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime' and not puballtables) then
    foreach t in array array['meetings', 'meeting_agenda_items', 'meeting_decisions', 'team_tasks'] loop
      if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t) then
        execute format('alter publication supabase_realtime add table public.%I', t);
      end if;
    end loop;
  end if;
end $$;

commit;

select cron.schedule('meetings-tick', '*/5 * * * *', 'select public.meetings_tick()');
