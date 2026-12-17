-- Move a property's journey forward without an estimate (2026-12-17).
--
-- Every step after the estimate is locked until "estimate final" is marked,
-- and that needs an estimate the landlord has fully answered. Some properties
-- never get one — no repair work, the landlord does it, setup only — and sat
-- forever at "Property created, no inspection" (PID 295). Staff can now say so,
-- with a reason:
--
--   property_skip_estimate(pid, reason, note)
--     marks estimate final (which is what unlocks setup date, utilities, work
--     orders and the rest) and records why on the property
--     (no_estimate_reason / _note / _by / _at) and in its journey log
--     (stage 'estimate_skipped'). Only while no estimate has gone to the
--     landlord — one that has must be finished and marked final instead.
--   Undoing "estimate final" clears the reason again.
--
-- The journey engine treats such a property like any other past its estimate,
-- except that it stops asking for work orders once the setup day has passed
-- (there may be none to raise) and goes straight to payments, utilities and
-- closing the setup.

alter table public.properties
  add column if not exists no_estimate_reason text,
  add column if not exists no_estimate_note   text,
  add column if not exists no_estimate_by     text,
  add column if not exists no_estimate_at     timestamptz;

-- keep in step with NO_ESTIMATE_REASONS in src/components/property/MilestoneStrip.jsx
create or replace function public.no_estimate_label(p_reason text)
returns text language sql immutable as $$
  select case p_reason
    when 'no_repairs_needed'      then 'No repair work needed'
    when 'landlord_doing_repairs' then 'Landlord is doing the repairs'
    when 'setup_only'             then 'Setup only — furnishing and utilities'
    when 'estimated_outside_pulse' then 'Estimate done outside Pulse'
    when 'other'                  then 'Other'
    else p_reason
  end
$$;

create or replace function public.property_skip_estimate(p_pid text, p_reason text, p_note text default null)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  me     text := nullif(lower(coalesce(auth.jwt() ->> 'email', '')), '');
  p      properties%rowtype;
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
begin
  if me is null then raise exception 'Sign in first'; end if;
  if not pulse_is_staff() then raise exception 'Only Flent staff can do this'; end if;
  if p_reason is null or p_reason not in ('no_repairs_needed', 'landlord_doing_repairs', 'setup_only', 'estimated_outside_pulse', 'other') then
    raise exception 'Pick a reason';
  end if;
  if p_reason = 'other' and coalesce(length(v_note), 0) < 5 then raise exception 'Say why this property needs no estimate'; end if;
  if length(v_note) > 500 then raise exception 'Keep the note under 500 characters'; end if;

  select * into p from properties where pid = p_pid and deleted_at is null for update;
  if not found then raise exception 'No live property %', p_pid; end if;
  if p.estimate_final_at is not null then raise exception 'The estimate is already marked final'; end if;
  if exists (select 1 from estimates e where e.pid = p_pid and (e.status is distinct from 'draft' or e.sent_at is not null)) then
    raise exception 'An estimate has already gone to the landlord — finish it and mark it final instead';
  end if;

  update properties
     set estimate_final_at = now(), estimate_final_by = me,
         no_estimate_reason = p_reason, no_estimate_note = v_note, no_estimate_by = me, no_estimate_at = now()
   where pid = p_pid;

  insert into property_journey (pid, stage, changed_by, changed_at, notes)
  values (p_pid, 'estimate_skipped', me, now(), no_estimate_label(p_reason) || coalesce(' — ' || v_note, ''));

  return property_milestones(p_pid);
end
$$;

revoke all on function public.property_skip_estimate(text, text, text) from public, anon;
grant execute on function public.property_skip_estimate(text, text, text) to authenticated;

-- undoing "estimate final" takes the reason with it
create or replace function public.properties_clear_no_estimate()
returns trigger language plpgsql as $$
begin
  if new.estimate_final_at is null and old.estimate_final_at is not null then
    new.no_estimate_reason := null; new.no_estimate_note := null; new.no_estimate_by := null; new.no_estimate_at := null;
  end if;
  return new;
end $$;

drop trigger if exists trg_properties_clear_no_estimate on public.properties;
create trigger trg_properties_clear_no_estimate before update of estimate_final_at on public.properties
  for each row execute function public.properties_clear_no_estimate();

-- milestones: say when a property has no estimate, and whether it may skip one
CREATE OR REPLACE FUNCTION public.property_milestones(p_pid text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  p    properties%rowtype;
  keys text[] := journey_milestone_keys();
  out  jsonb := '[]'::jsonb;
  due  text;
  last text;
  k    text;
  at   timestamptz;
begin
  select * into p from properties where pid = p_pid and deleted_at is null;
  if not found then return null; end if;
  foreach k in array keys loop
    at := journey_milestone_at(p, k);
    if at is null and due is null then due := k; end if;
    if at is not null then last := k; end if;
    out := out || jsonb_build_object(
      'key', k, 'done', at is not null, 'at', at,
      'by', case k
              when 'estimate_final' then p.estimate_final_by when 'setup_date' then p.setup_date_by
              when 'setup_closed' then p.setup_closed_by     when 'qc_done' then p.qc_done_by
              when 'handover_done' then p.handover_done_by   when 'wo_shared' then p.wo_shared_by
              when 'closed' then p.closed_by end,
      'date', case k when 'setup_date' then p.setup_date when 'handover_done' then p.handover_date end,
      'date_by', case k when 'handover_done' then p.handover_date_by end,
      'note', case when k = 'closed' then p.closure_note end);
  end loop;
  return jsonb_build_object('pid', p_pid, 'milestones', out, 'due', due, 'undoable', last,
    'checks', property_setup_checks(p),
    'invoice', property_invoice_state(p_pid),
    'no_invoice', case when p.no_invoice_reason is not null then jsonb_build_object(
      'reason', p.no_invoice_reason, 'note', p.no_invoice_note, 'by', p.no_invoice_by, 'at', p.no_invoice_at) end,
    'no_estimate', case when p.no_estimate_reason is not null then jsonb_build_object(
      'reason', p.no_estimate_reason, 'label', no_estimate_label(p.no_estimate_reason), 'note', p.no_estimate_note,
      'by', p.no_estimate_by, 'at', p.no_estimate_at) end,
    -- can this property skip the estimate? only while none has gone to the landlord
    'can_skip_estimate', p.estimate_final_at is null and not exists (
      select 1 from estimates e where e.pid = p_pid and (e.status is distinct from 'draft' or e.sent_at is not null)));
end
$function$;

-- one notification, not two
CREATE OR REPLACE FUNCTION public.trg_notify_property_journey()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_setup boolean := new.stage in ('setup_date', 'handover_date', 'setup_closed', 'qc_done', 'handover_done',
                                   'wifi_requested', 'ro_requested', 'pest_booked', 'utility_planned', 'created_without_inspection');
  v_kind  text := case when new.stage = 'created_without_inspection' then 'pid_no_inspection'
                       when v_setup then 'setup_update' else 'property_update' end;
  v_by    text := lower(coalesce(new.changed_by, ''));
  v_who   text := case when v_by like '%@%' then 'by ' || split_part(v_by, '@', 1)
                       when v_by = 'stage' then 'from Stage' end;
  v_name  text;
  v_title text := journey_stage_label(new.stage);
  v_to    text[];
begin
  if new.stage = 'owner_changed' then return new; end if;
  -- moving ahead without an estimate logs its own row (estimate_skipped, with the reason)
  if new.stage = 'estimate_final' and exists (select 1 from properties where pid = new.pid and no_estimate_reason is not null) then return new; end if;   -- 7a says it better
  select nullif(name, pid) into v_name from properties where pid = new.pid and deleted_at is null;
  if not found then return new; end if;

  if new.stage in ('setup_date', 'handover_date') then
    v_title := case when new.notes like 'moved%' then v_title || ' moved'
                    when new.notes = 'undone' then v_title || ' removed'
                    else v_title || ' set' end;
  end if;

  v_to := property_people(new.pid);
  if v_setup then v_to := v_to || pulse_setup_ops(); end if;
  if new.stage = 'created_without_inspection' then v_to := v_to || pulse_admins(); end if;

  perform notify_people(v_to, v_kind, new.pid,
    v_title || ' · ' || new.pid,
    concat_ws(' · ', v_name,
              nullif(nullif(regexp_replace(coalesce(new.notes, ''), '^(marked|moved) · ', ''), 'marked'), 'undone'),
              v_who),
    '/properties/' || new.pid,
    'journey:' || new.id);
  return new;
exception when others then
  return new;   -- a notification must never be why a save fails
end $function$;

CREATE OR REPLACE FUNCTION public.journey_stage_label(p_stage text)
 RETURNS text
 LANGUAGE sql
 IMMUTABLE
AS $function$
  select case p_stage
    when 'setup_date'                 then 'Setup date'
    when 'handover_date'              then 'Handover date'
    when 'inspection_done'            then 'Inspection done'
    when 'estimate_created'           then 'Estimate created'
    when 'estimate_shared'            then 'Estimate shared'
    when 'estimate_approved'          then 'Estimate approved'
    when 'estimate_rejected'          then 'Estimate rejected'
    when 'estimate_final'             then 'Estimate made final'
    when 'wo_shared'                  then 'Work order shared'
    when 'qc_done'                    then 'QC done'
    when 'setup_closed'               then 'Setup closed'
    when 'handover_done'              then 'Handover done'
    when 'invoice_created'            then 'Invoice created'
    when 'payments_logged'            then 'Payments logged'
    when 'closed'                     then 'Property closed'
    when 'closed_without_invoice'     then 'Closed without an invoice'
    when 'wifi_requested'             then 'Wi-Fi requested'
    when 'ro_requested'               then 'RO requested'
    when 'pest_booked'                then 'Pest control booked'
    when 'utility_planned'            then 'Utilities planned'
    when 'exploratory_linked'         then 'Exploratory visit linked'
    when 'journey_paused'             then 'Journey paused'
    when 'journey_resumed'            then 'Journey resumed'
    when 'created_without_inspection' then 'PID created without an inspection'
    when 'estimate_skipped'           then 'Moving ahead without an estimate'
    else initcap(replace(p_stage, '_', ' '))
  end
$function$;

-- the journey engine (journey_engine_v2.sql and later), with the no-estimate path
CREATE OR REPLACE FUNCTION public.property_journey_state(p_scope text DEFAULT 'me'::text)
 RETURNS TABLE(pid text, property_name text, owner_email text, stage_code text, stage_label text, blocked_on text, since timestamp with time zone, age_days integer, next_action_label text, next_action_route text, urgency text, open_threads jsonb, waiting_on text, setup_date date, days_to_setup integer, enrichment_missing boolean)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
#variable_conflict use_column
declare
  v_me    text := lower(coalesce(auth.jwt() ->> 'email', ''));
  v_scope text := lower(coalesce(p_scope, 'me'));
  t       jsonb := public.journey_thresholds();
  r       record;
  th      jsonb;
  best    jsonb;
  d       int;           -- days to setup
  r_prop  text; r_est text; r_wo text; r_util text; r_pay text; r_inv text;
  fin_eff boolean; fin_since timestamptz; fin_note text;
  closed_eff boolean; closed_since timestamptz; closed_note text;
begin
  if v_scope = 'me' then
    if v_me = '' then return; end if;
  elsif v_scope <> 'all' then
    v_me := v_scope; v_scope := 'me';
  end if;

  for r in
    with insp_owner as (
      select distinct on (i.pid) i.pid, lower(i.owner_email) as e
        from inspections i where i.owner_email is not null and i.pid is not null
       order by i.pid, i.created_at asc
    ),
    base as (
      select p.*, coalesce(lower(p.owner_email), io.e) as owner
        from properties p left join insp_owner io on io.pid = p.pid
       where p.deleted_at is null
         and p.journey_paused_at is null   -- clean slate: paused properties raise no tasks
         and p.source is distinct from 'payments_backfill'
         and (v_scope = 'all' or coalesce(lower(p.owner_email), io.e) = v_me or lower(p.assigned_to) = v_me)
    ),
    insp as (
      select b.pid,
             count(i.*) n,
             count(i.*) filter (where i.status in ('completed','legacy')) n_done,
             max(i.created_at) filter (where i.status in ('completed','legacy')) done_at,
             max(i.created_at) latest_at,
             (array_agg(i.id order by (i.status in ('completed','legacy')) desc, i.created_at desc))[1] latest_id
        from base b join inspections i on i.pid = b.pid group by b.pid
    ),
    est as (
      select distinct on (e.pid) e.pid, e.id, e.status, e.created_at, coalesce(e.updated_at, e.created_at) updated_at,
             e.first_viewed_at, e.approved_at, e.sent_at
        from base b join estimates e on e.pid = b.pid order by e.pid, e.created_at desc
    ),
    est_sent as (
      select est.id, least(est.sent_at,
               (select min(ev.created_at) from estimate_events ev where ev.estimate_id = est.id and ev.event_type = 'sent'),
               (select min(v.sent_at) from estimate_versions v where v.estimate_id = est.id),
               est.first_viewed_at) at
        from est
    ),
    est_items as (
      select ei.estimate_id,
             count(*) filter (where ei.status = 'pending') n_pending,
             count(*) filter (where ei.status = 'approved') n_approved,
             count(*) filter (where ei.status = 'disputed') n_disputed,
             count(*) filter (where ei.status not in ('removed','excluded')) n_live
        from est join estimate_items ei on ei.estimate_id = est.id group by ei.estimate_id
    ),
    est_disp as (
      select distinct on (ds.estimate_id) ds.estimate_id, ds.author_type, ds.created_at
        from est join estimate_disputes ds on ds.estimate_id = est.id order by ds.estimate_id, ds.created_at desc
    ),
    est_last_decision as (
      select ev.estimate_id, max(ev.created_at) at from est join estimate_events ev on ev.estimate_id = est.id
       where ev.event_type in ('item_approved','approved','partially_approved','queried') group by ev.estimate_id
    ),
    wo as (
      select b.pid,
             count(distinct w.id) n,
             count(distinct w.id) filter (where w.vendor_id is null and w.status <> 'verified') n_no_vendor,
             count(distinct w.id) filter (where w.vendor_id is not null and w.status <> 'verified'
                                          and w.scheduled_end is null and w.scheduled_start is null) n_undated,
             count(wi.*) filter (where wi.status in ('pending','disputed') and coalesce(wi.included, true)) items_open,
             count(wi.*) filter (where wi.status = 'vendor_closed') items_to_verify,
             count(wi.*) filter (where wi.status = 'disputed') items_disputed,
             count(distinct w.vendor_id) filter (where w.status <> 'verified') vendors,
             min(coalesce(w.scheduled_end, w.scheduled_start)) filter (where wi.status in ('pending','disputed')
                  and coalesce(w.scheduled_end, w.scheduled_start) < current_date) overdue_since,
             min(w.created_at) first_created,
             min(w.created_at) filter (where w.vendor_id is null and w.status <> 'verified') no_vendor_since,
             max(wi.vendor_closed_at) filter (where wi.status = 'vendor_closed') to_verify_since,
             max(coalesce(wi.verified_at, wi.vendor_closed_at)) last_item_done,
             max(w.updated_at) filter (where wi.status = 'disputed') disputed_since
        from base b join work_orders w on w.pid = b.pid
        left join work_order_items wi on wi.work_order_id = w.id
       group by b.pid
    ),
    att as (
      select b.pid,
             count(distinct va.vendor_id) filter (where (va.punched_at at time zone 'Asia/Kolkata')::date = current_date) on_site_today,
             count(distinct va.vendor_id) filter (where b.setup_date is not null and (va.punched_at at time zone 'Asia/Kolkata')::date >= b.setup_date) since_setup,
             min(va.punched_at) filter (where b.setup_date is not null and (va.punched_at at time zone 'Asia/Kolkata')::date >= b.setup_date) first_in
        from base b join vendor_attendance va on va.pid = b.pid and va.punch_type = 'in'
       group by b.pid
    ),
    util as (
      select b.pid,
             bool_or(u.utility_type = 'wifi' and u.status = 'active' and nullif(u.account_number,'') is not null
                     and nullif(u.ssid,'') is not null and nullif(u.wifi_password,'') is not null) wifi_ok,
             bool_or(u.utility_type = 'water_purifier' and u.status = 'active' and nullif(u.provider,'') is not null
                     and u.start_date is not null) ro_ok,
             bool_or(u.utility_type = 'pest_control' and u.status = 'active' and u.start_date is not null) pest_ok,
             count(*) filter (where u.status = 'active') n_active,
             count(*) filter (where u.status = 'active' and (
                 (u.utility_type = 'wifi' and (nullif(u.account_number,'') is null or nullif(u.ssid,'') is null or nullif(u.wifi_password,'') is null))
              or (u.utility_type = 'water_purifier' and (nullif(u.provider,'') is null or u.start_date is null)))) n_incomplete
        from base b join property_utilities u on u.pid = b.pid group by b.pid
    ),
    pay as (
      select b.pid, count(*) n, max(pp.created_at) last_at,
             count(*) filter (where pp.created_at >= coalesce(b.estimate_final_at, '-infinity'::timestamptz)) n_since_final
        from base b join property_payments pp on pp.pid = b.pid group by b.pid
    ),
    inv as (
      -- an invoice counts only once it's final (sent / paid / overdue) and has lines:
      -- opening the invoice page creates a draft, and a draft isn't invoicing
      select distinct on (li.pid) li.pid, li.inspection_id, li.created_at
        from base b join landlord_invoices li on li.pid = b.pid
       where li.status in ('sent', 'paid', 'overdue')
         and exists (select 1 from landlord_invoice_items ii where ii.invoice_id = li.id)
       order by li.pid, li.created_at desc
    )
    select b.pid, b.name, b.owner, b.created_at, b.archived_at,
           b.setup_date, b.estimate_final_at, b.no_estimate_reason, b.no_estimate_note, b.setup_closed_at, b.qc_done_at, b.handover_done_at, b.wo_shared_at, b.closed_at,
           (b.landlord_name is null or b.units is null or b.maps_url is null) as enrich_missing,
           i.n insp_n, i.n_done insp_done, i.done_at insp_done_at, i.latest_at insp_latest_at, i.latest_id insp_latest_id,
           e.id est_id, e.status est_status, e.updated_at est_updated_at, e.first_viewed_at est_viewed_at, e.approved_at est_approved_at,
           (e.status is distinct from 'draft' or es.at is not null) est_is_sent, coalesce(es.at, e.updated_at) est_sent_at,
           coalesce(ei.n_pending,0) ei_pending, coalesce(ei.n_approved,0) ei_approved, coalesce(ei.n_disputed,0) ei_disputed, coalesce(ei.n_live,0) ei_live,
           dsp.author_type disp_author, dsp.created_at disp_at, eld.at est_last_decision,
           coalesce(w.n,0) wo_n, coalesce(w.n_no_vendor,0) wo_no_vendor, coalesce(w.n_undated,0) wo_undated,
           coalesce(w.items_open,0) items_open, coalesce(w.items_to_verify,0) items_to_verify, coalesce(w.items_disputed,0) items_disputed,
           coalesce(w.vendors,0) wo_vendors, w.overdue_since, w.first_created wo_first, w.no_vendor_since, w.to_verify_since,
           w.last_item_done, w.disputed_since,
           coalesce(a.on_site_today,0) on_site_today, coalesce(a.since_setup,0) on_site_since_setup, a.first_in,
           coalesce(u.n_active,0) util_n, coalesce(u.n_incomplete,0) util_incomplete,
           coalesce(u.wifi_ok, false) wifi_ok, coalesce(u.ro_ok, false) ro_ok, coalesce(u.pest_ok, false) pest_ok,
           b.wifi_requested_at, b.wifi_plan_months, b.ro_requested_at, b.ro_plan_months, b.pest_requested_at, b.pest_treatment, b.payments_logged_at,
           coalesce(pa.n,0) pay_n, coalesce(pa.n_since_final,0) pay_since_final,
           inv.inspection_id inv_insp_id, inv.created_at inv_at
      from base b
      left join insp i on i.pid = b.pid
      left join est e on e.pid = b.pid
      left join est_sent es on es.id = e.id
      left join est_items ei on ei.estimate_id = e.id
      left join est_disp dsp on dsp.estimate_id = e.id
      left join est_last_decision eld on eld.estimate_id = e.id
      left join wo w on w.pid = b.pid
      left join att a on a.pid = b.pid
      left join util u on u.pid = b.pid
      left join pay pa on pa.pid = b.pid
      left join inv on inv.pid = b.pid
     order by b.pid
  loop
    th := '[]'::jsonb;
    r_prop := '/properties/' || r.pid;
    r_est  := case when r.est_id is not null then '/estimate/' || r.est_id else r_prop || '/estimates' end;
    r_wo   := r_prop || '/work-orders';
    r_util := r_prop || '/utilities';
    r_pay  := r_prop || '/payments';
    r_inv  := case when coalesce(r.inv_insp_id, r.insp_latest_id) is not null then '/invoice/' || coalesce(r.inv_insp_id, r.insp_latest_id) else r_prop end;
    d      := case when r.setup_date is not null then r.setup_date - current_date end;

    -- has the property passed "estimate final" / "setup closed", marked or by evidence?
    fin_eff := r.estimate_final_at is not null or r.wo_n > 0;
    fin_since := coalesce(r.estimate_final_at, r.wo_first);
    fin_note := case when r.no_estimate_reason is not null
                       then 'no estimate — ' || public.no_estimate_label(r.no_estimate_reason) || coalesce(': ' || r.no_estimate_note, '')
                     when r.estimate_final_at is null and fin_eff then 'estimate final not marked — inferred from later work' end;
    closed_eff := r.setup_closed_at is not null
               or (r.inv_at is not null and r.wo_n > 0 and r.items_open = 0 and r.items_to_verify = 0);
    closed_since := coalesce(r.setup_closed_at, r.last_item_done, r.inv_at);
    closed_note := case when r.setup_closed_at is null and closed_eff then 'setup closed not marked — inferred: all work verified and an invoice exists' end;

    if r.archived_at is not null then
      th := th || public.journey_step('archived', 'Archived', 'none', r.archived_at, 'Nothing to do', r_prop, null, 'done');

    elsif r.closed_at is not null then
      th := th || public.journey_step('closed', 'Property closed', 'none', r.closed_at, 'Done', r_prop, null, 'done');

    elsif closed_eff then
      -- 20–24 · after setup closed (payments and utility details were checked before closing)
      if r.qc_done_at is null then
        th := th || public.journey_step('qc_pending', 'Setup closed, QC not done', 'setup_ops', closed_since,
               'Mark QC done', r_prop, (t->>'qc_days')::int, null, closed_note);
      elsif r.handover_done_at is null then
        th := th || public.journey_step('handover_pending', 'QC done, not handed over', 'setup_ops', r.qc_done_at,
               'Mark handed over', r_prop, (t->>'handover_days')::int);
      elsif r.wo_shared_at is null then
        th := th || public.journey_step('wo_share_pending', 'Handed over, work order not on Slack', 'setup_ops', r.handover_done_at,
               'Send the completion report to Slack', r_wo || '/report', (t->>'wo_share_days')::int);
      elsif r.inv_at is null then
        if exists (select 1 from landlord_invoices d where d.pid = r.pid and d.status = 'draft'
                    and exists (select 1 from landlord_invoice_items ii where ii.invoice_id = d.id)) then
          th := th || public.journey_step('invoice_pending', 'Invoice drafted, not final', 'setup_ops', r.wo_shared_at,
                 'Finish and finalise the invoice', r_inv, (t->>'invoice_days')::int);
        else
          th := th || public.journey_step('invoice_pending', 'Work order shared, no invoice', 'setup_ops', r.wo_shared_at,
                 'Create the landlord invoice', r_inv, (t->>'invoice_days')::int);
        end if;
      else
        th := th || public.journey_step('close_pending', 'Invoiced, property not closed', 'setup_ops', greatest(r.wo_shared_at, r.inv_at),
               'Close the property', r_prop, (t->>'close_days')::int);
      end if;

    elsif fin_eff then
      -- 9–17 · from estimate final to setup closed. Planning counts back from the
      -- setup date; work already under way shows whether or not a date is set.
      if r.setup_date is null then
        th := th || public.journey_step('setup_date_pending', case when r.no_estimate_reason is not null then 'No estimate needed, no setup date' else 'Estimate final, no setup date' end, 'setup_ops', fin_since,
               'Set the setup date', r_prop, (t->>'setup_date_days')::int, null, fin_note);
      end if;
      -- planning utilities = the request to the WiFi and RO partners and the pest
      -- control booking (ticks on the property page)
      if r.setup_date is not null and d >= 0 and (r.wifi_requested_at is null or r.ro_requested_at is null or r.pest_requested_at is null) then
        th := th || public.journey_step('utilities_unplanned',
               array_to_string(array_remove(array[
                 case when r.wifi_requested_at is null then 'WiFi' end,
                 case when r.ro_requested_at is null then 'RO' end,
                 case when r.pest_requested_at is null then 'pest control' end], null), ', ')
               || case when r.wifi_requested_at is null or r.ro_requested_at is null then ' not requested' else ' not booked' end,
               'setup_ops', fin_since, 'Request utilities', r_prop || '#utilities-request', null,
               public.journey_lead_urgency(d, (t->>'utilities_lead_days')::int));
      end if;
      if r.wo_n = 0 then
        -- a property moving ahead with no estimate may need no work orders at all:
        -- once its setup day has passed, stop asking for them
        if r.setup_date is not null and not (r.no_estimate_reason is not null and d < 0) then
          th := th || public.journey_step('work_orders_unplanned', 'No work orders raised', 'setup_ops', fin_since,
                 'Plan work orders', r_wo, null, public.journey_lead_urgency(d, (t->>'wo_lead_days')::int));
        end if;
      elsif r.wo_no_vendor > 0 then
        th := th || public.journey_step('wo_unassigned', r.wo_no_vendor || ' work order' || case when r.wo_no_vendor > 1 then 's' else '' end || ' with no vendor', 'setup_ops', r.no_vendor_since,
               'Assign vendors', r_wo, case when d is null then (t->>'wo_unassigned_days')::int end,
               case when d is not null then public.journey_lead_urgency(d, (t->>'assign_lead_days')::int) end);
      elsif r.wo_undated > 0 then
        th := th || public.journey_step('wo_undated', r.wo_undated || ' work order' || case when r.wo_undated > 1 then 's' else '' end || ' with no closure date', 'setup_ops', r.wo_first,
               'Set closure dates', r_wo, case when d is null then (t->>'wo_unscheduled_days')::int end,
               case when d is not null then public.journey_lead_urgency(d, (t->>'assign_lead_days')::int) end);
      end if;

      if d > 0 and r.wo_n > 0 and r.wo_no_vendor = 0 then
        th := th || public.journey_step('wo_awaiting_day', 'Setup in ' || d || ' day' || case when d = 1 then '' else 's' end, 'vendor', r.wo_first,
               'Vendors due ' || to_char(r.setup_date, 'DD Mon'), r_wo, null,
               case when d <= (t->>'setup_soon_days')::int then 'soon' else 'waiting' end);
      elsif d = 0 then
        th := th || public.journey_step('setup_day', 'Setup day · ' || r.on_site_today || ' of ' || r.wo_vendors || ' vendors punched in', 'vendor', r.setup_date::timestamptz,
               'Check who has arrived', r_wo, null, 'today');
      end if;

      if (r.wo_n > 0 and (d is null or d < 0)) or (r.no_estimate_reason is not null and r.wo_n = 0 and d < 0) then
        if r.items_open > 0 and r.overdue_since is not null then
          th := th || public.journey_step('wo_overdue', r.items_open || ' item' || case when r.items_open = 1 then '' else 's' end || ' still open past the closure date', 'vendor', r.overdue_since::timestamptz,
                 'Chase the vendors', r_wo, 0);
        elsif r.items_open > 0 and r.on_site_since_setup > 0 then
          th := th || public.journey_step('vendors_on_site', r.on_site_since_setup || ' vendor' || case when r.on_site_since_setup = 1 then '' else 's' end || ' on site · ' || r.items_open || ' items open', 'vendor', r.first_in,
                 'Vendors working', r_wo, null, 'waiting');
        elsif r.items_open > 0 and r.wo_no_vendor = 0 and r.wo_undated = 0 then
          th := th || public.journey_step('setup_in_progress', 'Work under way · ' || r.items_open || ' items open', 'vendor', coalesce(r.setup_date::timestamptz, r.wo_first),
                 'Vendors working', r_wo, null, 'waiting',
                 case when r.setup_date is not null and r.on_site_since_setup = 0 then 'no vendor has punched in at this PID since setup day' end);
        end if;
        if r.items_disputed > 0 then
          th := th || public.journey_step('disputed', r.items_disputed || ' item' || case when r.items_disputed = 1 then '' else 's' end || ' sent back to the vendor', 'vendor', r.disputed_since,
                 'Vendor to fix sent-back items', r_wo, (t->>'dispute_days')::int);
        end if;
        if r.items_to_verify > 0 then
          th := th || public.journey_step('items_to_verify', r.items_to_verify || ' item' || case when r.items_to_verify = 1 then '' else 's' end || ' to verify', 'setup_ops', r.to_verify_since,
                 'Verify closed items', r_wo, (t->>'items_to_verify_days')::int);
        end if;
        if r.items_open = 0 and r.items_to_verify = 0 then
          -- setup can't close until payments are confirmed logged and the utility details are registered
          if r.payments_logged_at is null then
            th := th || public.journey_step('payments_pending', case when r.wo_n = 0 then 'Setup day passed — confirm all payments are logged' else 'Work done — confirm all payments are logged' end, 'setup_ops', coalesce(r.last_item_done, r.setup_date::timestamptz),
                   'Log payments, then confirm', r_pay, (t->>'payments_days')::int);
          end if;
          if (not r.wifi_ok and coalesce(r.wifi_plan_months, -1) <> 0) or (not r.ro_ok and coalesce(r.ro_plan_months, -1) <> 0)
             or (not r.pest_ok and r.pest_treatment is distinct from 'none') then
            th := th || public.journey_step('utility_details_pending',
                   array_to_string(array_remove(array[
                     case when not r.wifi_ok and coalesce(r.wifi_plan_months, -1) <> 0 then 'WiFi' end,
                     case when not r.ro_ok and coalesce(r.ro_plan_months, -1) <> 0 then 'RO' end,
                     case when not r.pest_ok and r.pest_treatment is distinct from 'none' then 'pest control' end], null), ', ')
                   || ' not registered',
                   'setup_ops', coalesce(r.last_item_done, r.setup_date::timestamptz),
                   'Register utility details', r_util, (t->>'utility_details_days')::int);
          end if;
          if r.payments_logged_at is not null
             and (r.wifi_ok or coalesce(r.wifi_plan_months, -1) = 0) and (r.ro_ok or coalesce(r.ro_plan_months, -1) = 0)
             and (r.pest_ok or r.pest_treatment = 'none') then
            th := th || public.journey_step('setup_close_pending', 'All work done, ready to close setup', 'setup_ops', coalesce(r.last_item_done, r.setup_date::timestamptz),
                   'Mark setup closed', r_prop, (t->>'setup_close_days')::int);
          end if;
        end if;
      end if;

    elsif r.est_id is not null then
      -- 5–8 · the estimate
      if not r.est_is_sent then
        th := th || public.journey_step('estimate_draft', 'Estimate drafted, not sent', 'setup_ops', r.est_updated_at,
               'Send the estimate', r_est, (t->>'estimate_draft_days')::int);
      else
        if r.disp_author = 'landlord' and r.ei_disputed > 0 then
          th := th || public.journey_step('landlord_queried', 'Landlord query waiting for a reply', 'setup_ops', r.disp_at,
                 'Answer the landlord', r_est, (t->>'query_reply_days')::int);
        end if;
        if (r.ei_live > 0 and r.ei_pending = 0 and r.ei_disputed = 0) or r.est_status = 'approved' then
          th := th || public.journey_step('estimate_final_pending', 'Landlord approved everything, estimate not final', 'setup_ops',
                 coalesce(r.est_approved_at, r.est_last_decision, r.est_updated_at),
                 'Mark estimate final once supply confirms', r_prop, (t->>'estimate_final_days')::int);
        elsif r.ei_approved > 0 or r.ei_disputed > 0 then
          th := th || public.journey_step('landlord_deciding', r.ei_approved || ' of ' || r.ei_live || ' items approved', 'landlord',
                 coalesce(r.est_last_decision, r.est_sent_at),
                 'Supply to get the landlord to finish', r_est, (t->>'landlord_silent_days')::int);
        else
          th := th || public.journey_step('estimate_sent', 'Estimate with supply, no decision yet', 'supply', r.est_sent_at,
                 'Chase supply', r_est, (t->>'supply_forward_days')::int, null,
                 case when r.est_viewed_at is not null then 'landlord opened the link ' || to_char(r.est_viewed_at, 'DD Mon') else 'landlord has not opened the link' end);
        end if;
      end if;

    elsif coalesce(r.insp_done, 0) > 0 then
      th := th || public.journey_step('inspection_complete', 'Inspection done, no estimate', 'setup_ops', r.insp_done_at,
             'Create the estimate', r_prop || '/estimates', (t->>'estimate_not_created_days')::int);
    elsif coalesce(r.insp_n, 0) > 0 then
      th := th || public.journey_step('inspection_in_progress', 'Inspection started, not finished', 'setup_ops', r.insp_latest_at,
             'Finish the inspection', r_prop, (t->>'inspection_draft_days')::int);
    else
      th := th || public.journey_step('property_created', 'Property created, no inspection', 'setup_ops', r.created_at,
             'Start the inspection', r_prop, (t->>'onboarded_days')::int);
    end if;

    -- silence is a defect
    if jsonb_array_length(th) = 0 then
      th := jsonb_build_array(public.journey_step('unclassified', 'No rule matched', 'setup_ops', r.created_at,
             'Look at the property', r_prop, null, 'today', 'no evidence matched any stage'));
    end if;

    -- headline: most urgent, then what this person can act on, then nearest the setup date, then earliest step, then oldest
    select x.v into best
      from jsonb_array_elements(th) x(v)
     order by case x.v->>'urgency' when 'overdue' then 0 when 'today' then 1 when 'soon' then 2 when 'waiting' then 3 else 4 end,
              case when x.v->>'waiting_on' = 'setup_ops' then 0 else 1 end,
              (x.v->>'stage_no')::int,
              (x.v->>'age_days')::int desc,
              x.v->>'code'
     limit 1;

    pid := r.pid; property_name := r.name; owner_email := r.owner;
    stage_code := best->>'code'; stage_label := best->>'label';
    blocked_on := best->>'waiting_on'; waiting_on := best->>'waiting_on';
    since := (best->>'since')::timestamptz; age_days := (best->>'age_days')::int;
    next_action_label := best->>'next_action_label'; next_action_route := best->>'next_action_route';
    urgency := best->>'urgency';
    setup_date := r.setup_date; days_to_setup := d;
    enrichment_missing := r.enrich_missing;
    open_threads := (select jsonb_agg(x.v order by (x.v = best) desc,
                       case x.v->>'urgency' when 'overdue' then 0 when 'today' then 1 when 'soon' then 2 when 'waiting' then 3 else 4 end,
                       (x.v->>'stage_no')::int)
                       from jsonb_array_elements(th) x(v));
    return next;
  end loop;
end
$function$;
