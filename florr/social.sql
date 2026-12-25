-- glorr 邮箱 / 好友 / 私聊(Supabase)
-- 在 Supabase SQL Editor 执行本文件。anon/publishable key 可放前端;RLS 负责隔离。

-- ---------- 邮件表(好友申请 / 私聊) ----------
create table if not exists public.glorr_mail (
  id bigint generated always as identity primary key,
  from_uid uuid not null references auth.users(id) on delete cascade,
  from_name text not null,
  to_uid uuid not null references auth.users(id) on delete cascade,
  to_name text not null,
  kind text not null default 'friend_req' check (kind in ('friend_req', 'chat')),
  body text not null default '',
  read boolean not null default false,
  created_at timestamptz not null default now()
);

alter table public.glorr_mail enable row level security;
grant select, insert, update, delete on public.glorr_mail to anon, authenticated;

drop policy if exists "mail select own" on public.glorr_mail;
create policy "mail select own" on public.glorr_mail for select
  to authenticated using (auth.uid() = from_uid or auth.uid() = to_uid);

drop policy if exists "mail insert self" on public.glorr_mail;
create policy "mail insert self" on public.glorr_mail for insert
  to authenticated with check (auth.uid() = from_uid);

drop policy if exists "mail update received" on public.glorr_mail;
create policy "mail update received" on public.glorr_mail for update
  to authenticated using (auth.uid() = to_uid) with check (auth.uid() = to_uid);

drop policy if exists "mail delete own" on public.glorr_mail;
create policy "mail delete own" on public.glorr_mail for delete
  to authenticated using (auth.uid() = from_uid or auth.uid() = to_uid);

create index if not exists glorr_mail_to_idx on public.glorr_mail (to_uid, read);
create index if not exists glorr_mail_from_idx on public.glorr_mail (from_uid);

-- ---------- 好友表(单向存储,查询时双向生效) ----------
create table if not exists public.glorr_friends (
  id bigint generated always as identity primary key,
  user_uid uuid not null references auth.users(id) on delete cascade,
  user_name text not null,
  friend_uid uuid not null references auth.users(id) on delete cascade,
  friend_name text not null,
  created_at timestamptz not null default now(),
  unique (user_uid, friend_uid)
);

alter table public.glorr_friends enable row level security;
grant select, insert, update, delete on public.glorr_friends to anon, authenticated;

drop policy if exists "friends select related" on public.glorr_friends;
create policy "friends select related" on public.glorr_friends for select
  to authenticated using (auth.uid() = user_uid or auth.uid() = friend_uid);

drop policy if exists "friends insert self" on public.glorr_friends;
create policy "friends insert self" on public.glorr_friends for insert
  to authenticated with check (auth.uid() = user_uid);

drop policy if exists "friends delete self" on public.glorr_friends;
create policy "friends delete self" on public.glorr_friends for delete
  to authenticated using (auth.uid() = user_uid or auth.uid() = friend_uid);
