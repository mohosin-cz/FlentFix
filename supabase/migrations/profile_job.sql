-- What someone does at Flent, so Home can open on the right dashboard (2026-12-14).
-- 'setup_ops' = setup ops associate: Home opens on the team-wide Setup ops
-- board instead of their own (often empty) desk. Null = no special view.
-- Separate from role (staff | viewer), which is about what they may change.

alter table public.profiles add column if not exists job text;
alter table public.profiles drop constraint if exists profiles_job_check;
alter table public.profiles add constraint profiles_job_check check (job is null or job in ('setup_ops'));

-- First setup ops associate: Ashish, onboarded 2026-12-14.
update public.profiles
   set status = 'approved', role = 'staff', job = 'setup_ops', full_name = coalesce(nullif(full_name, ''), 'Ashish')
 where lower(email) = 'ashish.s@flent.in';
