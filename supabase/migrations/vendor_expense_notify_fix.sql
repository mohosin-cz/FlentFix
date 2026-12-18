-- A vendor's claim must always reach the office.
-- notify_people() skips the "actor" (the signed-in staff email on the request).
-- The vendor portal can be opened in a browser that is also signed in to Pulse,
-- so the claim looked like the staff member's own action and was not notified.
-- Vendor-side events use notify_people_all(), which skips nobody.

create or replace function public.notify_people_all(p_emails text[], p_kind text, p_pid text, p_title text, p_body text, p_route text, p_dedupe text)
returns integer language plpgsql security definer set search_path to 'public' as $fn$
declare n int;
begin
  insert into notifications (user_email, kind, pid, title, body, route, dedupe_key)
  select distinct e, p_kind, p_pid, left(p_title, 200), left(nullif(p_body, ''), 400), p_route, p_dedupe
    from (select nullif(lower(btrim(x)), '') e from unnest(p_emails) x) t
   where e is not null and e like '%@%'
  on conflict (user_email, dedupe_key) do nothing;
  get diagnostics n = row_count;
  return n;
exception when others then
  return 0;   -- a notification must never be why a save fails
end $fn$;

revoke all on function public.notify_people_all(text[], text, text, text, text, text, text) from public, anon, authenticated;

-- point the two vendor-side senders at it (rewrites the live definitions in place)
do $$
declare r record; d text;
begin
  for r in select p.oid, proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname = 'public' and proname in ('attend_expense_submit', 'exp_budget_alert') loop
    d := pg_get_functiondef(r.oid);
    if d like '%notify_people(%' then
      execute replace(d, 'notify_people(', 'notify_people_all(');
    end if;
  end loop;
end $$;
