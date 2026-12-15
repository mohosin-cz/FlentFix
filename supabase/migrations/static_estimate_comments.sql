-- Comments on standalone estimate pages (public/e/*.html) — 2026-12-15.
--
-- A standalone estimate is a fixed HTML file on the Pulse site, opened by link
-- with no sign-in. Its readers (the landlord) can leave a comment on any item;
-- Flent staff reply from the same page while signed into Pulse in that browser.
-- Everything goes through the estimate-comments edge function (service role):
-- the app can read these tables as staff, and nobody writes them directly.

create table if not exists public.static_estimate_pages (
  slug          text primary key check (slug ~ '^[a-z0-9-]{4,80}$'),
  title         text not null,
  comments_open boolean not null default true,
  created_at    timestamptz not null default now()
);

create table if not exists public.static_estimate_comments (
  id           bigserial primary key,
  page_slug    text not null references public.static_estimate_pages(slug) on delete cascade,
  item_key     text not null check (item_key ~ '^[a-z0-9-]{1,40}$'),
  author_name  text not null check (length(author_name) between 1 and 60),
  author_kind  text not null default 'guest' check (author_kind in ('guest', 'flent')),
  author_email text,                       -- only for Flent replies
  body         text not null check (length(body) between 1 and 1000),
  ip_hash      text,                       -- salted hash, for rate limiting only
  created_at   timestamptz not null default now(),
  hidden_at    timestamptz                 -- staff can hide spam
);
create index if not exists static_estimate_comments_page_idx on public.static_estimate_comments (page_slug, created_at);
create index if not exists static_estimate_comments_ip_idx   on public.static_estimate_comments (ip_hash, created_at);

alter table public.static_estimate_pages    enable row level security;
alter table public.static_estimate_comments enable row level security;
revoke all on public.static_estimate_pages, public.static_estimate_comments from public, anon;
revoke all on sequence public.static_estimate_comments_id_seq from public, anon, authenticated;
grant select on public.static_estimate_pages, public.static_estimate_comments to authenticated;

drop policy if exists "staff read" on public.static_estimate_pages;
create policy "staff read" on public.static_estimate_pages for select to authenticated using (public.pulse_is_staff());
drop policy if exists "staff read" on public.static_estimate_comments;
create policy "staff read" on public.static_estimate_comments for select to authenticated using (public.pulse_is_staff());

drop trigger if exists trg_viewer_read_only on public.static_estimate_pages;
create trigger trg_viewer_read_only before insert or update or delete on public.static_estimate_pages
  for each statement execute function public.pulse_block_viewer();
drop trigger if exists trg_viewer_read_only on public.static_estimate_comments;
create trigger trg_viewer_read_only before insert or update or delete on public.static_estimate_comments
  for each statement execute function public.pulse_block_viewer();

insert into public.static_estimate_pages (slug, title)
values ('3bhk-jhsbxwmlog', '3BHK repair estimate')
on conflict (slug) do nothing;
