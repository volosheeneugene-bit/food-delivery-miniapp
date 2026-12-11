-- =========================================================
-- «Скатерть» — схема MVP (фаза 2)
-- Выполнить в Supabase: SQL Editor → New query → Run
-- Файл идемпотентный: можно запускать повторно.
-- Порядок установки: schema.sql → seed-menu.sql → создать админа (см. BACKEND.md)
-- =========================================================

-- ---------- Администраторы ----------

create table if not exists public.admins (
  user_id uuid primary key references auth.users (id) on delete cascade,
  email text,
  role text not null default 'admin',
  created_at timestamptz not null default now()
);

alter table public.admins enable row level security;

create or replace function public.is_admin()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.admins where user_id = auth.uid()
  );
$$;

grant execute on function public.is_admin() to anon, authenticated;

drop policy if exists "admins_select_self" on public.admins;
create policy "admins_select_self"
  on public.admins for select
  to authenticated
  using (auth.uid() = user_id);

grant select on public.admins to authenticated;

-- ---------- Категории ----------

create table if not exists public.categories (
  id text primary key,
  icon text not null default '🍽️',
  sort int not null default 0,
  name_ru text not null,
  name_en text not null default '',
  name_vi text not null default '',
  image text,
  active boolean not null default true,
  created_at timestamptz not null default now()
);

alter table public.categories enable row level security;
grant select on public.categories to anon, authenticated;
grant insert, update, delete on public.categories to authenticated;

drop policy if exists "categories_select_public" on public.categories;
create policy "categories_select_public"
  on public.categories for select
  to anon, authenticated
  using (active = true or public.is_admin());

drop policy if exists "categories_write_admin" on public.categories;
create policy "categories_write_admin"
  on public.categories for all
  to authenticated
  using (public.is_admin())
  with check (public.is_admin());

-- ---------- Товары ----------

create table if not exists public.products (
  id text primary key,
  category_id text not null references public.categories (id) on delete restrict,
  name_ru text not null,
  name_en text not null default '',
  name_vi text not null default '',
  description_ru text not null default '',
  description_en text not null default '',
  description_vi text not null default '',
  price_vnd int not null check (price_vnd >= 0),
  old_price_vnd int check (old_price_vnd is null or old_price_vnd >= 0),
  portion text not null default '',
  stock int check (stock is null or stock >= 0),
  is_promo boolean not null default false,
  is_available boolean not null default true,
  image text,
  sort int not null default 0,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists products_category_sort_idx
  on public.products (category_id, sort);

alter table public.products enable row level security;
grant select on public.products to anon, authenticated;
grant insert, update, delete on public.products to authenticated;

drop policy if exists "products_select_public" on public.products;
create policy "products_select_public"
  on public.products for select
  to anon, authenticated
  using (active = true or public.is_admin());

drop policy if exists "products_write_admin" on public.products;
create policy "products_write_admin"
  on public.products for all
  to authenticated
  using (public.is_admin())
  with check (public.is_admin());

-- ---------- Пользователи (клиенты Telegram) ----------
-- Клиент создаётся/обновляется только серверной Edge Function (service_role).

create table if not exists public.users (
  id uuid primary key default gen_random_uuid(),
  telegram_id bigint not null unique,
  name text not null default '',
  phone text not null default '',
  lang text not null default 'ru' check (lang in ('ru', 'en', 'vi')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.users enable row level security;

drop policy if exists "users_select_admin" on public.users;
create policy "users_select_admin"
  on public.users for select
  to authenticated
  using (public.is_admin());

drop policy if exists "users_update_admin" on public.users;
create policy "users_update_admin"
  on public.users for update
  to authenticated
  using (public.is_admin())
  with check (public.is_admin());

grant select, update on public.users to authenticated;

-- ---------- Заказы ----------

create table if not exists public.orders (
  id uuid primary key default gen_random_uuid(),
  order_no bigint generated always as identity unique,
  user_id uuid references public.users (id) on delete set null,
  telegram_id bigint,
  customer_name text not null default '',
  phone text not null,
  address text not null,
  lat numeric,
  lng numeric,
  courier_note text not null default '',
  time_mode text not null check (time_mode in ('asap', 'slot')),
  delivery_at timestamptz,
  subtotal_vnd int not null check (subtotal_vnd >= 0),
  delivery_vnd int not null check (delivery_vnd >= 0),
  total_vnd int not null check (total_vnd >= 0),
  pay_mode text not null check (pay_mode in ('qr_bank', 'cash_courier')),
  -- Для наличных: 0 = «сдача не нужна», >0 = сумма, с которой нужна сдача. Для QR: null.
  change_from_vnd int check (change_from_vnd is null or change_from_vnd >= 0),
  lang text not null default 'ru' check (lang in ('ru', 'en', 'vi')),
  status text not null default 'new'
    check (status in ('new', 'confirmed', 'delivering', 'delivered', 'cancelled')),
  payment_status text not null default 'pending'
    check (payment_status in ('pending', 'paid', 'cancelled')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists orders_created_idx on public.orders (created_at desc);
create index if not exists orders_status_idx on public.orders (status, created_at desc);
create index if not exists orders_telegram_idx on public.orders (telegram_id, created_at desc);

alter table public.orders enable row level security;

drop policy if exists "orders_select_admin" on public.orders;
create policy "orders_select_admin"
  on public.orders for select
  to authenticated
  using (public.is_admin());

drop policy if exists "orders_update_admin" on public.orders;
create policy "orders_update_admin"
  on public.orders for update
  to authenticated
  using (public.is_admin())
  with check (public.is_admin());

grant select, update on public.orders to authenticated;
-- INSERT делает только Edge Function под service_role (RLS обходится сервером).

-- ---------- Позиции заказа (снапшоты) ----------

create table if not exists public.order_items (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.orders (id) on delete cascade,
  product_id text references public.products (id) on delete set null,
  name_snapshot jsonb not null default '{}'::jsonb,
  price_vnd int not null check (price_vnd >= 0),
  qty int not null check (qty > 0),
  portion text not null default '',
  created_at timestamptz not null default now()
);

create index if not exists order_items_order_idx on public.order_items (order_id);

alter table public.order_items enable row level security;

drop policy if exists "order_items_select_admin" on public.order_items;
create policy "order_items_select_admin"
  on public.order_items for select
  to authenticated
  using (public.is_admin());

drop policy if exists "order_items_write_admin" on public.order_items;
create policy "order_items_write_admin"
  on public.order_items for all
  to authenticated
  using (public.is_admin())
  with check (public.is_admin());

grant select, insert, update, delete on public.order_items to authenticated;

-- ---------- Права серверной функции (service_role) ----------
-- Таблицы, созданные через SQL Editor, могут не получить дефолтные
-- привилегии проекта: без этих грантов Edge Function падает с
-- 403 / 42501 permission denied (проверено на живом логе create-order).

grant select on public.products, public.categories to service_role;
grant select, insert, update on public.users, public.orders, public.order_items to service_role;
grant usage, select on all sequences in schema public to service_role;

-- ---------- Первый администратор ----------
-- После создания пользователя в Supabase Auth (Authentication → Users)
-- выполните отдельно, подставив свой email:
--
--   insert into public.admins (user_id, email)
--   select id, email from auth.users where email = 'you@example.com'
--   on conflict (user_id) do nothing;
