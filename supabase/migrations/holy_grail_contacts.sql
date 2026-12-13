-- Holy Grail PoC contacts for the New properties card (2026-12-13).
--
-- Clicking a property on Home's New properties card shows its map link, flat
-- and the landlord's point of contact. The sync now also carries the sheet's
-- PoC Name / PoC Contact / PoC Email ID — still never PAN. Contacts live in
-- their own table, readable only by approved staff (pulse_is_staff(): not
-- viewers, not people who have left), not in sheet_properties, which every
-- signed-in user can read.

create table if not exists public.sheet_property_contacts (
  pid        text primary key references public.sheet_properties(pid) on delete cascade,
  poc_name   text,
  poc_phone  text,
  poc_email  text,
  synced_at  timestamptz not null default now()
);

alter table public.sheet_property_contacts enable row level security;
revoke all on public.sheet_property_contacts from public, anon, authenticated;
grant select on public.sheet_property_contacts to authenticated;
drop policy if exists "staff read sheet contacts" on public.sheet_property_contacts;
create policy "staff read sheet contacts" on public.sheet_property_contacts
  for select to authenticated using (public.pulse_is_staff());

drop trigger if exists trg_viewer_read_only on public.sheet_property_contacts;
create trigger trg_viewer_read_only before insert or update or delete on public.sheet_property_contacts
  for each statement execute function public.pulse_block_viewer();

create or replace function public.holy_grail_ingest(p_rows jsonb, p_source text default 'csv')
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  r        jsonb;
  v_pid    text;
  n_in     int := 0;
  n_new    int := 0;
  n_props  int := 0;
  v_skip   jsonb := '[]'::jsonb;
  v_ins    boolean;
  v_new    jsonb := '[]'::jsonb;
  clean    constant text := '^\s*(|-|na|n/a|nil|none|tbd)\s*$';
begin
  if jsonb_typeof(p_rows) <> 'array' then raise exception 'p_rows must be a JSON array'; end if;

  for r in select * from jsonb_array_elements(p_rows) loop
    n_in := n_in + 1;
    v_pid := btrim(r ->> 'pid');
    if v_pid is null or v_pid ~* clean then
      v_skip := v_skip || jsonb_build_object('row', n_in, 'reason', 'no PID');
      continue;
    end if;
    -- the tab's summary rows (Overall, FF, UF, F4B) are not properties
    if v_pid !~ '^\d+$' then
      v_skip := v_skip || jsonb_build_object('row', n_in, 'pid', v_pid, 'reason', 'not a PID');
      continue;
    end if;
    insert into sheet_properties as s (pid, property_name, units, maps_url, landlord_name, flat_no, floor,
                                       address_text, lat, lng, address_source,
                                       key_handover_date, rent_start_date, synced_at)
    values (v_pid,
            case when r->>'property_name' ~* clean then null else btrim(r->>'property_name') end,
            case when r->>'units'         ~* clean then null else btrim(r->>'units') end,
            case when r->>'maps_url'      ~* clean then null else btrim(r->>'maps_url') end,
            case when r->>'landlord_name' ~* clean then null else btrim(r->>'landlord_name') end,
            case when r->>'flat_no'       ~* clean then null else btrim(r->>'flat_no') end,
            case when r->>'floor'         ~* clean then null else btrim(r->>'floor') end,
            nullif(btrim(r->>'address_text'), ''),
            nullif(r->>'lat', '')::numeric, nullif(r->>'lng', '')::numeric,
            nullif(r->>'address_source', ''),
            hg_date(r->>'key_handover_date'), hg_date(r->>'rent_start_date'),
            now())
    on conflict (pid) do update set
      property_name = excluded.property_name, units = excluded.units, maps_url = excluded.maps_url,
      landlord_name = excluded.landlord_name, flat_no = excluded.flat_no, floor = excluded.floor,
      -- a run without address lookup (--no-geo, or the live sync) never wipes a resolved address
      address_text  = coalesce(excluded.address_text, s.address_text),
      lat           = coalesce(excluded.lat, s.lat),
      lng           = coalesce(excluded.lng, s.lng),
      address_source= coalesce(excluded.address_source, s.address_source),
      -- the sheet is the truth for the dates, but an export without the column keeps them
      key_handover_date = case when r ? 'key_handover_date' then excluded.key_handover_date else s.key_handover_date end,
      rent_start_date   = case when r ? 'rent_start_date'   then excluded.rent_start_date   else s.rent_start_date   end,
      synced_at     = now()
    returning (xmax = 0) into v_ins;
    if v_ins then
      n_new := n_new + 1;
      v_new := v_new || to_jsonb(v_pid);
    end if;
    -- the landlord's PoC, kept apart from the sheet copy so only staff can read it
    if r ? 'poc_name' or r ? 'poc_phone' or r ? 'poc_email' then
      insert into sheet_property_contacts as c (pid, poc_name, poc_phone, poc_email, synced_at)
      values (v_pid,
              case when r->>'poc_name'  ~* clean then null else btrim(r->>'poc_name') end,
              case when r->>'poc_phone' ~* clean then null else btrim(r->>'poc_phone') end,
              case when r->>'poc_email' ~* clean then null else lower(btrim(r->>'poc_email')) end,
              now())
      on conflict (pid) do update set
        poc_name = excluded.poc_name, poc_phone = excluded.poc_phone, poc_email = excluded.poc_email, synced_at = now();
    end if;
  end loop;

  with upd as (
    update properties p
       set name            = coalesce(s.property_name, p.name),
           units           = coalesce(s.units, p.units),
           maps_url        = coalesce(s.maps_url, p.maps_url),
           landlord_name   = coalesce(s.landlord_name, p.landlord_name),
           flat_no         = coalesce(s.flat_no, p.flat_no),
           floor           = coalesce(s.floor, p.floor),
           lat             = coalesce(s.lat, p.lat),
           lng             = coalesce(s.lng, p.lng),
           address         = case when nullif(btrim(p.address), '') is null then coalesce(s.address_text, p.address) else p.address end,
           sheet_synced_at = now()
      from sheet_properties s
     where s.pid = p.pid
       and p.deleted_at is null
       and (p.name          is distinct from coalesce(s.property_name, p.name)
         or p.units         is distinct from coalesce(s.units, p.units)
         or p.maps_url      is distinct from coalesce(s.maps_url, p.maps_url)
         or p.landlord_name is distinct from coalesce(s.landlord_name, p.landlord_name)
         or p.flat_no       is distinct from coalesce(s.flat_no, p.flat_no)
         or p.floor         is distinct from coalesce(s.floor, p.floor)
         or p.lat           is distinct from coalesce(s.lat, p.lat)
         or (nullif(btrim(p.address), '') is null and s.address_text is not null))
    returning 1)
  select count(*) into n_props from upd;

  insert into sheet_sync_runs (rows_received, rows_new, properties_updated, skipped, source)
  values (n_in, n_new, n_props, v_skip, coalesce(p_source, 'csv'));

  -- 288 live runs a day: keep the ones that changed something, and two weeks of the rest
  delete from sheet_sync_runs
   where source = 'live' and rows_new = 0 and properties_updated = 0
     and ran_at < now() - interval '14 days';

  return jsonb_build_object('received', n_in, 'new', n_new, 'new_pids', v_new,
                            'properties_updated', n_props, 'skipped', jsonb_array_length(v_skip));
end
$function$;

revoke all on function public.holy_grail_ingest(jsonb, text) from public, anon, authenticated;
grant execute on function public.holy_grail_ingest(jsonb, text) to service_role;
