-- =========================================================
-- «Скатерть» — довоссоздание недостающих таблиц (users, orders, order_items)
-- Проверено через REST API: в живой базе есть categories/products/admins,
-- но отсутствуют users/orders/order_items (первый запуск схемы до них не дошёл).
-- Этот файл дословно повторяет соответствующий раздел schema.sql
-- (источник истины для свежей установки — schema.sql) + права service_role.
-- Идемпотентно: create if not exists / drop policy if exists.
-- =========================================================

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
