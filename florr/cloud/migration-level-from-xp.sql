-- 迁移:云端不再保存等级,等级统一由累计经验换算。
-- 先把旧 level 列折算为“至少达到当前等级”的累计经验,避免玩家掉级,再删除该列。

create or replace function public.glorr_total_xp_for_level(target_level integer)
returns bigint
language plpgsql
immutable
as $$
declare
  i integer;
  acc bigint := 0;
  top integer := least(greatest(target_level, 1), 5000) - 1;
begin
  for i in 1..top loop
    acc := acc + floor(10 * power(i::numeric, 1.45))::bigint;
  end loop;
  return acc;
end;
$$;

do $$
begin
  if exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'profiles' and column_name = 'level'
  ) then
    update public.profiles
      set total_xp = greatest(total_xp, public.glorr_total_xp_for_level(level));
    alter table public.profiles drop column level;
  end if;
end;
$$;

drop function if exists public.glorr_total_xp_for_level(integer);
