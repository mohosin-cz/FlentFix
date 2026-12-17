-- Photos and videos on estimate lines that were added on the workbench.
--
-- line_item_media hangs off the inspection finding (line_item_id). A line added
-- on the workbench after the inspection has no finding, so there was nowhere to
-- put its media: the workbench hid the "+ add" tile and the landlord page had
-- nothing to show. Such media now hangs off the estimate line itself.

alter table public.line_item_media
  add column if not exists estimate_item_id uuid references public.estimate_items(id) on delete cascade;

create index if not exists line_item_media_estimate_item_idx
  on public.line_item_media (estimate_item_id) where estimate_item_id is not null;

CREATE OR REPLACE FUNCTION public.estimate_view(p_token text, p_session uuid DEFAULT NULL::uuid, p_preview boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  a     record;
  est   estimates%rowtype;
  ver   estimate_versions%rowtype;
  items jsonb;
begin
  select * into a from estimate_actor(p_token, p_session);
  select * into est from estimates where id = a.estimate_id;

  select * into ver from estimate_versions v where v.estimate_id = est.id and v.kind = 'sent' order by v.version_number desc limit 1;

  select coalesce(jsonb_agg(to_jsonb(ei) || jsonb_build_object(
           'inspection_line_items', jsonb_build_object(
             'section_name', li.section_name, 'item_score', li.item_score, 'notes', li.notes, 'availability_status', li.availability_status),
           -- what this line cost in the version last sent; null for a line added since
           'was_total', (select (coalesce(vi.material_cost, 0) + coalesce(vi.labour_cost, 0)) * coalesce(vi.qty, 1)
                           from estimate_version_items vi
                          where vi.version_id = ver.id and vi.estimate_item_id = ei.id
                          limit 1))
         order by ei.sort_order), '[]'::jsonb)
    into items
    from estimate_items ei left join inspection_line_items li on li.id = ei.line_item_id
   where ei.estimate_id = est.id;

  -- a landlord opening it counts as a view (staff and previews do not)
  if a.actor = 'landlord' and not coalesce(p_preview, false) then
    if est.first_viewed_at is null then
      update estimates set first_viewed_at = now(), status = case when status in ('sent', 'draft') then 'viewed' else status end where id = est.id;
    end if;
    insert into estimate_events (estimate_id, event_type, actor, meta) values (est.id, 'viewed', 'landlord', jsonb_build_object('email', a.email));
  end if;

  return jsonb_build_object(
    'actor', a.actor, 'email', a.email,
    'estimate', to_jsonb(est) - 'access_code_hash',
    -- the page totals the live lines (estimates.total); no snapshot total any more
    'snapshot_total', null,
    'version_snapshot_missing', false,
    'items', items,
    'disputes', coalesce((select jsonb_agg(to_jsonb(d) order by d.created_at) from estimate_disputes d where d.estimate_id = est.id), '[]'::jsonb),
    'inspection', (select jsonb_build_object('id', i.id, 'pid', i.pid, 'house_type', i.house_type, 'inspection_date', i.inspection_date,
                                             'config', i.config, 'owner_email', i.owner_email)
                     from inspections i where i.id = est.inspection_id),
    -- keyed by the inspection finding for lines that came from the inspection,
    -- and by the estimate line's own id for lines added on the workbench
    'media', coalesce((select jsonb_object_agg(m.k, m.urls) from (
                select coalesce(lm.line_item_id, lm.estimate_item_id) k, jsonb_agg(lm.url order by lm.id) urls
                  from line_item_media lm
                 where lm.line_item_id in (select (x->>'line_item_id')::uuid from jsonb_array_elements(items) x where x->>'line_item_id' is not null)
                    or lm.estimate_item_id in (select (x->>'id')::uuid from jsonb_array_elements(items) x where x->>'line_item_id' is null)
                 group by 1) m), '{}'::jsonb));
end
$function$;
