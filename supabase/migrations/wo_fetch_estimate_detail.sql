-- Work order page: show the vendor everything the estimate line says, except money.
--
-- work_order_items is a snapshot that kept only the issue text, so a line read
-- "Needs replacement" with no hint of what (the estimate said "Cabinet Hinge").
-- Read the rest straight from the estimate line it came from, so existing work
-- orders get it too. Tasks/briefs have no estimate line and are unchanged.
create or replace function public.wo_fetch(p_token text)
 returns jsonb
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare v_wo public.work_orders; v_items jsonb;
begin
  select * into v_wo from public.work_orders where token = p_token;
  if not found then
    raise exception 'Work order not found';
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
           'id', i.id, 'area', i.area, 'description', i.description,
           'fix_type', i.fix_type,
           'material', coalesce(nullif(trim(i.material), ''), nullif(trim(l.material_description), '')),
           'quantity', i.quantity,
           'photo_path', i.photo_path, 'status', i.status,
           'vendor_note', i.vendor_note, 'dispute_reason', i.dispute_reason,
           -- from the estimate line (text only)
           'item_name', nullif(trim(l.item_name), ''),
           'section', nullif(trim(l.section_name), ''),
           'issue', nullif(trim(l.issue_description), ''),
           'action', nullif(trim(l.action), ''),
           'notes', nullif(trim(l.notes), '')
         ) order by i.sort_order, i.created_at), '[]'::jsonb)
    into v_items
    from public.work_order_items i
    left join public.inspection_line_items l on l.id = i.inspection_line_item_id
   where i.work_order_id = v_wo.id
     and i.included;                      -- unticked design scope is not theirs to see

  -- NOTE: this payload is what a public link exposes. No costs. Keep it that way.
  return jsonb_build_object(
    'pid', v_wo.pid, 'trade', v_wo.trade, 'vendor_name', v_wo.vendor_name,
    'status', v_wo.status, 'scheduled_start', v_wo.scheduled_start,
    'scheduled_end', v_wo.scheduled_end, 'notes', v_wo.notes, 'items', v_items);
end $function$;
