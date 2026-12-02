-- Bulk decisions on the workbench: approve, reject or undo several lines at
-- once.
--
-- It calls estimate_staff_decide for each line, so a bulk decision gets the
-- same checks (Flent staff, estimate not final, line still on the estimate),
-- the same item_<decision> event per line and the same status refresh as
-- deciding the lines one by one. It all runs in one transaction: if any line
-- fails, none of them change.

begin;

create or replace function public.estimate_staff_decide_many(p_item_ids uuid[], p_decision text, p_note text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_ids uuid[];
  v_id  uuid;
  v_est uuid;
begin
  -- distinct and sorted, so two overlapping bulk runs lock rows in the same order
  select array_agg(distinct x order by x) into v_ids from unnest(p_item_ids) x where x is not null;
  if v_ids is null then raise exception 'Select at least one line'; end if;
  if (select count(*) from estimate_items where id = any(v_ids)) <> array_length(v_ids, 1) then
    raise exception 'Some of these lines no longer exist. Reload the estimate and try again.';
  end if;
  if (select count(distinct estimate_id) from estimate_items where id = any(v_ids)) > 1 then
    raise exception 'The selected lines must all be on the same estimate';
  end if;

  foreach v_id in array v_ids loop
    perform estimate_staff_decide(v_id, p_decision, p_note);
  end loop;

  select estimate_id into v_est from estimate_items where id = v_ids[1];
  return jsonb_build_object('decided', array_length(v_ids, 1), 'status', p_decision, 'undecided', estimate_undecided(v_est));
end $$;

revoke all on function public.estimate_staff_decide_many(uuid[], text, text) from public, anon;
grant execute on function public.estimate_staff_decide_many(uuid[], text, text) to authenticated;

commit;
