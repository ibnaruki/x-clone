-- AI英会話: plans, daily quota, and token log. Apply in Supabase SQL editor (after schema.sql).

-- Plan per user. Written only by the server (Stripe webhook or manual update); users can read their own.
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

-- Messages used per user per day (JST).
create table public.eikaiwa_daily_usage (
  user_id uuid not null references auth.users(id) on delete cascade,
  day date not null,
  count int not null default 0,
  primary key (user_id, day)
);
alter table public.eikaiwa_daily_usage enable row level security;
create policy "read own usage" on public.eikaiwa_daily_usage
  for select to authenticated using (auth.uid() = user_id);

-- Token log for computing real cost per user / per plan (margin tracking).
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
alter table public.eikaiwa_usage_log enable row level security; -- no policies: server only

-- Atomically consume one message. Returns new count, or -1 if over the limit.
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

-- Only the Edge Function (service_role) may call these.
revoke execute on function public.eikaiwa_consume(uuid, int) from public, anon, authenticated;
revoke execute on function public.eikaiwa_refund(uuid) from public, anon, authenticated;

-- Margin dashboard: estimated API cost per day in USD. Edit the rates to match your model.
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
