-- New properties card: the Stage setup date of each PID (2026-12-13).
--
-- stage_dates is closed to the app (setup_calendar.sql), so the card asks this
-- instead. Stage's "setup" stage of the setup run: state 'actual' = setup done
-- on that date, 'planned' = scheduled for that date. A PID with more than one
-- setup run reports the latest one. Revamps are a different kind and don't count.

create or replace function public.new_property_setups(p_pids text[])
returns table (pid text, setup_date date, setup_state text)
language sql
stable
security definer
set search_path = public
as $$
  select distinct on (s.pid) s.pid, s.date, s.state
    from stage_dates s
   where auth.uid() is not null
     and s.kind = 'setup'
     and s.pid = any (p_pids[1:2000])
   order by s.pid, s.date desc, (s.state = 'actual') desc
$$;

revoke all on function public.new_property_setups(text[]) from public, anon;
grant execute on function public.new_property_setups(text[]) to authenticated;
