-- =========================================================
-- «Скатерть» — блок C: атомарные остатки и строгая серверная приёмка заказа.
-- Выполнить в Supabase SQL Editor или:
--   supabase db query --remote --file supabase/fix-block-c-stock.sql --yes
-- Файл идемпотентный: можно запускать повторно.
-- =========================================================

-- Какие позиции заказа реально списали остаток (для возврата при отмене).
alter table public.order_items
  add column if not exists stock_tracked boolean not null default false;

-- ---------------------------------------------------------
-- Создание заказа одной транзакцией:
--   * блокирует товары FOR UPDATE (нет оверселла при одновременных заказах);
--   * проверяет active / is_available / stock;
--   * сам считает цены, доставку и итог из БД;
--   * вставляет orders + order_items;
--   * списывает stock только у позиций с учётным остатком.
-- Возвращает {ok:true, order, items} или {ok:false, error, ...}.
-- ---------------------------------------------------------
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

  -- Блокируем все товары в детерминированном порядке: второй параллельный
  -- заказ подождёт первый и увидит уже уменьшенный stock.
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

-- ---------------------------------------------------------
-- Отмена заказа админом: возвращает остатки ровно один раз.
-- Повторная отмена безопасна и ничего не добавляет.
-- ---------------------------------------------------------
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

-- ---------------------------------------------------------
-- Права: create_order вызывает только Edge Function под service_role.
-- cancel_order — только авторизованный админ (внутри проверяется is_admin()).
-- ---------------------------------------------------------
revoke all on function public.create_order(jsonb) from public, anon, authenticated;
grant execute on function public.create_order(jsonb) to service_role;

revoke all on function public.cancel_order(uuid) from public, anon;
grant execute on function public.cancel_order(uuid) to authenticated, service_role;

comment on function public.create_order(jsonb) is
  'Атомарное создание заказа: проверка остатков, цен и минимума + списание stock.';
comment on function public.cancel_order(uuid) is
  'Отмена заказа админом с возвратом списанных остатков (идемпотентно).';

-- Обновляем кэш PostgREST, чтобы rpc/create_order и колонка stock_tracked
-- стали видны сразу после применения файла.
notify pgrst, 'reload schema';
