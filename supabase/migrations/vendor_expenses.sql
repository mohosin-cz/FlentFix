-- Vendor expenses: reimbursements and running budgets (2026-12-17).
--
-- Two ways a vendor spends money on Flent's behalf:
--
--   own pocket  The vendor paid. They raise a claim in /attend with the bill,
--               the property and what it was for. Someone in Pulse verifies it
--               (approve, approve a different amount, or reject with a reason),
--               then pays it and records the payment. submitted → approved →
--               paid.
--
--   budget      The vendor was handed money up front for a purpose (travel,
--               say ₹5,000). Every time they spend from it they file the bill
--               against the budget; the amount comes off what is left. When it
--               runs out the office tops it back up and the cycle starts again.
--               A budget bill is only verified, never paid: the money already
--               moved when the budget was funded. submitted → approved.
--
-- What is left in a budget = everything paid into it − every bill filed
-- against it that has not been rejected or cancelled. A bill counts the moment
-- it is filed, so the vendor sees their balance move straight away; rejecting
-- it puts the money back. A bill bigger than what is left takes the balance
-- below zero, which simply means Flent owes the vendor the difference, and the
-- next top-up covers it.
--
-- Vendors are anonymous (token RPCs, like leave). Staff writes go through
-- RPCs; the tables are read-only to the signed-in app.

begin;

create table if not exists public.vendor_budgets (
  id            uuid primary key default gen_random_uuid(),
  vendor_id     uuid not null references public.vendors(id) on delete cascade,
  purpose       text not null default 'Travel',
  limit_amount  numeric not null check (limit_amount > 0),
  active        boolean not null default true,
  created_by    text,
  created_at    timestamptz not null default now(),
  closed_at     timestamptz,
  closed_by     text,
  close_note    text
);
-- one running budget per vendor
create unique index if not exists vendor_budgets_one_active on public.vendor_budgets (vendor_id) where active;

create table if not exists public.vendor_budget_topups (
  id          uuid primary key default gen_random_uuid(),
  budget_id   uuid not null references public.vendor_budgets(id) on delete cascade,
  amount      numeric not null check (amount > 0),
  paid_on     date not null,
  method      text not null default 'upi' check (method in ('upi', 'bank', 'cash', 'other')),
  reference   text,
  note        text,
  created_by  text,
  created_at  timestamptz not null default now()
);
create index if not exists vendor_budget_topups_budget_idx on public.vendor_budget_topups (budget_id, created_at);

create table if not exists public.vendor_expenses (
  id              uuid primary key default gen_random_uuid(),
  ref             bigserial,
  vendor_id       uuid not null references public.vendors(id) on delete cascade,
  source          text not null default 'own' check (source in ('own', 'budget')),
  budget_id       uuid references public.vendor_budgets(id) on delete set null,
  category        text not null default 'travel' check (category in ('travel', 'materials', 'tools', 'food', 'courier', 'other')),
  amount          numeric not null check (amount > 0),
  approved_amount numeric check (approved_amount is null or approved_amount > 0),
  spent_on        date not null,
  pid             text,
  merchant        text,
  note            text,
  doc_paths       text[] not null default '{}',
  status          text not null default 'submitted' check (status in ('submitted', 'approved', 'rejected', 'paid', 'cancelled')),
  reviewed_by     text,
  reviewed_at     timestamptz,
  review_note     text,
  paid_on         date,
  paid_method     text check (paid_method is null or paid_method in ('upi', 'bank', 'cash', 'other')),
  paid_reference  text,
  paid_by         text,
  paid_at         timestamptz,
  created_at      timestamptz not null default now(),
  check (source = 'own' or budget_id is not null)
);
create index if not exists vendor_expenses_vendor_idx on public.vendor_expenses (vendor_id, created_at desc);
create index if not exists vendor_expenses_status_idx on public.vendor_expenses (status);
create index if not exists vendor_expenses_budget_idx on public.vendor_expenses (budget_id) where budget_id is not null;

alter table public.vendor_budgets       enable row level security;
alter table public.vendor_budget_topups enable row level security;
alter table public.vendor_expenses      enable row level security;
do $$
declare t text;
begin
  foreach t in array array['vendor_budgets', 'vendor_budget_topups', 'vendor_expenses'] loop
    execute format('drop policy if exists "staff read" on public.%I', t);
    execute format('create policy "staff read" on public.%I for select to authenticated using (true)', t);
    execute format('drop trigger if exists trg_viewer_read_only on public.%I', t);
    execute format('create trigger trg_viewer_read_only before insert or update or delete on public.%I for each statement execute function public.pulse_block_viewer()', t);
  end loop;
end $$;

-- ── helpers ────────────────────────────────────────────────────────────────
create or replace function public.exp_staff() returns text
language plpgsql stable set search_path = public as $$
declare me text := lower(coalesce(auth.jwt() ->> 'email', ''));
begin
  if me = '' then raise exception 'Sign in first'; end if;
  return me;
end $$;

create or replace function public.exp_money(n numeric) returns text
language sql immutable as $$ select '₹' || to_char(round(coalesce(n, 0)), 'FM99,99,99,990') $$;

create or replace function public.exp_category_label(c text) returns text
language sql immutable as $$
  select case c when 'travel' then 'Travel' when 'materials' then 'Materials' when 'tools' then 'Tools'
                when 'food' then 'Food' when 'courier' then 'Courier' else 'Other' end
$$;

-- What a bill counts for: the verified amount once there is one.
create or replace function public.exp_counted(e public.vendor_expenses) returns numeric
language sql immutable as $$ select coalesce(e.approved_amount, e.amount) $$;

-- Where a budget stands.
create or replace function public.exp_budget_state(p_budget uuid)
returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'id', b.id, 'vendor_id', b.vendor_id, 'purpose', b.purpose, 'limit', b.limit_amount, 'active', b.active,
    'created_at', b.created_at, 'closed_at', b.closed_at, 'close_note', b.close_note,
    'funded', t.funded, 'cycle', t.n,
    'spent', s.spent, 'pending', s.pending,
    'balance', t.funded - s.spent,
    -- this cycle: what has been used since the last top-up brought it back up
    'used', greatest(b.limit_amount - (t.funded - s.spent), 0),
    'last_topup', t.last)
  from vendor_budgets b,
  lateral (select coalesce(sum(amount), 0) funded, count(*) n,
                  (select jsonb_build_object('amount', x.amount, 'paid_on', x.paid_on, 'method', x.method, 'reference', x.reference)
                     from vendor_budget_topups x where x.budget_id = b.id order by x.created_at desc limit 1) last
             from vendor_budget_topups where budget_id = b.id) t,
  lateral (select coalesce(sum(exp_counted(e)) filter (where e.status in ('submitted', 'approved')), 0) spent,
                  coalesce(sum(e.amount) filter (where e.status = 'submitted'), 0) pending
             from vendor_expenses e where e.budget_id = b.id and e.source = 'budget') s
  where b.id = p_budget
$$;

-- Tell the office a budget is running low or has run out — once per cycle.
create or replace function public.exp_budget_alert(p_budget uuid)
returns void
language plpgsql security definer set search_path = public as $$
declare s jsonb; nm text; bal numeric; lim numeric;
begin
  s := exp_budget_state(p_budget);
  if s is null or not (s->>'active')::boolean then return; end if;
  bal := (s->>'balance')::numeric; lim := (s->>'limit')::numeric;
  select full_name into nm from vendors where id = (s->>'vendor_id')::uuid;
  if bal <= 0 then
    perform notify_people(leave_approvers(), 'vendor_expense', null,
      (s->>'purpose') || ' budget used up: ' || coalesce(nm, 'a vendor'),
      case when bal < 0 then exp_money(-bal) || ' over. ' else '' end || 'Top up ' || exp_money(lim - bal) || ' to restart the ' || exp_money(lim) || ' budget.',
      '/vendors?tab=expenses&view=budgets', 'vendor_budget:' || p_budget || ':' || (s->>'cycle') || ':out');
  elsif bal <= lim * 0.2 then
    perform notify_people(leave_approvers(), 'vendor_expense', null,
      (s->>'purpose') || ' budget running low: ' || coalesce(nm, 'a vendor'),
      exp_money(bal) || ' left of ' || exp_money(lim) || '.',
      '/vendors?tab=expenses&view=budgets', 'vendor_budget:' || p_budget || ':' || (s->>'cycle') || ':low');
  end if;
exception when others then
  null;   -- an alert must never be why a bill fails to save
end $$;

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
    'paid_by', split_part(e.paid_by, '@', 1), 'created_at', e.created_at)
$$;

-- ── the vendor's side (/attend) ────────────────────────────────────────────
create or replace function public.attend_expenses(p_token text)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare v uuid := attend_leave_session(p_token); b uuid;
begin
  select id into b from vendor_budgets where vendor_id = v and active;
  return jsonb_build_object(
    'today', (now() at time zone 'Asia/Kolkata')::date,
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
  perform notify_people(leave_approvers(), 'vendor_expense', e.pid,
    case when e.source = 'budget' then 'Budget bill to verify: ' else 'Expense claim: ' end || coalesce(nm, 'a vendor'),
    concat_ws(' · ', exp_money(e.amount), exp_category_label(e.category), e.merchant, case when e.pid is not null then 'PID ' || e.pid end),
    '/vendors?tab=expenses&exp=' || e.id, 'vendor_expense:' || e.id);
  if b is not null then perform exp_budget_alert(b); end if;
  return attend_expenses(p_token);
end $$;

-- A vendor can take back a claim nobody has looked at yet.
create or replace function public.attend_expense_cancel(p_token text, p_id uuid)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare v uuid := attend_leave_session(p_token);
begin
  update vendor_expenses set status = 'cancelled' where id = p_id and vendor_id = v and status = 'submitted';
  if not found then raise exception 'The office has already looked at this one'; end if;
  return attend_expenses(p_token);
end $$;

-- ── the office's side ──────────────────────────────────────────────────────
create or replace function public.vendor_expense_board()
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare m0 date := date_trunc('month', (now() at time zone 'Asia/Kolkata'))::date;
begin
  perform exp_staff();
  return jsonb_build_object(
    'today', (now() at time zone 'Asia/Kolkata')::date,
    'expenses', coalesce((select jsonb_agg(exp_row(e) || jsonb_build_object(
          'name', v.full_name, 'trade', v.trade, 'avatar', v.avatar_path, 'upi', v.upi_id,
          -- same vendor, same amount, same day: probably the same bill twice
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

-- Verify a bill: approve it (optionally for a different amount) or reject it.
create or replace function public.vendor_expense_review(p_id uuid, p_ok boolean, p_amount numeric default null, p_note text default null)
returns void
language plpgsql security definer set search_path = public as $$
declare me text := exp_staff(); e vendor_expenses; amt numeric; v_note text := nullif(btrim(coalesce(p_note, '')), '');
begin
  select * into e from vendor_expenses where id = p_id for update;
  if e.id is null then raise exception 'Expense not found'; end if;
  if e.status <> 'submitted' then raise exception 'This one has already been decided'; end if;

  if p_ok then
    amt := round(coalesce(p_amount, e.amount), 2);
    if amt <= 0 then raise exception 'Enter the amount to approve'; end if;
    if amt <> e.amount and v_note is null then raise exception 'Say why the amount is different from the claim'; end if;
    update vendor_expenses set status = 'approved', approved_amount = amt, reviewed_by = me, reviewed_at = now(), review_note = v_note where id = p_id;
    perform vendor_push_enqueue(e.vendor_id, 'expense_decided',
      case when e.source = 'budget' then 'Bill accepted' else 'Claim approved' end || ' · ' || exp_money(amt),
      concat_ws(' · ', 'EXP-' || e.ref, exp_category_label(e.category),
                case when amt <> e.amount then 'you claimed ' || exp_money(e.amount) end,
                case when e.source = 'own' then 'payment will follow' end),
      '/attend?tab=claims', 'exp-' || e.id, e.id);
  else
    if v_note is null then raise exception 'Say why it is being rejected — the vendor will see it'; end if;
    update vendor_expenses set status = 'rejected', approved_amount = null, reviewed_by = me, reviewed_at = now(), review_note = v_note where id = p_id;
    perform vendor_push_enqueue(e.vendor_id, 'expense_decided',
      case when e.source = 'budget' then 'Bill not accepted' else 'Claim rejected' end || ' · ' || exp_money(e.amount),
      'EXP-' || e.ref || ' — ' || v_note, '/attend?tab=claims', 'exp-' || e.id, e.id);
  end if;
  update notifications set read_at = coalesce(read_at, now()) where dedupe_key = 'vendor_expense:' || p_id;
end $$;

-- Put a decided (but unpaid) bill back in the queue.
create or replace function public.vendor_expense_reopen(p_id uuid)
returns void
language plpgsql security definer set search_path = public as $$
declare e vendor_expenses;
begin
  perform exp_staff();
  select * into e from vendor_expenses where id = p_id for update;
  if e.id is null then raise exception 'Expense not found'; end if;
  if e.status not in ('approved', 'rejected') then raise exception 'Only an approved or rejected bill can be reopened'; end if;
  if e.source = 'budget' and e.budget_id is not null and not exists (select 1 from vendor_budgets where id = e.budget_id and active) then
    raise exception 'That budget is closed';
  end if;
  update vendor_expenses set status = 'submitted', approved_amount = null, reviewed_by = null, reviewed_at = null, review_note = null where id = p_id;
end $$;

-- Pay approved claims (one or many — one payment per vendor is the usual case).
create or replace function public.vendor_expense_pay(p_ids uuid[], p_paid_on date, p_method text default 'upi', p_reference text default null)
returns int
language plpgsql security definer set search_path = public as $$
declare me text := exp_staff(); n int; r record;
begin
  if p_ids is null or cardinality(p_ids) = 0 then raise exception 'Pick what is being paid'; end if;
  if p_paid_on is null then raise exception 'When was it paid?'; end if;
  if p_paid_on > (now() at time zone 'Asia/Kolkata')::date then raise exception 'The payment date cannot be in the future'; end if;
  if coalesce(p_method, '') not in ('upi', 'bank', 'cash', 'other') then raise exception 'Choose how it was paid'; end if;
  if exists (select 1 from vendor_expenses where id = any(p_ids) and (status <> 'approved' or source <> 'own')) then
    raise exception 'Only approved claims paid by the vendor can be paid out';
  end if;
  update vendor_expenses set status = 'paid', paid_on = p_paid_on, paid_method = p_method,
         paid_reference = nullif(btrim(coalesce(p_reference, '')), ''), paid_by = me, paid_at = now()
   where id = any(p_ids) and status = 'approved' and source = 'own';
  get diagnostics n = row_count;
  for r in select vendor_id, sum(exp_counted(e)) amt, count(*) c, min(e.id::text)::uuid first_id
             from vendor_expenses e where e.id = any(p_ids) group by vendor_id loop
    perform vendor_push_enqueue(r.vendor_id, 'expense_paid', 'Reimbursement paid · ' || exp_money(r.amt),
      concat_ws(' · ', r.c || case when r.c = 1 then ' claim' else ' claims' end, upper(p_method), to_char(p_paid_on, 'FMDD Mon')),
      '/attend?tab=claims', 'exp-paid-' || r.first_id, r.first_id);
  end loop;
  return n;
end $$;

-- Give a vendor a budget. Opening it records the first payment of the full amount.
create or replace function public.vendor_budget_open(p_vendor uuid, p_limit numeric, p_purpose text default 'Travel',
  p_paid_on date default null, p_method text default 'upi', p_reference text default null)
returns uuid
language plpgsql security definer set search_path = public as $$
declare me text := exp_staff(); b uuid; v_purpose text := coalesce(nullif(left(btrim(coalesce(p_purpose, '')), 40), ''), 'Travel');
begin
  if not exists (select 1 from vendors where id = p_vendor and status = 'approved') then raise exception 'Pick a vendor'; end if;
  if p_limit is null or p_limit <= 0 then raise exception 'Enter the budget amount'; end if;
  if exists (select 1 from vendor_budgets where vendor_id = p_vendor and active) then raise exception 'This vendor already has a running budget — change or close that one'; end if;
  if coalesce(p_method, '') not in ('upi', 'bank', 'cash', 'other') then raise exception 'Choose how it was paid'; end if;
  insert into vendor_budgets (vendor_id, purpose, limit_amount, created_by) values (p_vendor, v_purpose, round(p_limit, 2), me) returning id into b;
  insert into vendor_budget_topups (budget_id, amount, paid_on, method, reference, note, created_by)
  values (b, round(p_limit, 2), coalesce(p_paid_on, (now() at time zone 'Asia/Kolkata')::date), p_method,
          nullif(btrim(coalesce(p_reference, '')), ''), 'Budget opened', me);
  perform vendor_push_enqueue(p_vendor, 'budget_topup', v_purpose || ' budget · ' || exp_money(p_limit),
    'File each bill under Claims as you spend it.', '/attend?tab=claims', 'budget-' || b, b);
  return b;
end $$;

-- Top a budget back up. With no amount, it restores the budget to its full limit.
create or replace function public.vendor_budget_topup(p_budget uuid, p_amount numeric default null, p_paid_on date default null,
  p_method text default 'upi', p_reference text default null, p_note text default null)
returns numeric
language plpgsql security definer set search_path = public as $$
declare me text := exp_staff(); b vendor_budgets; s jsonb; amt numeric;
begin
  select * into b from vendor_budgets where id = p_budget for update;
  if b.id is null or not b.active then raise exception 'That budget is not running'; end if;
  if coalesce(p_method, '') not in ('upi', 'bank', 'cash', 'other') then raise exception 'Choose how it was paid'; end if;
  s := exp_budget_state(p_budget);
  amt := round(coalesce(p_amount, b.limit_amount - (s->>'balance')::numeric), 2);
  if amt <= 0 then raise exception 'The budget is already full'; end if;
  insert into vendor_budget_topups (budget_id, amount, paid_on, method, reference, note, created_by)
  values (p_budget, amt, coalesce(p_paid_on, (now() at time zone 'Asia/Kolkata')::date), p_method,
          nullif(btrim(coalesce(p_reference, '')), ''), nullif(btrim(coalesce(p_note, '')), ''), me);
  s := exp_budget_state(p_budget);
  perform vendor_push_enqueue(b.vendor_id, 'budget_topup', b.purpose || ' budget topped up · ' || exp_money(amt),
    exp_money((s->>'balance')::numeric) || ' available now.', '/attend?tab=claims', 'budget-' || p_budget || '-' || (s->>'cycle'), p_budget);
  return amt;
end $$;

create or replace function public.vendor_budget_update(p_budget uuid, p_limit numeric, p_purpose text default null)
returns void
language plpgsql security definer set search_path = public as $$
begin
  perform exp_staff();
  if p_limit is null or p_limit <= 0 then raise exception 'Enter the budget amount'; end if;
  update vendor_budgets set limit_amount = round(p_limit, 2),
         purpose = coalesce(nullif(left(btrim(coalesce(p_purpose, '')), 40), ''), purpose)
   where id = p_budget and active;
  if not found then raise exception 'That budget is not running'; end if;
end $$;

-- Stop a budget. Bills still waiting must be decided first, so the closing
-- balance (money the vendor still holds, or is owed) is a settled number.
create or replace function public.vendor_budget_close(p_budget uuid, p_note text default null)
returns numeric
language plpgsql security definer set search_path = public as $$
declare me text := exp_staff(); s jsonb;
begin
  if exists (select 1 from vendor_expenses where budget_id = p_budget and source = 'budget' and status = 'submitted') then
    raise exception 'Verify the bills still waiting on this budget first';
  end if;
  s := exp_budget_state(p_budget);
  update vendor_budgets set active = false, closed_at = now(), closed_by = me,
         close_note = concat_ws(' · ', 'Closing balance ' || exp_money((s->>'balance')::numeric), nullif(btrim(coalesce(p_note, '')), ''))
   where id = p_budget and active;
  if not found then raise exception 'That budget is not running'; end if;
  return (s->>'balance')::numeric;
end $$;

-- ── the bell: expenses sit with work orders & vendors ──────────────────────
create or replace function public.notification_category(p_kind text)
returns text
language sql immutable as $$
  select case
    when p_kind in ('landlord_approved', 'landlord_queried', 'estimate_decided', 'estimate_unopened', 'estimate_comment') then 'estimates'
    when p_kind in ('vendor_completed', 'disputed_twice', 'execution_tomorrow', 'vendor_leave', 'vendor_expense') then 'work'
    when p_kind in ('setup_tomorrow', 'handover_tomorrow', 'setup_update') then 'setups'
    when p_kind in ('property_assigned', 'property_update', 'pid_no_inspection', 'hg_new_pid') then 'properties'
    when p_kind = 'utility_update' then 'utilities'
    when p_kind like 'exploratory%' then 'exploratory'
    when p_kind like 'meeting%' then 'meetings'
    when p_kind like 'task%' then 'tasks'
    when p_kind = 'push_test' then 'test'
    else 'other'
  end
$$;

-- ── vendor notifications: three new kinds, each with its own on/off switch ──
alter table public.vendor_push_outbox drop constraint if exists vendor_push_outbox_kind_check;
alter table public.vendor_push_outbox add constraint vendor_push_outbox_kind_check
  check (kind in ('wo_assigned', 'wo_sent_back', 'leave_decided', 'payslip_ready', 'expense_decided', 'expense_paid', 'budget_topup', 'test', 'custom'));
alter table public.vendor_push_settings drop constraint if exists vendor_push_settings_kind_check;
alter table public.vendor_push_settings add constraint vendor_push_settings_kind_check
  check (kind in ('wo_assigned', 'wo_sent_back', 'leave_decided', 'payslip_ready', 'expense_decided', 'expense_paid', 'budget_topup'));
insert into public.vendor_push_settings (kind, enabled) values ('expense_decided', true), ('expense_paid', true), ('budget_topup', true)
on conflict (kind) do nothing;

-- ── grants ─────────────────────────────────────────────────────────────────
revoke all on function public.exp_budget_alert(uuid) from public, anon, authenticated;
revoke all on function public.exp_budget_state(uuid) from public, anon;
revoke all on function public.exp_row(public.vendor_expenses) from public, anon;
revoke all on function public.vendor_expense_board() from public, anon;
revoke all on function public.vendor_expense_review(uuid, boolean, numeric, text) from public, anon;
revoke all on function public.vendor_expense_reopen(uuid) from public, anon;
revoke all on function public.vendor_expense_pay(uuid[], date, text, text) from public, anon;
revoke all on function public.vendor_budget_open(uuid, numeric, text, date, text, text) from public, anon;
revoke all on function public.vendor_budget_topup(uuid, numeric, date, text, text, text) from public, anon;
revoke all on function public.vendor_budget_update(uuid, numeric, text) from public, anon;
revoke all on function public.vendor_budget_close(uuid, text) from public, anon;
grant execute on function public.exp_budget_state(uuid) to authenticated;
grant execute on function public.exp_row(public.vendor_expenses) to authenticated;
grant execute on function public.vendor_expense_board() to authenticated;
grant execute on function public.vendor_expense_review(uuid, boolean, numeric, text) to authenticated;
grant execute on function public.vendor_expense_reopen(uuid) to authenticated;
grant execute on function public.vendor_expense_pay(uuid[], date, text, text) to authenticated;
grant execute on function public.vendor_budget_open(uuid, numeric, text, date, text, text) to authenticated;
grant execute on function public.vendor_budget_topup(uuid, numeric, date, text, text, text) to authenticated;
grant execute on function public.vendor_budget_update(uuid, numeric, text) to authenticated;
grant execute on function public.vendor_budget_close(uuid, text) to authenticated;
grant execute on function public.attend_expenses(text) to anon, authenticated;
grant execute on function public.attend_expense_submit(text, text, text, numeric, date, text, text, text, text[]) to anon, authenticated;
grant execute on function public.attend_expense_cancel(text, uuid) to anon, authenticated;

commit;
