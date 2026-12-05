-- glorr 云端账户与排行榜(Supabase)
-- 在 Supabase SQL Editor 执行;anon key 可公开放在前端,RLS 负责隔离写入。

create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  display_name text not null unique,
  level integer not null default 1,
  total_xp bigint not null default 0,
  play_seconds bigint not null default 0,
  kills integer not null default 0,
  updated_at timestamptz not null default now()
);

alter table public.profiles enable row level security;

-- Data API 需要显式授予表权限;仅建 RLS 策略不够(否则 anon 读取会报 42501)。
grant select, insert, update, delete on public.profiles to anon, authenticated;

drop policy if exists "profiles are readable" on public.profiles;
create policy "profiles are readable"
  on public.profiles for select
  to anon, authenticated
  using (true);

drop policy if exists "users insert own profile" on public.profiles;
create policy "users insert own profile"
  on public.profiles for insert
  to authenticated
  with check (auth.uid() = id);

drop policy if exists "users update own profile" on public.profiles;
create policy "users update own profile"
  on public.profiles for update
  to authenticated
  using (auth.uid() = id)
  with check (auth.uid() = id);

-- 管理员:仅这两个 Supabase 用户可以修改/删除任意玩家战绩
-- uid 对应 midapple2022@outlook.com 与 opmax@gmail.com
drop policy if exists "admins update any profile" on public.profiles;
create policy "admins update any profile"
  on public.profiles for update
  to authenticated
  using (auth.uid() in ('c0151cb9-a7e5-44ed-9480-06d519b72a2a', '12f8e9bd-8fde-42a2-b819-4a713c08af35'))
  with check (auth.uid() in ('c0151cb9-a7e5-44ed-9480-06d519b72a2a', '12f8e9bd-8fde-42a2-b819-4a713c08af35'));

drop policy if exists "admins delete any profile" on public.profiles;
create policy "admins delete any profile"
  on public.profiles for delete
  to authenticated
  using (auth.uid() in ('c0151cb9-a7e5-44ed-9480-06d519b72a2a', '12f8e9bd-8fde-42a2-b819-4a713c08af35'));

create index if not exists profiles_total_xp_idx on public.profiles (total_xp desc);
create index if not exists profiles_play_seconds_idx on public.profiles (play_seconds desc);
create index if not exists profiles_kills_idx on public.profiles (kills desc);
