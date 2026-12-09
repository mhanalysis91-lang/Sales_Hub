-- Monthly sales + targets pulled from the CRM "Sales Analysis" report.
-- One row per year / month / line / territory / product. Run once in the SQL editor.
create table if not exists public.sales_monthly (
  id bigserial primary key,
  year int not null,
  month int not null check (month between 1 and 12),
  line_id int not null references public.lines(id),
  territory text not null,               -- brick list as shown in the CRM; '(Unassigned)' = sales on bricks with no territory
  rep_name text not null default '',
  product_name text not null,
  sales_value numeric not null default 0,
  target_value numeric not null default 0,
  sales_units numeric,
  target_units numeric,
  loaded_at timestamptz not null default now(),
  unique (year, month, line_id, territory, product_name)
);
create index if not exists sales_monthly_ym_idx on public.sales_monthly (year, month, line_id);
alter table public.sales_monthly enable row level security;
create policy sales_monthly_admin_all on public.sales_monthly
  for all to authenticated using (public.is_admin()) with check (public.is_admin());

-- Aggregated views used by the Sales Analysis / Sales Dashboard screens (RLS of sales_monthly applies).
create or replace view public.sales_line_month with (security_invoker = true) as
  select year, month, line_id, product_name,
         sum(sales_value) as sales_value, sum(target_value) as target_value,
         sum(sales_units) as sales_units, sum(target_units) as target_units
  from public.sales_monthly group by year, month, line_id, product_name;

create or replace view public.sales_territory_month with (security_invoker = true) as
  select year, month, line_id, territory, max(rep_name) as rep_name,
         sum(sales_value) as sales_value, sum(target_value) as target_value
  from public.sales_monthly group by year, month, line_id, territory;
