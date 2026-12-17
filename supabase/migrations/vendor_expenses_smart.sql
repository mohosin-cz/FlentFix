-- Vendor expenses, second pass (2026-12-17): checks that make a claim easier
-- to trust, and the claim feeding the property's own books.
--
--   attendance   A claim names a property and a day. The vendor punches in at
--                every property they visit, so Pulse can say whether they were
--                actually there that day — or where they were instead.
--   owner        A claim against a property goes to whoever owns that property
--                (properties.owner_email / assigned_to). No owner, or no
--                property: the approvers, as before.
--   payment log  Money spent on a property belongs in that property's payment
--                log. A claim that is not there yet can be added in one step,
--                bill included, or tied to the row that already records it.
--   edits        The office can correct what the vendor typed. What the vendor
--                originally sent is kept.

begin;

alter table public.vendor_expenses
  add column if not exists payment_id uuid references public.property_payments(id) on delete set null,
  add column if not exists edited_by  text,
  add column if not exists edited_at  timestamptz,
  add column if not exists original   jsonb;
create index if not exists vendor_expenses_payment_idx on public.vendor_expenses (payment_id) where payment_id is not null;

-- Who should look at a claim.
create or replace function public.exp_reviewers(p_pid text)
returns text[]
language sql stable security definer set search_path = public as $$
  select case when p_pid is not null and cardinality(property_people(p_pid)) > 0
              then property_people(p_pid) else leave_approvers() end
$$;

-- Was the vendor at that property that day? Read off their attendance.
--   match  punched in at this property that day
--   other  worked that day, but only at other properties
--   none   no attendance at all that day
--   (no property on the claim: state is null, the day's properties still listed)
create or replace function public.exp_attendance(p_vendor uuid, p_pid text, p_day date)
returns jsonb
language sql stable security definer set search_path = public as $$
  with punches as (
    select a.pid, min(a.punched_at) filter (where a.punch_type = 'in') first_in, max(a.punched_at) last_at
      from vendor_attendance a
     where a.vendor_id = p_vendor and (a.punched_at at time zone 'Asia/Kolkata')::date = p_day
     group by a.pid
  )
  select jsonb_build_object(
    'state', case when p_pid is null then null
                  when exists (select 1 from punches where pid = p_pid) then 'match'
                  when exists (select 1 from punches) then 'other'
                  else 'none' end,
    'at', (select to_char(coalesce(first_in, last_at) at time zone 'Asia/Kolkata', 'HH12:MI am') from punches where pid = p_pid),
    'sites', coalesce((select jsonb_agg(jsonb_build_object('pid', x.pid, 'name', (select name from properties where pid = x.pid limit 1),
                                        'at', to_char(coalesce(x.first_in, x.last_at) at time zone 'Asia/Kolkata', 'HH12:MI am'))
                                        order by coalesce(x.first_in, x.last_at))
                         from punches x where x.pid is not null), '[]'),
    'punched', exists (select 1 from punches),
    'on_leave', coalesce(vendor_on_leave(p_vendor, p_day), false))
$$;

create or replace function public.exp_row(e public.vendor_expenses)
returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'id', e.id, 'ref', 'EXP-' || e.ref, 'vendor_id', e.vendor_id, 'source', e.source, 'budget_id', e.budget_id,
    'category', e.category, 'amount', e.amount, 'approved_amount', e.approved_amount, 'counted', exp_counted(e),
    'spent_on', e.spent_on, 'pid', e.pid,
    'property', (select p.name from properties p where p.pid = e.pid limit 1),
    'merchant', e.merchant, 'note', e.note, 'docs', to_jsonb(e.doc_paths),
    'status', e.status, 'reviewed_by', split_part(e.reviewed_by, '@', 1), 'reviewed_at', e.reviewed_at, 'review_note', e.review_note,
    'paid_on', e.paid_on, 'paid_method', e.paid_method, 'paid_reference', e.paid_reference,
    'paid_by', split_part(e.paid_by, '@', 1), 'created_at', e.created_at,
    'edited_by', split_part(e.edited_by, '@', 1), 'edited_at', e.edited_at, 'original', e.original,
    'payment_id', e.payment_id)
$$;

create or replace function public.attend_expense_submit(p_token text, p_source text, p_category text, p_amount numeric,
  p_spent_on date, p_pid text default null, p_merchant text default null, p_note text default null, p_docs text[] default '{}')
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v uuid := attend_leave_session(p_token); b uuid; e vendor_expenses; nm text;
  today date := (now() at time zone 'Asia/Kolkata')::date; docs text[];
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

  if p_source = 'budget' then
    select id into b from vendor_budgets where vendor_id = v and active;
    if b is null then raise exception 'You do not have a budget right now — claim it as paid by you'; end if;
  end if;

  insert into vendor_expenses (vendor_id, source, budget_id, category, amount, spent_on, pid, merchant, note, doc_paths)
  values (v, coalesce(p_source, 'own'), b, p_category, round(p_amount, 2), p_spent_on,
          nullif(btrim(coalesce(p_pid, '')), ''), nullif(left(btrim(coalesce(p_merchant, '')), 80), ''),
          nullif(left(btrim(coalesce(p_note, '')), 400), ''), docs)
  returning * into e;

  select full_name into nm from vendors where id = v;
  -- a claim against a property goes to whoever owns that property; anything
  -- else (or a property nobody owns) goes to the approvers
  perform notify_people(exp_reviewers(e.pid), 'vendor_expense', e.pid,
    case when e.source = 'budget' then 'Budget bill to verify: ' else 'Expense claim: ' end || coalesce(nm, 'a vendor'),
    concat_ws(' · ', exp_money(e.amount), exp_category_label(e.category), e.merchant, case when e.pid is not null then 'PID ' || e.pid end),
    '/vendors?tab=expenses&exp=' || e.id, 'vendor_expense:' || e.id);
  if b is not null then perform exp_budget_alert(b); end if;
  return attend_expenses(p_token);
end $$;

create or replace function public.vendor_expense_board()
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare m0 date := date_trunc('month', (now() at time zone 'Asia/Kolkata'))::date; me text := exp_staff();
begin
  return jsonb_build_object(
    'today', (now() at time zone 'Asia/Kolkata')::date,
    'me', split_part(me, '@', 1),
    'properties', coalesce((select jsonb_agg(jsonb_build_object('pid', p.pid, 'name', p.name) order by p.name)
                              from properties p where p.deleted_at is null and p.pid is not null), '[]'),
    'expenses', coalesce((select jsonb_agg(exp_row(e) || jsonb_build_object(
          'name', v.full_name, 'trade', v.trade, 'avatar', v.avatar_path, 'upi', v.upi_id,
          -- same vendor, same amount, same day: probably the same bill twice
          'owners', (select to_jsonb(array(select split_part(o, '@', 1) from unnest(property_people(e.pid)) o))),
          'mine', (e.pid is not null and me = any(property_people(e.pid)))
                  or ((e.pid is null or cardinality(property_people(e.pid)) = 0) and me = any(leave_approvers())),
          'att', exp_attendance(e.vendor_id, e.pid, e.spent_on),
          -- the property's payment log: already linked, or a row that looks like it
          'payment', (select jsonb_build_object('id', p.id, 'pid', p.pid, 'amount', p.amount, 'paid_on', p.paid_on, 'payee', p.payee_name, 'description', p.description)
                        from property_payments p where p.id = e.payment_id),
          'payment_match', case when e.payment_id is null and e.pid is not null then
                 (select jsonb_build_object('id', p.id, 'amount', p.amount, 'paid_on', p.paid_on, 'payee', p.payee_name, 'description', p.description,
                                            'by', split_part(p.created_by, '@', 1))
                    from property_payments p
                   where p.pid = e.pid and p.amount = exp_counted(e)
                     and (p.paid_on is null or p.paid_on between e.spent_on - 3 and e.spent_on + 7)
                     and not exists (select 1 from vendor_expenses o where o.payment_id = p.id)
                   order by abs(coalesce(p.paid_on, e.spent_on) - e.spent_on) limit 1) end,
          'dup', (select 'EXP-' || d.ref from vendor_expenses d
                   where d.vendor_id = e.vendor_id and d.id <> e.id and d.amount = e.amount and d.spent_on = e.spent_on
                     and d.status not in ('rejected', 'cancelled') order by d.created_at limit 1))
          order by e.created_at desc)
        from vendor_expenses e join vendors v on v.id = e.vendor_id
       where e.status <> 'cancelled' and e.created_at > now() - interval '18 months'), '[]'),
    'budgets', coalesce((select jsonb_agg(exp_budget_state(b.id) || jsonb_build_object(
          'name', v.full_name, 'trade', v.trade, 'avatar', v.avatar_path, 'upi', v.upi_id,
          'topups', coalesce((select jsonb_agg(jsonb_build_object('id', t.id, 'amount', t.amount, 'paid_on', t.paid_on, 'method', t.method,
                                               'reference', t.reference, 'note', t.note, 'by', split_part(t.created_by, '@', 1)) order by t.created_at desc)
                                from vendor_budget_topups t where t.budget_id = b.id), '[]'))
          order by b.active desc, v.full_name)
        from vendor_budgets b join vendors v on v.id = b.vendor_id), '[]'),
    'vendors', coalesce((select jsonb_agg(jsonb_build_object('id', v.id, 'name', v.full_name, 'trade', v.trade,
                                          'has_budget', exists (select 1 from vendor_budgets b where b.vendor_id = v.id and b.active))
                                          order by v.full_name)
                           from vendors v where v.status = 'approved'), '[]'),
    'paid_this_month', coalesce((select sum(exp_counted(e)) from vendor_expenses e where e.status = 'paid' and e.paid_on >= m0), 0),
    'topups_this_month', coalesce((select sum(amount) from vendor_budget_topups where paid_on >= m0), 0));
end $$;

-- Correct what the vendor typed. Only before it is paid; the first edit keeps
-- a copy of what the vendor sent.
create or replace function public.vendor_expense_edit(p_id uuid, p_amount numeric, p_category text, p_spent_on date,
  p_pid text default null, p_merchant text default null, p_note text default null)
returns void
language plpgsql security definer set search_path = public as $$
declare me text := exp_staff(); e vendor_expenses; v_pid text := nullif(btrim(coalesce(p_pid, '')), '');
begin
  select * into e from vendor_expenses where id = p_id for update;
  if e.id is null then raise exception 'Expense not found'; end if;
  if e.status not in ('submitted', 'approved') then raise exception 'Only a bill that is not yet paid or rejected can be corrected'; end if;
  if e.payment_id is not null then raise exception 'This bill is already in a property''s payment log — remove it from there first'; end if;
  if p_amount is null or p_amount <= 0 then raise exception 'Enter the amount'; end if;
  if coalesce(p_category, '') not in ('travel', 'materials', 'tools', 'food', 'courier', 'other') then raise exception 'Choose what it was for'; end if;
  if p_spent_on is null or p_spent_on > (now() at time zone 'Asia/Kolkata')::date then raise exception 'Check the date'; end if;
  if v_pid is not null and not exists (select 1 from properties where pid = v_pid and deleted_at is null) then
    raise exception 'There is no property with PID %', v_pid;
  end if;
  update vendor_expenses set
    original = coalesce(original, jsonb_build_object('amount', amount, 'category', category, 'spent_on', spent_on, 'pid', pid, 'merchant', merchant, 'note', note)),
    amount = round(p_amount, 2),
    approved_amount = case when status = 'approved' then round(p_amount, 2) else approved_amount end,
    category = p_category, spent_on = p_spent_on, pid = v_pid,
    merchant = nullif(left(btrim(coalesce(p_merchant, '')), 80), ''),
    note = nullif(left(btrim(coalesce(p_note, '')), 400), ''),
    edited_by = me, edited_at = now()
  where id = p_id;
  if e.budget_id is not null then perform exp_budget_alert(e.budget_id); end if;
end $$;

-- Put a claim into its property's payment log. The page copies the bill files
-- into the property-bills bucket first and passes where they landed.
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
  v_kind := case when e.category in ('materials', 'tools') then 'Material' else 'Labour' end;
  v_trade := case when e.category in ('travel', 'courier') then 'Transport'
                  when e.category in ('food', 'other') then 'Misc'
                  else coalesce(nullif(v.trade, ''), 'Misc') end;

  insert into property_payments (pid, paid_on, payee_name, amount, material_cost, labour_cost, kind, trade, description, note, reference, source, created_by, no_bill)
  values (e.pid, e.spent_on, coalesce(e.merchant, v.full_name), amt,
          case when v_kind = 'Material' then amt end, case when v_kind = 'Labour' then amt end,
          v_kind, v_trade,
          concat_ws(' — ', exp_category_label(e.category), e.note),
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

-- "It is already there": tie the claim to an existing payment row, or untie it.
create or replace function public.vendor_expense_link_payment(p_id uuid, p_payment uuid)
returns void
language plpgsql security definer set search_path = public as $$
declare e vendor_expenses;
begin
  perform exp_staff();
  select * into e from vendor_expenses where id = p_id for update;
  if e.id is null then raise exception 'Expense not found'; end if;
  if p_payment is null then
    update vendor_expenses set payment_id = null where id = p_id;
    return;
  end if;
  if not exists (select 1 from property_payments where id = p_payment and pid = e.pid) then raise exception 'That payment is not on this property'; end if;
  if exists (select 1 from vendor_expenses where payment_id = p_payment and id <> p_id) then raise exception 'That payment already belongs to another bill'; end if;
  update vendor_expenses set payment_id = p_payment where id = p_id;
end $$;

revoke all on function public.exp_reviewers(text) from public, anon;
revoke all on function public.exp_attendance(uuid, text, date) from public, anon;
revoke all on function public.vendor_expense_edit(uuid, numeric, text, date, text, text, text) from public, anon;
revoke all on function public.vendor_expense_log_payment(uuid, jsonb) from public, anon;
revoke all on function public.vendor_expense_link_payment(uuid, uuid) from public, anon;
grant execute on function public.exp_reviewers(text) to authenticated;
grant execute on function public.exp_attendance(uuid, text, date) to authenticated;
grant execute on function public.vendor_expense_edit(uuid, numeric, text, date, text, text, text) to authenticated;
grant execute on function public.vendor_expense_log_payment(uuid, jsonb) to authenticated;
grant execute on function public.vendor_expense_link_payment(uuid, uuid) to authenticated;

commit;
