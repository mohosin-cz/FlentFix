-- Vendor expenses: what a job cost was for (2026-12-18).
--
-- "Materials" was one bucket, but what vendors actually pay for out of pocket
-- is a short, known list: plumbing, electrical and carpentry parts, cleaning
-- supplies, getting keys cut, having trash taken away, stock for the store.
-- A claim under Materials now says which. The answer travels with the claim:
-- it names the bill for whoever verifies it, and when the claim is added to a
-- property's payment log it sets the trade (and counts key cutting and trash
-- removal as a service, not goods).

begin;

alter table public.vendor_expenses add column if not exists subcategory text;
alter table public.vendor_expenses drop constraint if exists vendor_expenses_subcategory_check;
alter table public.vendor_expenses add constraint vendor_expenses_subcategory_check
  check (subcategory is null or subcategory in ('plumbing', 'electrical', 'carpentry', 'cleaning', 'key_duplication', 'trash_disposal', 'inventory', 'other'));

create or replace function public.exp_sub_ok(s text) returns boolean
language sql immutable as $$
  select s in ('plumbing', 'electrical', 'carpentry', 'cleaning', 'key_duplication', 'trash_disposal', 'inventory', 'other')
$$;

create or replace function public.exp_sub_label(s text) returns text
language sql immutable as $$
  select case s when 'plumbing' then 'Plumbing' when 'electrical' then 'Electrical' when 'carpentry' then 'Carpentry'
                when 'cleaning' then 'Cleaning' when 'key_duplication' then 'Key duplication' when 'trash_disposal' then 'Trash disposal'
                when 'inventory' then 'Inventory' when 'other' then 'Other job cost' end
$$;

-- "Plumbing" rather than "Materials" wherever a claim is named.
create or replace function public.exp_what(c text, s text) returns text
language sql immutable as $$ select coalesce(exp_sub_label(s), exp_category_label(c)) $$;

create or replace function public.exp_row(e public.vendor_expenses)
returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'id', e.id, 'ref', 'EXP-' || e.ref, 'vendor_id', e.vendor_id, 'source', e.source, 'budget_id', e.budget_id,
    'category', e.category, 'sub', e.subcategory, 'amount', e.amount, 'approved_amount', e.approved_amount, 'counted', exp_counted(e),
    'spent_on', e.spent_on, 'pid', e.pid,
    'property', (select p.name from properties p where p.pid = e.pid limit 1),
    'merchant', e.merchant, 'note', e.note, 'docs', to_jsonb(e.doc_paths),
    'status', e.status, 'reviewed_by', split_part(e.reviewed_by, '@', 1), 'reviewed_at', e.reviewed_at, 'review_note', e.review_note,
    'paid_on', e.paid_on, 'paid_method', e.paid_method, 'paid_reference', e.paid_reference,
    'paid_by', split_part(e.paid_by, '@', 1), 'created_at', e.created_at,
    'edited_by', split_part(e.edited_by, '@', 1), 'edited_at', e.edited_at, 'original', e.original,
    'payment_id', e.payment_id)
$$;

create or replace function public.attend_expenses(p_token text)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare v uuid := attend_leave_session(p_token); b uuid;
begin
  select id into b from vendor_budgets where vendor_id = v and active;
  return jsonb_build_object(
    'today', (now() at time zone 'Asia/Kolkata')::date,
    'trade', (select trade from vendors where id = v),
    -- what this vendor usually claims for, most often first
    'usual', coalesce((select jsonb_agg(s order by n desc) from (
                select subcategory s, count(*) n from vendor_expenses
                 where vendor_id = v and subcategory is not null and status <> 'cancelled' group by 1) x), '[]'),
    'budget', case when b is null then null else exp_budget_state(b) - 'vendor_id' end,
    'topups', coalesce((select jsonb_agg(jsonb_build_object('amount', t.amount, 'paid_on', t.paid_on, 'method', t.method) order by t.created_at desc)
                          from vendor_budget_topups t where t.budget_id = b), '[]'),
    'expenses', coalesce((select jsonb_agg((exp_row(e) - 'docs' - 'vendor_id') || jsonb_build_object('doc_count', cardinality(e.doc_paths))
                                           order by e.created_at desc)
                            from vendor_expenses e
                           where e.vendor_id = v and e.created_at > now() - interval '400 days'), '[]'),
    'to_verify', coalesce((select sum(amount) from vendor_expenses where vendor_id = v and source = 'own' and status = 'submitted'), 0),
    'to_be_paid', coalesce((select sum(exp_counted(e)) from vendor_expenses e where e.vendor_id = v and e.source = 'own' and e.status = 'approved'), 0),
    'paid_total', coalesce((select sum(exp_counted(e)) from vendor_expenses e where e.vendor_id = v and e.source = 'own' and e.status = 'paid'
                                and e.paid_on > (now() - interval '400 days')::date), 0));
end $$;

-- the old signatures go, so a call that names its arguments is never ambiguous
drop function if exists public.attend_expense_submit(text, text, text, numeric, date, text, text, text, text[]);
drop function if exists public.vendor_expense_edit(uuid, numeric, text, date, text, text, text);

create or replace function public.attend_expense_submit(p_token text, p_source text, p_category text, p_amount numeric,
  p_spent_on date, p_pid text default null, p_merchant text default null, p_note text default null, p_docs text[] default '{}',
  p_sub text default null)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v uuid := attend_leave_session(p_token); b uuid; e vendor_expenses; nm text;
  today date := (now() at time zone 'Asia/Kolkata')::date; docs text[];
  v_sub text := case when p_category = 'materials' then nullif(btrim(coalesce(p_sub, '')), '') end;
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

  if p_source = 'budget' then
    select id into b from vendor_budgets where vendor_id = v and active;
    if b is null then raise exception 'You do not have a budget right now — claim it as paid by you'; end if;
  end if;

  insert into vendor_expenses (vendor_id, source, budget_id, category, subcategory, amount, spent_on, pid, merchant, note, doc_paths)
  values (v, coalesce(p_source, 'own'), b, p_category, v_sub, round(p_amount, 2), p_spent_on,
          nullif(btrim(coalesce(p_pid, '')), ''), nullif(left(btrim(coalesce(p_merchant, '')), 80), ''),
          nullif(left(btrim(coalesce(p_note, '')), 400), ''), docs)
  returning * into e;

  select full_name into nm from vendors where id = v;
  -- a claim against a property goes to whoever owns that property; anything
  -- else (or a property nobody owns) goes to the approvers
  perform notify_people(exp_reviewers(e.pid), 'vendor_expense', e.pid,
    case when e.source = 'budget' then 'Budget bill to verify: ' else 'Expense claim: ' end || coalesce(nm, 'a vendor'),
    concat_ws(' · ', exp_money(e.amount), exp_what(e.category, e.subcategory), e.merchant, case when e.pid is not null then 'PID ' || e.pid end),
    '/vendors?tab=expenses&exp=' || e.id, 'vendor_expense:' || e.id);
  if b is not null then perform exp_budget_alert(b); end if;
  return attend_expenses(p_token);
end $$;

create or replace function public.vendor_expense_edit(p_id uuid, p_amount numeric, p_category text, p_spent_on date,
  p_pid text default null, p_merchant text default null, p_note text default null, p_sub text default null)
returns void
language plpgsql security definer set search_path = public as $$
declare me text := exp_staff(); e vendor_expenses; v_pid text := nullif(btrim(coalesce(p_pid, '')), '');
  v_sub text := case when p_category = 'materials' then nullif(btrim(coalesce(p_sub, '')), '') end;
begin
  select * into e from vendor_expenses where id = p_id for update;
  if e.id is null then raise exception 'Expense not found'; end if;
  if e.status not in ('submitted', 'approved') then raise exception 'Only a bill that is not yet paid or rejected can be corrected'; end if;
  if e.payment_id is not null then raise exception 'This bill is already in a property''s payment log — remove it from there first'; end if;
  if p_amount is null or p_amount <= 0 then raise exception 'Enter the amount'; end if;
  if coalesce(p_category, '') not in ('travel', 'materials', 'tools', 'food', 'courier', 'other') then raise exception 'Choose what it was for'; end if;
  if v_sub is not null and not exp_sub_ok(v_sub) then raise exception 'Choose what kind of job cost it was'; end if;
  if p_spent_on is null or p_spent_on > (now() at time zone 'Asia/Kolkata')::date then raise exception 'Check the date'; end if;
  if v_pid is not null and not exists (select 1 from properties where pid = v_pid and deleted_at is null) then
    raise exception 'There is no property with PID %', v_pid;
  end if;
  update vendor_expenses set
    original = coalesce(original, jsonb_build_object('amount', amount, 'category', category, 'sub', subcategory, 'spent_on', spent_on, 'pid', pid, 'merchant', merchant, 'note', note)),
    amount = round(p_amount, 2),
    approved_amount = case when status = 'approved' then round(p_amount, 2) else approved_amount end,
    category = p_category, subcategory = v_sub, spent_on = p_spent_on, pid = v_pid,
    merchant = nullif(left(btrim(coalesce(p_merchant, '')), 80), ''),
    note = nullif(left(btrim(coalesce(p_note, '')), 400), ''),
    edited_by = me, edited_at = now()
  where id = p_id;
  if e.budget_id is not null then perform exp_budget_alert(e.budget_id); end if;
end $$;

create or replace function public.vendor_expense_log_payment(p_id uuid, p_bills jsonb default '[]')
returns uuid
language plpgsql security definer set search_path = public as $$
declare
  me text := exp_staff(); e vendor_expenses; v vendors; pay uuid; amt numeric;
  v_kind text; v_trade text; b jsonb;
begin
  select * into e from vendor_expenses where id = p_id for update;
  if e.id is null then raise exception 'Expense not found'; end if;
  if e.pid is null then raise exception 'This bill is not against a property'; end if;
  if e.status not in ('approved', 'paid') then raise exception 'Verify the bill first'; end if;
  if e.payment_id is not null then raise exception 'It is already in the payment log'; end if;
  if not exists (select 1 from properties where pid = e.pid and deleted_at is null) then raise exception 'There is no property with PID %', e.pid; end if;
  select * into v from vendors where id = e.vendor_id;
  amt := exp_counted(e);
  -- key cutting and trash removal are a service paid for, not goods bought
  v_kind := case when e.subcategory in ('key_duplication', 'trash_disposal') then 'Labour'
                 when e.category in ('materials', 'tools') then 'Material' else 'Labour' end;
  v_trade := case when e.category in ('travel', 'courier') then 'Transport'
                  when e.category in ('food', 'other') then 'Misc'
                  when e.subcategory = 'plumbing' then 'Plumber'
                  when e.subcategory = 'electrical' then 'Electrician'
                  when e.subcategory = 'carpentry' then 'Carpenter'
                  when e.subcategory = 'cleaning' then 'Cleaner'
                  when e.subcategory in ('key_duplication', 'trash_disposal', 'inventory') then 'Misc'
                  else coalesce(nullif(v.trade, ''), 'Misc') end;

  insert into property_payments (pid, paid_on, payee_name, amount, material_cost, labour_cost, kind, trade, description, note, reference, source, created_by, no_bill)
  values (e.pid, e.spent_on, coalesce(e.merchant, v.full_name), amt,
          case when v_kind = 'Material' then amt end, case when v_kind = 'Labour' then amt end,
          v_kind, v_trade,
          concat_ws(' — ', exp_what(e.category, e.subcategory), e.note),
          'Paid by ' || coalesce(v.full_name, 'vendor') || case when e.source = 'budget' then ' from their budget' else ', reimbursed' end || ' · EXP-' || e.ref,
          'EXP-' || e.ref, 'vendor-claim', me, jsonb_array_length(coalesce(p_bills, '[]')) = 0)
  returning id into pay;

  for b in select * from jsonb_array_elements(coalesce(p_bills, '[]')) loop
    if coalesce(b->>'path', '') like e.pid || '/%' then
      insert into property_payment_bills (payment_id, path, filename, mime, size_bytes, uploaded_by)
      values (pay, b->>'path', b->>'filename', b->>'mime', nullif(b->>'size', '')::int, me);
    end if;
  end loop;

  update vendor_expenses set payment_id = pay where id = p_id;
  return pay;
end $$;

revoke all on function public.vendor_expense_edit(uuid, numeric, text, date, text, text, text, text) from public, anon;
grant execute on function public.vendor_expense_edit(uuid, numeric, text, date, text, text, text, text) to authenticated;
grant execute on function public.attend_expense_submit(text, text, text, numeric, date, text, text, text, text[], text) to anon, authenticated;
grant execute on function public.exp_sub_ok(text), public.exp_sub_label(text), public.exp_what(text, text) to anon, authenticated;

commit;
