-- Travel claims say how the vendor travelled and how many people went.
--
-- Two columns on vendor_expenses, filled only for category 'travel':
--   vehicle  bike | auto | cab
--   people   how many travelled on that fare (1 to 20)
-- The vendor's claim form asks for both; the office sees them on the bill and
-- can correct them. Both are optional in the database, so a claim sent from a
-- phone still running the old form is accepted without them.
--
-- attend_expense_submit and vendor_expense_edit gain two trailing parameters
-- with defaults. They are dropped and recreated (a new signature would
-- otherwise sit beside the old one and make the call ambiguous); a call that
-- does not pass the new parameters keeps working.

alter table public.vendor_expenses
  add column if not exists vehicle text,
  add column if not exists people integer;

do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'vendor_expenses_vehicle_ok') then
    alter table public.vendor_expenses add constraint vendor_expenses_vehicle_ok check (vehicle is null or vehicle in ('bike', 'auto', 'cab'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'vendor_expenses_people_ok') then
    alter table public.vendor_expenses add constraint vendor_expenses_people_ok check (people is null or people between 1 and 20);
  end if;
end $$;

drop function if exists public.attend_expense_submit(text, text, text, numeric, date, text, text, text, text[], text);
drop function if exists public.vendor_expense_edit(uuid, numeric, text, date, text, text, text, text);

CREATE OR REPLACE FUNCTION public.exp_row(e vendor_expenses)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select jsonb_build_object(
    'id', e.id, 'ref', 'EXP-' || e.ref, 'vendor_id', e.vendor_id, 'source', e.source, 'budget_id', e.budget_id,
    'category', e.category, 'sub', e.subcategory, 'vehicle', e.vehicle, 'people', e.people, 'amount', e.amount, 'approved_amount', e.approved_amount, 'counted', exp_counted(e),
    'spent_on', e.spent_on, 'pid', e.pid,
    'property', (select p.name from properties p where p.pid = e.pid limit 1),
    'merchant', e.merchant, 'note', e.note, 'docs', to_jsonb(e.doc_paths),
    'status', e.status, 'reviewed_by', split_part(e.reviewed_by, '@', 1), 'reviewed_at', e.reviewed_at, 'review_note', e.review_note,
    'paid_on', e.paid_on, 'paid_method', e.paid_method, 'paid_reference', e.paid_reference,
    'paid_by', split_part(e.paid_by, '@', 1), 'created_at', e.created_at,
    'edited_by', split_part(e.edited_by, '@', 1), 'edited_at', e.edited_at, 'original', e.original,
    'payment_id', e.payment_id)
$function$;

CREATE OR REPLACE FUNCTION public.attend_expense_submit(p_token text, p_source text, p_category text, p_amount numeric, p_spent_on date, p_pid text DEFAULT NULL::text, p_merchant text DEFAULT NULL::text, p_note text DEFAULT NULL::text, p_docs text[] DEFAULT '{}'::text[], p_sub text DEFAULT NULL::text, p_vehicle text DEFAULT NULL::text, p_people integer DEFAULT NULL::integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v uuid := attend_leave_session(p_token); b uuid; e vendor_expenses; nm text;
  today date := (now() at time zone 'Asia/Kolkata')::date; docs text[];
  v_sub text := case when p_category = 'materials' then nullif(btrim(coalesce(p_sub, '')), '') end;
  -- how they travelled and how many went: travel claims only
  v_vehicle text := case when p_category = 'travel' then nullif(lower(btrim(coalesce(p_vehicle, ''))), '') end;
  v_people int := case when p_category = 'travel' then p_people end;
begin
  if p_amount is null or p_amount <= 0 then raise exception 'Enter the amount on the bill'; end if;
  if p_amount > 200000 then raise exception 'That amount looks too large — check it, or speak to the office'; end if;
  if p_spent_on is null then raise exception 'When did you pay?'; end if;
  if p_spent_on > today then raise exception 'The date cannot be in the future'; end if;
  if p_spent_on < today - 90 then raise exception 'That is more than 90 days ago — speak to the office'; end if;
  if coalesce(p_source, 'own') not in ('own', 'budget') then raise exception 'Choose how it was paid'; end if;
  if coalesce(p_category, '') not in ('travel', 'materials', 'tools', 'food', 'courier', 'other') then raise exception 'Choose what it was for'; end if;

  select coalesce(array_agg(d), '{}') into docs from unnest(coalesce(p_docs, '{}')) d where d like 'expenses/%' and d not like '%..%';
  if cardinality(docs) = 0 then raise exception 'Attach the bill or receipt'; end if;
  if cardinality(docs) > 6 then raise exception 'Attach up to 6 files'; end if;
  if p_category = 'other' and btrim(coalesce(p_note, '')) = '' then raise exception 'Say what it was for'; end if;
  if v_sub is not null and not exp_sub_ok(v_sub) then raise exception 'Choose what kind of job cost it was'; end if;
  if v_sub = 'other' and btrim(coalesce(p_note, '')) = '' then raise exception 'Say what it was for'; end if;
  if v_vehicle is not null and v_vehicle not in ('bike', 'auto', 'cab') then raise exception 'Choose bike, auto or cab'; end if;
  if v_people is not null and (v_people < 1 or v_people > 20) then raise exception 'How many people travelled? Enter 1 to 20'; end if;

  if p_source = 'budget' then
    select id into b from vendor_budgets where vendor_id = v and active;
    if b is null then raise exception 'You do not have a budget right now — claim it as paid by you'; end if;
  end if;

  insert into vendor_expenses (vendor_id, source, budget_id, category, subcategory, amount, spent_on, pid, merchant, note, doc_paths, vehicle, people)
  values (v, coalesce(p_source, 'own'), b, p_category, v_sub, round(p_amount, 2), p_spent_on,
          nullif(btrim(coalesce(p_pid, '')), ''), nullif(left(btrim(coalesce(p_merchant, '')), 80), ''),
          nullif(left(btrim(coalesce(p_note, '')), 400), ''), docs, v_vehicle, v_people)
  returning * into e;

  select full_name into nm from vendors where id = v;
  -- a claim against a property goes to whoever owns that property; anything
  -- else (or a property nobody owns) goes to the approvers
  perform notify_people_all(exp_reviewers(e.pid), 'vendor_expense', e.pid,
    case when e.source = 'budget' then 'Budget bill to verify: ' else 'Expense claim: ' end || coalesce(nm, 'a vendor'),
    concat_ws(' · ', exp_money(e.amount), exp_what(e.category, e.subcategory), initcap(e.vehicle), case when e.people > 1 then e.people || ' people' end, e.merchant, case when e.pid is not null then 'PID ' || e.pid end),
    '/vendors?tab=expenses&exp=' || e.id, 'vendor_expense:' || e.id);
  if b is not null then perform exp_budget_alert(b); end if;
  return attend_expenses(p_token);
end $function$;

CREATE OR REPLACE FUNCTION public.vendor_expense_edit(p_id uuid, p_amount numeric, p_category text, p_spent_on date, p_pid text DEFAULT NULL::text, p_merchant text DEFAULT NULL::text, p_note text DEFAULT NULL::text, p_sub text DEFAULT NULL::text, p_vehicle text DEFAULT NULL::text, p_people integer DEFAULT NULL::integer)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare me text := exp_staff(); e vendor_expenses; v_pid text := nullif(btrim(coalesce(p_pid, '')), '');
  v_sub text := case when p_category = 'materials' then nullif(btrim(coalesce(p_sub, '')), '') end;
  v_vehicle text := case when p_category = 'travel' then nullif(lower(btrim(coalesce(p_vehicle, ''))), '') end;
  v_people int := case when p_category = 'travel' then p_people end;
begin
  select * into e from vendor_expenses where id = p_id for update;
  if e.id is null then raise exception 'Expense not found'; end if;
  if e.status not in ('submitted', 'approved') then raise exception 'Only a bill that is not yet paid or rejected can be corrected'; end if;
  if e.payment_id is not null then raise exception 'This bill is already in a property''s payment log — remove it from there first'; end if;
  if p_amount is null or p_amount <= 0 then raise exception 'Enter the amount'; end if;
  if coalesce(p_category, '') not in ('travel', 'materials', 'tools', 'food', 'courier', 'other') then raise exception 'Choose what it was for'; end if;
  if v_sub is not null and not exp_sub_ok(v_sub) then raise exception 'Choose what kind of job cost it was'; end if;
  if v_vehicle is not null and v_vehicle not in ('bike', 'auto', 'cab') then raise exception 'Choose bike, auto or cab'; end if;
  if v_people is not null and (v_people < 1 or v_people > 20) then raise exception 'People travelled must be 1 to 20'; end if;
  if p_spent_on is null or p_spent_on > (now() at time zone 'Asia/Kolkata')::date then raise exception 'Check the date'; end if;
  if v_pid is not null and not exists (select 1 from properties where pid = v_pid and deleted_at is null) then
    raise exception 'There is no property with PID %', v_pid;
  end if;
  update vendor_expenses set
    original = coalesce(original, jsonb_build_object('amount', amount, 'category', category, 'sub', subcategory, 'spent_on', spent_on, 'pid', pid, 'merchant', merchant, 'note', note, 'vehicle', vehicle, 'people', people)),
    amount = round(p_amount, 2),
    approved_amount = case when status = 'approved' then round(p_amount, 2) else approved_amount end,
    category = p_category, subcategory = v_sub, vehicle = v_vehicle, people = v_people, spent_on = p_spent_on, pid = v_pid,
    merchant = nullif(left(btrim(coalesce(p_merchant, '')), 80), ''),
    note = nullif(left(btrim(coalesce(p_note, '')), 400), ''),
    edited_by = me, edited_at = now()
  where id = p_id;
  if e.budget_id is not null then perform exp_budget_alert(e.budget_id); end if;
end $function$;

revoke all on function public.vendor_expense_edit(uuid, numeric, text, date, text, text, text, text, text, integer) from public, anon;
grant execute on function public.vendor_expense_edit(uuid, numeric, text, date, text, text, text, text, text, integer) to authenticated;
revoke all on function public.attend_expense_submit(text, text, text, numeric, date, text, text, text, text[], text, text, integer) from public;
grant execute on function public.attend_expense_submit(text, text, text, numeric, date, text, text, text, text[], text, text, integer) to anon, authenticated;
