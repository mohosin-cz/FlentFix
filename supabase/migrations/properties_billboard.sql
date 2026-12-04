-- The billboard on /properties: one read that gives, for every property on
-- the journey, what the billboard and the list's live states need.
--
-- Read-only, security invoker: it sees exactly what the caller's RLS lets
-- them see, viewers included. Nothing here is stored.
--
-- approved      = sum of APPROVED estimate lines on the latest estimate.
--                 estimates.total is not this: it still counts pending lines.
-- offered       = estimates.sent_total (the live offer), else estimates.total.
-- onsite        = vendors whose latest punch today (IST) is an IN at this PID.
-- wo_*          = work orders with no vendor / no closure date.
-- items/closed  = work-order items (included ones) and how many the vendor closed.

create or replace function public.properties_billboard()
returns jsonb
language sql
stable
security invoker
set search_path to 'public'
as $$
with js as (
  select * from public.property_journey_state('all')
),
est as (
  select distinct on (e.pid) e.id, e.pid, e.total, e.sent_total
    from public.estimates e
   order by e.pid, e.created_at desc
),
appr as (
  select est.pid,
         sum(((coalesce(i.material_cost, 0) + coalesce(i.labour_cost, 0)) * coalesce(i.qty, 1)))
           filter (where i.status = 'approved') as approved,
         count(*) filter (where i.status = 'approved') as n_ok,
         count(i.id) filter (where i.status not in ('removed', 'excluded')) as n_items
    from est left join public.estimate_items i on i.estimate_id = est.id
   group by est.pid
),
pay as (
  select pid, sum(amount) as spent from public.property_payments group by pid
),
wo as (
  select w.pid,
         count(distinct w.id) as wos,
         count(distinct w.id) filter (where w.vendor_id is null and nullif(btrim(w.vendor_name), '') is null) as wo_novendor,
         count(distinct w.id) filter (where w.scheduled_end is null) as wo_nodate,
         count(i.id) filter (where coalesce(i.included, true)) as items,
         count(i.id) filter (where coalesce(i.included, true) and i.vendor_closed_at is not null) as closed,
         count(i.id) filter (where coalesce(i.included, true) and i.status = 'disputed') as disputed
    from public.work_orders w
    left join public.work_order_items i on i.work_order_id = w.id
   group by w.pid
),
last_punch as (
  select distinct on (a.vendor_id) a.vendor_id, a.pid, a.punch_type
    from public.vendor_attendance a
   where (a.punched_at at time zone 'Asia/Kolkata')::date = (now() at time zone 'Asia/Kolkata')::date
   order by a.vendor_id, a.punched_at desc
),
onsite as (
  select pid::text as pid, count(*) as n from last_punch where punch_type = 'in' and pid is not null group by pid
)
select coalesce(jsonb_agg(jsonb_build_object(
  'pid',        js.pid,
  'name',       js.property_name,
  'stage',      js.stage_label,
  'code',       js.stage_code,
  'urg',        js.urgency,
  'no',         (js.open_threads -> 0 ->> 'stage_no')::int,
  'over',       (js.open_threads -> 0 ->> 'overdue_by')::int,
  'wait',       js.waiting_on,
  'age',        js.age_days,
  'setup',      p.setup_date,
  'handover',   p.handover_date,
  'handed',     p.handover_done_at is not null,
  'owner',      split_part(coalesce(p.owner_email, js.owner_email, ''), '@', 1),
  'final',      p.estimate_final_at is not null,
  'wifi',       p.wifi_requested_at is not null,
  'ro',         p.ro_requested_at is not null,
  'pest',       p.pest_requested_at is not null,
  'approved',   appr.approved,
  'n_ok',       coalesce(appr.n_ok, 0),
  'n_items',    coalesce(appr.n_items, 0),
  'offered',    coalesce(est.sent_total, est.total),
  'spent',      coalesce(pay.spent, 0),
  'wos',        coalesce(wo.wos, 0),
  'wo_novendor',coalesce(wo.wo_novendor, 0),
  'wo_nodate',  coalesce(wo.wo_nodate, 0),
  'items',      coalesce(wo.items, 0),
  'closed',     coalesce(wo.closed, 0),
  'disputed',   coalesce(wo.disputed, 0),
  'onsite',     coalesce(onsite.n, 0)
) order by js.pid), '[]'::jsonb)
from js
left join public.properties p on p.pid = js.pid
left join est   on est.pid   = js.pid
left join appr  on appr.pid  = js.pid
left join pay   on pay.pid   = js.pid
left join wo    on wo.pid    = js.pid
left join onsite on onsite.pid = js.pid
where js.stage_code is distinct from 'archived';
$$;

revoke all on function public.properties_billboard() from public, anon;
grant execute on function public.properties_billboard() to authenticated;
