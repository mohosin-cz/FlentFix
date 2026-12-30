-- The new invoicing process (30 Dec 2026).
--
-- 1. No GST on the invoice. GST is inside each estimate line price, so the
--    invoice total is the sum of its lines and nothing is added on top.
--    The 19 invoices already finalised with 18% keep what was issued; nothing
--    else can carry a rate again.
-- 2. Every invoice has a one-line description of the work, drafted from the
--    estimate and editable. Finalising fills it if nobody wrote one.
-- 3. A finalised invoice goes to the "Pulse invoice log" Google Sheet. The
--    sheet's own Apps Script (scripts/invoice-sheet-sync.gs) asks Pulse every
--    5 minutes for the invoices finalised under this process and writes one
--    row each, found again by invoice number so a change updates the row.
--    Invoices finalised before this date are not sent.

alter table public.landlord_invoices
  add column if not exists summary text,
  add column if not exists sheet_logged_at timestamptz;

alter table public.landlord_invoices alter column tax_rate set default 0;

-- Drafts were created with 18% by default. None has a total yet.
update public.landlord_invoices
   set tax_rate = 0, tax_amount = 0, total = coalesce(subtotal, 0)
 where status = 'draft' and coalesce(tax_rate, 0) <> 0;

-- ── 1. no new GST ────────────────────────────────────────────────────────────
-- A rate can stay what it was or go to zero. It cannot be set or raised, from
-- any client, including a browser tab still running the old page.
create or replace function public.landlord_invoice_no_new_gst()
returns trigger language plpgsql set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    if coalesce(new.tax_rate, 0) <> 0 then
      new.tax_rate := 0;
      new.tax_amount := 0;
      new.total := coalesce(new.subtotal, 0);
    end if;
  elsif coalesce(new.tax_rate, 0) <> 0 and coalesce(new.tax_rate, 0) <> coalesce(old.tax_rate, 0) then
    new.tax_rate := coalesce(old.tax_rate, 0);
    new.tax_amount := round(coalesce(new.subtotal, 0) * new.tax_rate / 100);
    new.total := coalesce(new.subtotal, 0) + new.tax_amount;
  end if;
  return new;
end $$;

drop trigger if exists trg_landlord_invoice_no_new_gst on public.landlord_invoices;
create trigger trg_landlord_invoice_no_new_gst
  before insert or update on public.landlord_invoices
  for each row execute function public.landlord_invoice_no_new_gst();

-- The save keeps its signature so an open tab on the old page still saves, but
-- p_tax_rate is no longer read: the rate is whatever the invoice already has,
-- which is zero for everything except the invoices issued with GST before this.
create or replace function public.landlord_invoice_save(
  p_invoice_id       uuid,
  p_landlord_name    text,
  p_property_address text,
  p_notes            text,
  p_tax_rate         numeric,
  p_status           text,
  p_items            jsonb
)
returns setof public.landlord_invoice_items
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_subtotal numeric;
  v_rate     numeric;
  v_tax      numeric;
begin
  select coalesce(round(sum(
           coalesce(nullif(i->>'qty', '')::numeric, 1) *
           coalesce(nullif(i->>'unit_price', '')::numeric, 0)
         )), 0)
    into v_subtotal
    from jsonb_array_elements(coalesce(p_items, '[]'::jsonb)) i;

  select coalesce(tax_rate, 0) into v_rate from public.landlord_invoices where id = p_invoice_id;
  if not found then
    raise exception 'No invoice with id %', p_invoice_id;
  end if;

  v_tax := round(v_subtotal * v_rate / 100);

  update public.landlord_invoices
     set landlord_name    = p_landlord_name,
         property_address = p_property_address,
         notes            = p_notes,
         status           = coalesce(p_status, 'draft'),
         subtotal         = v_subtotal,
         tax_amount       = v_tax,
         total            = v_subtotal + v_tax,
         updated_at       = now()
   where id = p_invoice_id;

  delete from public.landlord_invoice_items where invoice_id = p_invoice_id;

  return query
  insert into public.landlord_invoice_items
    (invoice_id, sl_no, description, category, qty, unit, unit_price, wo_item_id, estimate_item_id)
  select p_invoice_id,
         t.ord::int,
         coalesce(t.i->>'description', ''),
         coalesce(t.i->>'category', ''),
         coalesce(nullif(t.i->>'qty', '')::numeric, 1),
         coalesce(nullif(t.i->>'unit', ''), 'job'),
         coalesce(nullif(t.i->>'unit_price', '')::numeric, 0),
         nullif(t.i->>'wo_item_id', '')::uuid,
         nullif(t.i->>'estimate_item_id', '')::uuid
    from jsonb_array_elements(coalesce(p_items, '[]'::jsonb)) with ordinality as t(i, ord)
  returning *;
end $$;

-- ── 2. the one-line description ──────────────────────────────────────────────
-- The estimate this invoice bills: the one made from the same inspection, else
-- the property's latest.
create or replace function public.landlord_invoice_estimate(p_invoice_id uuid)
returns uuid language sql stable set search_path = public as $$
  select e.id
    from public.landlord_invoices li
    join public.estimates e on e.pid = li.pid
   where li.id = p_invoice_id
   order by (e.inspection_id is not distinct from li.inspection_id) desc, e.created_at desc
   limit 1
$$;

-- "Plumbing, woodwork and cleaning work: Deep cleaning, Kitchen sink tap,
--  AC service and 24 more items". Trades and items are ordered by value, read
-- from the approved estimate lines; an invoice with no estimate behind it is
-- described from its own lines instead.
create or replace function public.landlord_invoice_summary_draft(p_invoice_id uuid)
returns text language plpgsql stable set search_path = public as $$
declare
  v_est    uuid := public.landlord_invoice_estimate(p_invoice_id);
  v_trades text[];
  v_items  text[];
  v_count  int;
  v_head   text;
  v_tail   text;
begin
  with est as (
    select lower(coalesce(nullif(btrim(trade), ''), 'misc')) trade, btrim(item_name) item,
           (coalesce(material_cost, 0) + coalesce(labour_cost, 0)) * coalesce(nullif(qty, 0), 1) amt
      from public.estimate_items
     where estimate_id = v_est and status = 'approved' and btrim(coalesce(item_name, '')) <> ''
  ), src as (
    select * from est
    union all
    select lower(coalesce(nullif(btrim(category), ''), 'misc')), btrim(description),
           coalesce(qty, 1) * coalesce(unit_price, 0)
      from public.landlord_invoice_items
     where invoice_id = p_invoice_id and btrim(coalesce(description, '')) <> ''
       and not exists (select 1 from est)
  ), t as (
    select trade, sum(amt) total from src where trade <> 'misc' group by trade
  ), i as (
    select min(item) item, max(amt) top from src group by lower(item)
  )
  select (select array_agg(trade order by total desc, trade) from t),
         (select array_agg(item order by top desc, item) from i),
         (select count(*) from i)
    into v_trades, v_items, v_count;

  if coalesce(v_count, 0) = 0 then return ''; end if;

  v_trades := coalesce(v_trades, '{}');
  v_head := case
    when cardinality(v_trades) = 0 then 'Repair'
    when cardinality(v_trades) = 1 then v_trades[1]
    when cardinality(v_trades) = 2 then v_trades[1] || ' and ' || v_trades[2]
    when cardinality(v_trades) = 3 then v_trades[1] || ', ' || v_trades[2] || ' and ' || v_trades[3]
    when cardinality(v_trades) = 4 then v_trades[1] || ', ' || v_trades[2] || ', ' || v_trades[3] || ' and ' || v_trades[4]
    else v_trades[1] || ', ' || v_trades[2] || ', ' || v_trades[3] || ' and other'
  end;
  v_head := upper(left(v_head, 1)) || substr(v_head, 2) || ' work';

  v_tail := array_to_string(v_items[1:3], ', ');
  if v_count > 3 then
    v_tail := v_tail || ' and ' || (v_count - 3) || ' more ' || case when v_count - 3 = 1 then 'item' else 'items' end;
  end if;

  return regexp_replace(v_head || ': ' || v_tail, '\s+', ' ', 'g');
end $$;
revoke all on function public.landlord_invoice_summary_draft(uuid) from public, anon;
grant execute on function public.landlord_invoice_summary_draft(uuid) to authenticated;
revoke all on function public.landlord_invoice_estimate(uuid) from public, anon;
grant execute on function public.landlord_invoice_estimate(uuid) to authenticated;

-- Finalising without a description writes one, so no row reaches the sheet
-- with that column empty.
create or replace function public.landlord_invoice_fill_summary()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.status in ('sent', 'paid', 'overdue') and btrim(coalesce(new.summary, '')) = '' then
    new.summary := nullif(public.landlord_invoice_summary_draft(new.id), '');
  end if;
  return new;
end $$;
revoke all on function public.landlord_invoice_fill_summary() from public, anon, authenticated;

drop trigger if exists trg_landlord_invoice_fill_summary on public.landlord_invoices;
create trigger trg_landlord_invoice_fill_summary
  before update of status on public.landlord_invoices
  for each row execute function public.landlord_invoice_fill_summary();

-- ── 3. the sheet ─────────────────────────────────────────────────────────────
-- The script's key: api_clients, scope 'invoices:sheet'. Only the hash is kept.
create or replace function public.invoice_sheet_client(p_key text)
returns uuid
language plpgsql
security definer
set search_path to 'public', 'extensions'
as $$
declare c uuid;
begin
  select id into c from public.api_clients
   where key_hash = encode(extensions.digest(coalesce(p_key, ''), 'sha256'), 'hex')
     and active and revoked_at is null and 'invoices:sheet' = any(scopes);
  if c is null then raise exception 'Not allowed'; end if;
  update public.api_clients set last_used_at = now() where id = c;
  return c;
end $$;
revoke all on function public.invoice_sheet_client(text) from public, anon, authenticated;

-- Every invoice that is final now and was finalised on or after 30 Dec 2026
-- (IST), with lines. The whole set every time: the script finds each row by
-- invoice number, so a run that was missed is made up by the next one.
create or replace function public.invoice_sheet_feed(p_key text)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'extensions'
as $$
begin
  perform public.invoice_sheet_client(p_key);
  return coalesce((
    select jsonb_agg(jsonb_build_object(
             'invoice_number',   li.invoice_number,
             'pid',              li.pid,
             'property',         coalesce(p.name, ''),
             'estimate_created', to_char(e.created_at at time zone 'Asia/Kolkata', 'YYYY-MM-DD'),
             'estimate_amount',  e.amount,
             'description',      regexp_replace(coalesce(li.summary, ''), '\s+', ' ', 'g'),
             'invoice_amount',   li.total,
             'invoice_date',     to_char(li.finalised_at at time zone 'Asia/Kolkata', 'YYYY-MM-DD')
           ) order by li.finalised_at, li.invoice_number)
      from public.landlord_invoices li
      left join public.properties p on p.pid = li.pid
      left join lateral (
        select es.created_at,
               (select round(coalesce(sum((coalesce(ei.material_cost, 0) + coalesce(ei.labour_cost, 0)) * coalesce(nullif(ei.qty, 0), 1)), 0))
                  from public.estimate_items ei
                 where ei.estimate_id = es.id and ei.status = 'approved') as amount
          from public.estimates es
         where es.id = public.landlord_invoice_estimate(li.id)
      ) e on true
     where li.status in ('sent', 'paid', 'overdue')
       and li.finalised_at >= timestamptz '2026-12-30 00:00:00+05:30'
       and not li.finalised_estimated
       and exists (select 1 from public.landlord_invoice_items ii where ii.invoice_id = li.id)
  ), '[]'::jsonb);
end $$;
revoke all on function public.invoice_sheet_feed(text) from public, authenticated;
grant execute on function public.invoice_sheet_feed(text) to anon;

-- The script reports the invoice numbers it wrote; the first time is kept, so
-- the invoice page can say the row is in the sheet.
create or replace function public.invoice_sheet_ack(p_key text, p_numbers jsonb)
returns int
language plpgsql
security definer
set search_path to 'public', 'extensions'
as $$
declare n int;
begin
  perform public.invoice_sheet_client(p_key);
  update public.landlord_invoices
     set sheet_logged_at = now()
   where sheet_logged_at is null
     and invoice_number in (select jsonb_array_elements_text(coalesce(p_numbers, '[]'::jsonb)));
  get diagnostics n = row_count;
  return n;
end $$;
revoke all on function public.invoice_sheet_ack(text, jsonb) from public, authenticated;
grant execute on function public.invoice_sheet_ack(text, jsonb) to anon;

-- Reopening takes it out of the feed; the "in the sheet" stamp goes with it so
-- the page doesn't claim a row that is now out of date. The sheet row itself
-- stays and is updated when the invoice is final again.
create or replace function public.landlord_invoice_sheet_reset()
returns trigger language plpgsql set search_path = public as $$
begin
  if new.status = 'draft' and old.status <> 'draft' then new.sheet_logged_at := null; end if;
  return new;
end $$;

drop trigger if exists trg_landlord_invoice_sheet_reset on public.landlord_invoices;
create trigger trg_landlord_invoice_sheet_reset
  before update of status on public.landlord_invoices
  for each row execute function public.landlord_invoice_sheet_reset();
