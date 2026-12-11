-- =========================================================
-- «Скатерть» — фикс видимости каталога для anon
-- Ситуация: в public.products есть 31 строка (проверено владельцем),
-- но REST API под anon отдаёт []. Причины-кандидаты: active = null/false
-- у строк, отсутствующая политика select или грант.
-- Файл идемпотентный, запускать в SQL Editor столько раз, сколько нужно.
-- =========================================================

-- 1) У строк каталога active обязан быть true (политика ниже именно по нему).
update public.products set active = true where active is distinct from true;
update public.categories set active = true where active is distinct from true;

alter table public.products alter column active set default true;
alter table public.categories alter column active set default true;

-- 2) Гранты на чтение для anon (каталог публичный, запись — только админ/сервер).
grant select on public.products to anon, authenticated;
grant select on public.categories to anon, authenticated;

-- 3) Пересоздаём публичные select-политики заново.
alter table public.products enable row level security;
alter table public.categories enable row level security;

drop policy if exists "products_select_public" on public.products;
create policy "products_select_public"
  on public.products for select
  to anon, authenticated
  using (active = true or public.is_admin());

drop policy if exists "categories_select_public" on public.categories;
create policy "categories_select_public"
  on public.categories for select
  to anon, authenticated
  using (active = true or public.is_admin());

-- Проверка после фикса (выполните отдельно, результат будет в Results):
-- select count(*) as visible_to_owner from public.products where active = true;
