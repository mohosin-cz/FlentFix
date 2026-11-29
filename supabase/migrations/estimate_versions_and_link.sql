-- Estimate version history (save / view / restore, like a sheet's version
-- history) and a landlord link that staff can turn off.
--
-- Versions
--   estimate_versions gains kind ('sent' | 'saved' | 'restored'), label,
--   created_at and restored_from. A send is kind 'sent' (the default, so the
--   workbench's existing send path is unchanged). Staff can also save a
--   version without sending (estimate_save_version) and restore any version
--   (estimate_restore_version). Restoring never deletes history: it saves the
--   current state first ("Before restoring vN"), copies vN's lines back onto
--   the live lines, and saves the result ("Restored from vN").
--   Restore brings back each line's wording, prices, qty, cost type and
--   whether it is on the estimate (removed / excluded). Approve / reject
--   decisions stay as they are now; an approved line whose price changes goes
--   back to pending through the existing reprice trigger.
--   current_version keeps meaning "the newest version number"; the landlord
--   page's struck-through "was" price now reads the newest *sent* version,
--   so an internal save never changes what the landlord compares against.
--
-- Link
--   estimates.link_revoked_at / link_revoked_by. While set, estimate_actor
--   (view, approve, query) and estimate_unlock refuse anyone who is not Flent
--   staff, open landlord sessions are expired, item_lineage stops honouring
--   the token, and comms_context stops handing the link to message templates.
--   estimate_set_link turns it off or back on; both are logged as events.

begin;

-- ── Columns ──────────────────────────────────────────────────────────────────
alter table estimates
  add column if not exists link_revoked_at timestamptz,
  add column if not exists link_revoked_by text;

alter table estimate_versions
  add column if not exists kind          text not null default 'sent',
  add column if not exists label         text,
  add column if not exists created_at    timestamptz not null default now(),
  add column if not exists restored_from integer;

update estimate_versions set created_at = sent_at where sent_at is not null and created_at > sent_at;

alter table estimate_versions drop constraint if exists estimate_versions_kind_check;
alter table estimate_versions add constraint estimate_versions_kind_check
  check (kind in ('sent', 'saved', 'restored'));

-- ── sent_total follows sent versions only ────────────────────────────────────
create or replace function public.estimate_version_sent_total()
 returns trigger language plpgsql security definer set search_path to 'public'
as $function$
begin
  if new.kind = 'sent' then
    update estimates set sent_total = new.total where id = new.estimate_id;
  end if;
  return new;
end $function$;

-- ── Final estimates: the link can still be turned off / on ───────────────────
do $$
declare d text;
begin
  d := pg_get_functiondef('public.estimates_final_lock()'::regprocedure);
  if position('''link_revoked_at''' in d) = 0 then
    d := replace(d, '''first_viewed_at'',''updated_at''];', '''first_viewed_at'',''updated_at'',''link_revoked_at'',''link_revoked_by''];');
    if position('''link_revoked_at''' in d) = 0 then raise exception 'estimates_final_lock: free-column list not found'; end if;
    execute d;
  end if;
end $$;

-- ── Landlord access refuses a revoked link ───────────────────────────────────
create or replace function public.estimate_actor(p_token text, p_session uuid, OUT estimate_id uuid, OUT email text, OUT actor text)
 returns record language plpgsql security definer set search_path to 'public'
as $function$
begin
  select e.id into estimate_id from estimates e where e.share_token = p_token;
  if estimate_id is null then raise exception 'This estimate link is not valid'; end if;
  if is_flent_staff() then
    email := lower(auth.jwt() ->> 'email'); actor := 'flent'; return;
  end if;
  if exists (select 1 from estimates e where e.id = estimate_actor.estimate_id and e.link_revoked_at is not null) then
    raise exception 'This estimate link is not valid any more';
  end if;
  select s.email into email from estimate_access_sessions s
   where s.session = p_session and s.estimate_id = estimate_actor.estimate_id and s.expires_at > now();
  if email is null then raise exception 'locked' using errcode = '28000'; end if;
  update estimate_access_sessions set last_seen_at = now() where session = p_session;
  actor := 'landlord';
end
$function$;

create or replace function public.estimate_unlock(p_token text, p_email text, p_code text)
 returns jsonb language plpgsql security definer set search_path to 'public'
as $function$
declare
  v_est   uuid;
  v_code  text;
  v_email text := lower(btrim(coalesce(p_email, '')));
  v_fails int;
  v_sess  uuid;
begin
  select id into v_est from estimates where share_token = p_token;
  if v_est is null then raise exception 'This estimate link is not valid'; end if;
  if exists (select 1 from estimates where id = v_est and link_revoked_at is not null) then
    raise exception 'This estimate link is not valid any more';
  end if;
  if v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then raise exception 'Enter a valid email address'; end if;

  select count(*) into v_fails from estimate_access_attempts
   where estimate_id = v_est and not ok and at > now() - interval '15 minutes';
  if v_fails >= 8 then raise exception 'Too many wrong codes — try again in 15 minutes'; end if;

  select code into v_code from estimate_access_codes where estimate_id = v_est;
  if v_code is null or btrim(coalesce(p_code, '')) <> v_code then
    insert into estimate_access_attempts (estimate_id, email, ok) values (v_est, v_email, false);
    raise exception 'That code does not match this estimate';
  end if;

  insert into estimate_access_attempts (estimate_id, email, ok) values (v_est, v_email, true);
  insert into estimate_access_sessions (estimate_id, email) values (v_est, v_email) returning session into v_sess;
  return jsonb_build_object('session', v_sess, 'email', v_email);
end
$function$;

-- item_lineage: a revoked token no longer identifies a landlord
do $$
declare d text; n text;
begin
  d := pg_get_functiondef('public.item_lineage(text,uuid,text)'::regprocedure);
  if position('link_revoked_at' in d) = 0 then
    n := replace(d, 'e.share_token = p_token and e.pid = v_pid)', 'e.share_token = p_token and e.pid = v_pid and e.link_revoked_at is null)');
    if n = d then raise exception 'item_lineage: token check not found'; end if;
    execute n;
  end if;
end $$;

-- comms_context: no link for message templates while it is off
do $$
declare d text; n text;
begin
  d := pg_get_functiondef('public.comms_context(text)'::regprocedure);
  if position('link_revoked_at' in d) = 0 then
    n := replace(d, 'select e.id, e.status, e.share_token,', 'select e.id, e.status, case when e.link_revoked_at is null then e.share_token end as share_token,');
    if n = d then raise exception 'comms_context: estimate select not found'; end if;
    execute n;
  end if;
end $$;

-- estimate_view: "was" prices come from the newest SENT version
do $$
declare d text; n text;
begin
  d := pg_get_functiondef('public.estimate_view(text,uuid,boolean)'::regprocedure);
  if position('v.kind = ''sent''' in d) = 0 then
    n := regexp_replace(d,
      'if est\.current_version is not null then\s*select \* into ver from estimate_versions v where v\.estimate_id = est\.id and v\.version_number = est\.current_version;\s*end if;',
      'select * into ver from estimate_versions v where v.estimate_id = est.id and v.kind = ''sent'' order by v.version_number desc limit 1;');
    if n = d then raise exception 'estimate_view: version lookup not found'; end if;
    execute n;
  end if;
end $$;

-- ── Snapshot (internal) ──────────────────────────────────────────────────────
-- Saves the live lines as the next version. Same line set and total rule as
-- the workbench send: every line not removed; total leaves out excluded,
-- rejected and nil lines.
create or replace function public.estimate_snapshot(p_estimate_id uuid, p_kind text, p_label text, p_by text, p_restored_from integer default null)
 returns integer language plpgsql security definer set search_path to 'public'
as $function$
declare
  v_num   integer;
  v_total numeric;
  v_ver   uuid;
begin
  perform 1 from estimates where id = p_estimate_id for update;
  if not found then raise exception 'No such estimate'; end if;

  select coalesce(max(version_number), 0) + 1 into v_num from estimate_versions where estimate_id = p_estimate_id;
  select coalesce(sum((coalesce(material_cost,0) + coalesce(labour_cost,0)) * coalesce(qty,1)), 0) into v_total
    from estimate_items
   where estimate_id = p_estimate_id
     and coalesce(status,'pending') not in ('removed','excluded','rejected')
     and coalesce(cost_type,'priced') in ('priced','actuals');

  update estimate_versions set status = 'superseded' where estimate_id = p_estimate_id and status = 'active';

  insert into estimate_versions (estimate_id, version_number, total, status, created_by, kind, label, restored_from, sent_at)
  values (p_estimate_id, v_num, v_total, 'active', p_by, p_kind, nullif(btrim(coalesce(p_label,'')), ''), p_restored_from,
          case when p_kind = 'sent' then now() end)
  returning id into v_ver;

  insert into estimate_version_items (version_id, estimate_item_id, line_item_id, sort_order, area, item_name, trade,
         section_name, issue_description, material_description, material_cost, action, labour_description, labour_cost,
         qty, cost_type, status, warranty, item_class, rationale, item_kind, rate_card_ref)
  select v_ver, i.id, i.line_item_id, i.sort_order, i.area, i.item_name, i.trade,
         coalesce(i.section_name, ''), i.issue_description, i.material_description, i.material_cost, i.action, i.labour_description, i.labour_cost,
         i.qty, i.cost_type, i.status, i.warranty, i.item_class, i.rationale, i.item_kind, i.rate_card_ref
    from estimate_items i
   where i.estimate_id = p_estimate_id and coalesce(i.status,'pending') <> 'removed';

  update estimates set current_version = v_num where id = p_estimate_id;

  insert into estimate_events (estimate_id, event_type, actor, meta)
  values (p_estimate_id, 'version_' || p_kind, coalesce(p_by, 'system'),
          jsonb_build_object('version', v_num, 'label', p_label, 'total', v_total, 'restored_from', p_restored_from));
  return v_num;
end $function$;

revoke all on function public.estimate_snapshot(uuid, text, text, text, integer) from public, anon, authenticated;

-- ── Staff RPCs ───────────────────────────────────────────────────────────────
create or replace function public.estimate_save_version(p_estimate_id uuid, p_label text default null)
 returns integer language plpgsql security definer set search_path to 'public'
as $function$
declare me text := nullif(lower(coalesce(auth.jwt() ->> 'email', '')), '');
begin
  if not is_flent_staff() then raise exception 'Only Flent staff can save a version'; end if;
  if exists (select 1 from estimates where id = p_estimate_id and locked) then
    raise exception 'This estimate is marked final — it can no longer be changed';
  end if;
  return estimate_snapshot(p_estimate_id, 'saved', p_label, me);
end $function$;

create or replace function public.estimate_restore_version(p_version_id uuid)
 returns integer language plpgsql security definer set search_path to 'public'
as $function$
declare
  me    text := nullif(lower(coalesce(auth.jwt() ->> 'email', '')), '');
  v     estimate_versions%rowtype;
  est   estimates%rowtype;
  v_new integer;
begin
  if not is_flent_staff() then raise exception 'Only Flent staff can restore a version'; end if;
  select * into v from estimate_versions where id = p_version_id;
  if not found then raise exception 'No such version'; end if;
  select * into est from estimates where id = v.estimate_id for update;
  if est.locked then raise exception 'This estimate is marked final — it can no longer be changed'; end if;
  if not exists (select 1 from estimate_version_items where version_id = v.id) then
    raise exception 'v% has no saved lines to restore', v.version_number;
  end if;

  perform estimate_snapshot(est.id, 'saved', 'Before restoring v' || v.version_number, me);

  -- lines in the version: wording, prices and on/off state come back
  update estimate_items i set
    area                 = vi.area,
    item_name            = vi.item_name,
    trade                = vi.trade,
    section_name         = vi.section_name,
    issue_description    = vi.issue_description,
    material_description = vi.material_description,
    material_cost        = vi.material_cost,
    action               = vi.action,
    labour_description   = vi.labour_description,
    labour_cost          = vi.labour_cost,
    qty                  = vi.qty,
    cost_type            = vi.cost_type,
    warranty             = vi.warranty,
    sort_order           = vi.sort_order,
    status = case
      when coalesce(vi.status,'pending') in ('removed','excluded') then vi.status
      when coalesce(i.status,'pending')  in ('removed','excluded') then 'pending'
      else i.status end
  from estimate_version_items vi
  where vi.version_id = v.id and vi.estimate_item_id = i.id and i.estimate_id = est.id;

  -- lines added after the version: taken off (kept, marked removed)
  update estimate_items i set status = 'removed'
   where i.estimate_id = est.id and coalesce(i.status,'pending') <> 'removed'
     and not exists (select 1 from estimate_version_items vi where vi.version_id = v.id and vi.estimate_item_id = i.id);

  v_new := estimate_snapshot(est.id, 'restored', 'Restored from v' || v.version_number, me, v.version_number);
  perform estimate_refresh_status(est.id);
  return v_new;
end $function$;

create or replace function public.estimate_set_link(p_estimate_id uuid, p_open boolean)
 returns jsonb language plpgsql security definer set search_path to 'public'
as $function$
declare me text := nullif(lower(coalesce(auth.jwt() ->> 'email', '')), '');
begin
  if not is_flent_staff() then raise exception 'Only Flent staff can change the landlord link'; end if;
  perform estimate_link_apply(p_estimate_id, p_open, me);
  return jsonb_build_object('estimate_id', p_estimate_id, 'open', p_open);
end $function$;

create or replace function public.estimate_link_apply(p_estimate_id uuid, p_open boolean, p_by text)
 returns void language plpgsql security definer set search_path to 'public'
as $function$
begin
  if p_open then
    update estimates set link_revoked_at = null, link_revoked_by = null where id = p_estimate_id and link_revoked_at is not null;
    if found then
      insert into estimate_events (estimate_id, event_type, actor) values (p_estimate_id, 'link_reopened', coalesce(p_by, 'system'));
    end if;
  else
    update estimates set link_revoked_at = now(), link_revoked_by = p_by where id = p_estimate_id and link_revoked_at is null;
    if found then
      update estimate_access_sessions set expires_at = now() where estimate_id = p_estimate_id and expires_at > now();
      insert into estimate_events (estimate_id, event_type, actor) values (p_estimate_id, 'link_revoked', coalesce(p_by, 'system'));
    end if;
  end if;
end $function$;

revoke all on function public.estimate_link_apply(uuid, boolean, text) from public, anon, authenticated;
revoke all on function public.estimate_save_version(uuid, text) from public, anon;
revoke all on function public.estimate_restore_version(uuid) from public, anon;
revoke all on function public.estimate_set_link(uuid, boolean) from public, anon;
grant execute on function public.estimate_save_version(uuid, text) to authenticated;
grant execute on function public.estimate_restore_version(uuid) to authenticated;
grant execute on function public.estimate_set_link(uuid, boolean) to authenticated;

commit;
