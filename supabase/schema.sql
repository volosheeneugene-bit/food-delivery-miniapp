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
  stock_tracked boolean not null default false,
  created_at timestamptz not null default now()
);

alter table public.order_items
  add column if not exists stock_tracked boolean not null default false;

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

-- ---------- Атомарное создание заказа и возврат остатков (блок C) ----------

create or replace function public.create_order(p jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $fn$
declare
  v_items jsonb := coalesce(p->'items', '[]'::jsonb);
  v_line record;
  v_product public.products;
  v_subtotal int := 0;
  v_delivery int := 0;
  v_total int := 0;
  v_change int;
  v_order public.orders;
  v_lines jsonb := '[]'::jsonb;
  v_stock_tracked boolean;
  v_time_mode text := case when p->>'time_mode' = 'slot' then 'slot' else 'asap' end;
  v_pay_mode text := case when p->>'pay_mode' = 'qr_bank' then 'qr_bank' else 'cash_courier' end;
  v_lang text := case when p->>'lang' in ('ru', 'en', 'vi') then p->>'lang' else 'ru' end;
begin
  if jsonb_typeof(v_items) <> 'array' or jsonb_array_length(v_items) = 0 then
    return jsonb_build_object('ok', false, 'error', 'empty_items');
  end if;

  perform 1
  from public.products
  where id in (
    select x.id from jsonb_to_recordset(v_items) as x(id text, qty int)
  )
  order by id
  for update;

  for v_line in
    select x.id, sum(x.qty)::int as qty
    from jsonb_to_recordset(v_items) as x(id text, qty int)
    group by x.id
    order by x.id
  loop
    if v_line.id is null or v_line.qty is null or v_line.qty < 1 or v_line.qty > 99 then
      return jsonb_build_object('ok', false, 'error', 'bad_item', 'id', v_line.id);
    end if;

    select * into v_product from public.products where id = v_line.id;
    if not found or v_product.active is not true or v_product.is_available is not true then
      return jsonb_build_object('ok', false, 'error', 'item_unavailable', 'id', v_line.id);
    end if;

    v_stock_tracked := v_product.stock is not null;
    if v_stock_tracked and v_line.qty > v_product.stock then
      return jsonb_build_object(
        'ok', false, 'error', 'item_out_of_stock',
        'id', v_line.id, 'available', v_product.stock
      );
    end if;

    v_subtotal := v_subtotal + v_product.price_vnd * v_line.qty;
    v_lines := v_lines || jsonb_build_array(jsonb_build_object(
      'product_id', v_product.id,
      'name_snapshot', jsonb_build_object(
        'ru', v_product.name_ru,
        'en', v_product.name_en,
        'vi', v_product.name_vi
      ),
      'price_vnd', v_product.price_vnd,
      'qty', v_line.qty,
      'portion', coalesce(v_product.portion, ''),
      'stock_tracked', v_stock_tracked
    ));
  end loop;

  if v_subtotal < 100000 then
    return jsonb_build_object('ok', false, 'error', 'below_minimum', 'subtotal', v_subtotal);
  end if;

  v_delivery := case when v_subtotal >= 500000 then 0 else 20000 end;
  v_total := v_subtotal + v_delivery;

  if v_pay_mode = 'cash_courier' then
    v_change := coalesce(nullif(p->>'change_from_vnd', '')::int, 0);
    if v_change < 0 or (v_change <> 0 and v_change < v_total) then
      return jsonb_build_object('ok', false, 'error', 'bad_change');
    end if;
  else
    v_change := null;
  end if;

  insert into public.orders (
    user_id, telegram_id, customer_name, phone, address, lat, lng, courier_note,
    time_mode, delivery_at, subtotal_vnd, delivery_vnd, total_vnd, pay_mode,
    change_from_vnd, lang, status, payment_status
  ) values (
    nullif(p->>'user_id', '')::uuid,
    (p->>'telegram_id')::bigint,
    coalesce(p->>'customer_name', ''),
    p->>'phone',
    p->>'address',
    nullif(p->>'lat', '')::numeric,
    nullif(p->>'lng', '')::numeric,
    coalesce(p->>'courier_note', ''),
    v_time_mode,
    case when v_time_mode = 'slot' then nullif(p->>'delivery_at', '')::timestamptz else null end,
    v_subtotal, v_delivery, v_total, v_pay_mode, v_change, v_lang, 'new', 'pending'
  )
  returning * into v_order;

  insert into public.order_items (
    order_id, product_id, name_snapshot, price_vnd, qty, portion, stock_tracked
  )
  select
    v_order.id, x.product_id, x.name_snapshot, x.price_vnd, x.qty, x.portion, x.stock_tracked
  from jsonb_to_recordset(v_lines) as x(
    product_id text, name_snapshot jsonb, price_vnd int, qty int, portion text, stock_tracked boolean
  );

  update public.products pr
  set stock = pr.stock - x.qty,
      updated_at = now()
  from jsonb_to_recordset(v_lines) as x(product_id text, qty int, stock_tracked boolean)
  where pr.id = x.product_id
    and x.stock_tracked
    and pr.stock is not null;

  return jsonb_build_object('ok', true, 'order', to_jsonb(v_order), 'items', v_lines);
exception
  when others then
    return jsonb_build_object('ok', false, 'error', 'internal_error', 'detail', sqlerrm);
end;
$fn$;

create or replace function public.cancel_order(p_order_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $fn$
declare
  v_order public.orders;
  v_item record;
begin
  if not public.is_admin() then
    raise exception 'not_admin' using errcode = '42501';
  end if;

  select * into v_order from public.orders where id = p_order_id for update;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'not_found');
  end if;

  if v_order.status = 'cancelled' then
    return jsonb_build_object('ok', true, 'already', true, 'order', to_jsonb(v_order));
  end if;

  for v_item in
    select product_id, qty
    from public.order_items
    where order_id = p_order_id and stock_tracked = true
  loop
    if v_item.product_id is not null then
      update public.products
      set stock = stock + v_item.qty,
          updated_at = now()
      where id = v_item.product_id and stock is not null;
    end if;
  end loop;

  update public.orders
  set status = 'cancelled', updated_at = now()
  where id = p_order_id
  returning * into v_order;

  return jsonb_build_object('ok', true, 'order', to_jsonb(v_order));
end;
$fn$;

revoke all on function public.create_order(jsonb) from public, anon, authenticated;
grant execute on function public.create_order(jsonb) to service_role;

revoke all on function public.cancel_order(uuid) from public, anon;
grant execute on function public.cancel_order(uuid) to authenticated, service_role;

notify pgrst, 'reload schema';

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
