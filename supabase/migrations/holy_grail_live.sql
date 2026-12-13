-- Holy Grail → Pulse, live (2026-12-13).
--
-- An Apps Script under a staff Google account reads the sheet's Properties tab
-- every 5 minutes and posts the whole tab (only the columns below — never PAN,
-- PoC phone or e-mail) to the holy-grail-sync edge function, which calls
-- holy_grail_ingest(rows, 'live'). Sending the whole tab every time is what
-- makes "never miss an addition" true: a PID added while a run failed, pasted
-- in bulk, or typed in by a script is simply new on the next run. A PID is
-- "new" the first time sheet_properties sees it (first_seen_at).
--
-- Home's Team view shows the latest additions with their key handover and rent
-- start dates, and warns when the last live run is stale.

alter table public.sheet_properties
  add column if not exists key_handover_date date,
  add column if not exists rent_start_date   date;

alter table public.sheet_sync_runs
  add column if not exists source text not null default 'csv';   -- 'csv' (hand export) | 'live' (Apps Script)

create index if not exists sheet_properties_first_seen_idx on public.sheet_properties (first_seen_at desc);
create index if not exists sheet_sync_runs_source_idx      on public.sheet_sync_runs (source, ran_at desc);

-- Sheet dates arrive as yyyy-mm-dd when the cell is a real date. Typed cells
-- come through as text, and the Holy Grail has every flavour: 22-Oct-23,
-- 01-Sept-26, 06-June-26, 01-July-26, dd/mm/yyyy. Anything else is no date,
-- never an error.
create or replace function public.hg_date(t text)
returns date language plpgsql stable as $$
declare
  m text[];
  y text;
begin
  t := btrim(t);
  if t is null or t = '' then return null; end if;
  if t ~ '^\d{4}-\d{2}-\d{2}' then return left(t, 10)::date; end if;
  if t ~ '^\d{1,2}/\d{1,2}/\d{4}$' then return to_date(t, 'DD/MM/YYYY'); end if;
  m := regexp_match(t, '^(\d{1,2})[- ]([A-Za-z]{3,9})\.?[- ](\d{2}|\d{4})$');
  if m is not null then
    y := case when length(m[3]) = 2 then '20' || m[3] else m[3] end;
    return to_date(m[1] || '-' || left(m[2], 3) || '-' || y, 'DD-Mon-YYYY');
  end if;
  return null;
exception when others then
  return null;
end $$;

drop function if exists public.holy_grail_ingest(jsonb);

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
