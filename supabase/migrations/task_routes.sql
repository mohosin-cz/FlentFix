-- Task notifications open the Tasks page.
--
-- Tasks have their own page now (/tasks); they used to live only in a tab of
-- Meetings, and every task notification pointed there. Same functions as
-- before with the link changed — nothing else. Old notifications keep working:
-- /meetings?tab=tasks&task=… still opens the task.

CREATE OR REPLACE FUNCTION public.team_tasks_after()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_me    text := pulse_me();
  v_by    text := coalesce(pulse_short_name(v_me), 'Pulse');
  v_route text := '/tasks?task=' || new.id;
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
end $function$;

CREATE OR REPLACE FUNCTION public.team_task_comment_notify()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare t team_tasks;
begin
  if new.kind <> 'comment' then return new; end if;
  select * into t from team_tasks where id = new.task_id;
  perform notify_people(array[t.assigned_to, t.requested_by], 'task_comment', t.pid,
    pulse_short_name(new.by) || ' on "' || left(t.title, 80) || '"', left(new.note, 200),
    '/tasks?task=' || t.id, 'task_comment:' || new.id);
  update team_tasks set updated_at = now() where id = t.id;
  return new;
exception when others then
  return new;
end $function$;

CREATE OR REPLACE FUNCTION public.meetings_tick()
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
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
      '/tasks?task=' || t.id, 'task_due_soon:' || t.id || ':' || extract(epoch from t.due_at)::bigint);
  end loop;

  -- overdue: when it tips over, then once a day (after 9:30) — assignee and requester
  for t in select * from team_tasks
            where status in ('open', 'in_progress', 'blocked') and due_at < now() and due_at > now() - interval '30 days' loop
    if (t.due_at at time zone 'Asia/Kolkata')::date = v_local::date or v_local::time >= time '09:30' then
      perform notify_people(array[t.assigned_to, t.requested_by], 'task_overdue', t.pid,
        'Overdue: ' || t.title,
        concat_ws(' · ', 'was due ' || pulse_when(t.due_at), pulse_short_name(t.assigned_to) || ' has it',
                         case when t.status = 'blocked' then 'blocked: ' || t.blocked_reason end),
        '/tasks?task=' || t.id,
        'task_overdue:' || t.id || ':' || extract(epoch from t.due_at)::bigint || ':' || v_local::date);
    end if;
  end loop;
end $function$;
