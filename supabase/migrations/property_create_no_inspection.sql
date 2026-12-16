-- Create a PID without an inspection (2026-12-16).
--
-- Normally a property comes into Pulse when someone starts its inspection. The
-- Properties page's + button lets staff create one first — a property whose
-- setup is booked before anyone has inspected it, a record needed for payments,
-- a revamp of a home already known — but only with a warning and a reason. The
-- reason stays on the property (properties.no_inspection_reason) and in its
-- journey log (stage 'created_without_inspection'), so nobody later wonders why
-- PID X has no inspection. The journey engine still shows "Property created,
-- no inspection" until one is done.

alter table public.properties
  add column if not exists no_inspection_reason text,
  add column if not exists no_inspection_by     text,
  add column if not exists no_inspection_at     timestamptz;

create or replace function public.property_create_without_inspection(
  p_pid text, p_name text, p_type text, p_reason text
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_pid    text := btrim(coalesce(p_pid, ''));
  v_name   text := nullif(btrim(coalesce(p_name, '')), '');
  v_type   text := coalesce(nullif(btrim(p_type), ''), 'apartment');
  v_reason text := btrim(coalesce(p_reason, ''));
  v_me     text := lower(coalesce(auth.jwt() ->> 'email', ''));
  v_row    properties%rowtype;
begin
  if auth.uid() is null then raise exception 'Sign in first'; end if;
  if not pulse_is_staff() then raise exception 'Only Flent staff can create a PID'; end if;
  if v_pid !~ '^[A-Za-z0-9][A-Za-z0-9-]{0,19}$' then
    raise exception 'A PID is letters, numbers or dashes (up to 20), like 302';
  end if;
  if v_type not in ('apartment', 'independent_home', 'enterprise') then raise exception 'Pick a property type'; end if;
  if length(v_reason) < 10 then raise exception 'Say why this PID is created without an inspection (at least 10 characters)'; end if;
  if length(v_reason) > 500 then raise exception 'Keep the reason under 500 characters'; end if;

  -- the same holders pidStatus() names on screen, in the same order
  if exists (select 1 from properties_bin where pid = v_pid) or exists (select 1 from properties where pid = v_pid and deleted_at is not null) then
    raise exception 'PID % is in the bin. Restore or permanently delete it there first.', v_pid;
  end if;
  if exists (select 1 from properties_archive where pid = v_pid) or exists (select 1 from properties where pid = v_pid and archived_at is not null) then
    raise exception 'PID % is archived. Restore it from the archive instead.', v_pid;
  end if;
  if exists (select 1 from properties where pid = v_pid) then raise exception 'PID % already exists.', v_pid; end if;
  if exists (select 1 from inspections where pid = v_pid) then raise exception 'An inspection already uses PID %.', v_pid; end if;

  -- name = the PID when none is given, so the Holy Grail fill (trg_properties_fill_from_sheet)
  -- replaces it with the sheet's name, landlord, flat, floor and map link
  insert into properties (pid, name, type, address, landlord, owner_email,
                          no_inspection_reason, no_inspection_by, no_inspection_at)
  values (v_pid, coalesce(v_name, v_pid), v_type, '', '', nullif(v_me, ''),
          v_reason, nullif(v_me, ''), now())
  returning * into v_row;

  insert into property_journey (pid, stage, changed_by, changed_at, notes)
  values (v_pid, 'created_without_inspection', nullif(v_me, ''), now(), v_reason);

  -- pick up any setup / Move-in Ready dates Stage already has for it; never fail the create over it
  begin
    perform property_dates_from_stage();
  exception when others then null;
  end;

  return jsonb_build_object('pid', v_row.pid, 'name', v_row.name, 'from_sheet', v_row.sheet_synced_at is not null
    or exists (select 1 from sheet_properties where pid = v_pid));
end
$$;

revoke all on function public.property_create_without_inspection(text, text, text, text) from public, anon;
grant execute on function public.property_create_without_inspection(text, text, text, text) to authenticated;
