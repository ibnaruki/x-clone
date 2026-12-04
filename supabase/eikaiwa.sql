-- AI英会話：プラン、1日の回数上限、トークン使用ログ。Supabase の SQL Editor で実行（schema.sql の後）

-- ユーザーごとのプラン。書き込みはサーバー（Stripe Webhook か手動）のみ。本人は自分の分を読める
create table public.eikaiwa_subscriptions (
  user_id uuid primary key references auth.users(id) on delete cascade,
  plan text not null default 'free' check (plan in ('free', 'pro')),
  current_period_end timestamptz,
  stripe_customer_id text,
  updated_at timestamptz not null default now()
);
alter table public.eikaiwa_subscriptions enable row level security;
create policy "read own subscription" on public.eikaiwa_subscriptions
  for select to authenticated using (auth.uid() = user_id);

-- ユーザーごと・日ごとの利用回数（日本時間）
create table public.eikaiwa_daily_usage (
  user_id uuid not null references auth.users(id) on delete cascade,
  day date not null,
  count int not null default 0,
  primary key (user_id, day)
);
alter table public.eikaiwa_daily_usage enable row level security;
create policy "read own usage" on public.eikaiwa_daily_usage
  for select to authenticated using (auth.uid() = user_id);

-- ユーザー・プランごとの実際の原価を出すためのトークンログ（利益率の管理用）
create table public.eikaiwa_usage_log (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  model text not null,
  input_tokens int not null,
  output_tokens int not null,
  cache_read_tokens int not null default 0,
  created_at timestamptz not null default now()
);
create index eikaiwa_usage_log_created_idx on public.eikaiwa_usage_log (created_at);
alter table public.eikaiwa_usage_log enable row level security; -- ポリシーなし：サーバーのみ読み書き

-- 1回分を消費する（同時アクセスでも安全）。新しい回数を返し、上限超えなら -1
create or replace function public.eikaiwa_consume(p_user uuid, p_limit int)
returns int language plpgsql security definer set search_path = public as $$
declare
  d date := (now() at time zone 'Asia/Tokyo')::date;
  c int;
begin
  insert into eikaiwa_daily_usage (user_id, day, count) values (p_user, d, 1)
  on conflict (user_id, day) do update set count = eikaiwa_daily_usage.count + 1
    where eikaiwa_daily_usage.count < p_limit
  returning count into c;
  return coalesce(c, -1);
end;
$$;

create or replace function public.eikaiwa_refund(p_user uuid)
returns void language sql security definer set search_path = public as $$
  update eikaiwa_daily_usage set count = greatest(count - 1, 0)
  where user_id = p_user and day = (now() at time zone 'Asia/Tokyo')::date;
$$;

-- これらの関数は Edge Function（service_role）からのみ呼べる
revoke execute on function public.eikaiwa_consume(uuid, int) from public, anon, authenticated;
revoke execute on function public.eikaiwa_refund(uuid) from public, anon, authenticated;

-- 利益率ダッシュボード：1日あたりのAPI原価の見積もり（米ドル）。単価は使うモデルに合わせて直す
create or replace view public.eikaiwa_daily_cost with (security_invoker = true) as
select
  (created_at at time zone 'Asia/Tokyo')::date as day,
  model,
  count(*) as messages,
  count(distinct user_id) as active_users,
  round(sum(
    case
      when model like 'claude-haiku-5-5%' then input_tokens * 0.10 + output_tokens * 0.50
      when model like 'claude-sonnet-5-5%' then input_tokens * 2 + output_tokens * 10
      else input_tokens * 4 + output_tokens * 20  -- claude-opus-5-5
    end
  ) / 1e6, 4) as est_cost_usd
from public.eikaiwa_usage_log
group by 1, 2
order by 1 desc;
