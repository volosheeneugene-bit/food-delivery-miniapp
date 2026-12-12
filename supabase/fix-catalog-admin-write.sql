-- =========================================================
-- «Скатерть» — запись админки каталога (блок F)
-- Симптом в редакторе каталога: при сохранении товара API отвечает
-- 403 / 42501 "permission denied for table products",
-- hint: GRANT INSERT ON public.products TO authenticated.
-- Проверка живой базы (pg_policies / aclexplode):
--   * у authenticated на public.products нет INSERT/UPDATE/DELETE;
--   * политики products_write_admin нет (есть только select).
-- У public.categories права и write-политика на месте.
-- Файл идемпотентный. Запись по-прежнему только для администраторов:
-- привилегии выданы роли authenticated, а RLS-политика пускает лишь is_admin().
-- =========================================================

grant select, insert, update, delete on public.products to authenticated;
grant select, insert, update, delete on public.categories to authenticated;

alter table public.products enable row level security;

drop policy if exists "products_write_admin" on public.products;
create policy "products_write_admin"
  on public.products for all
  to authenticated
  using (public.is_admin())
  with check (public.is_admin());

drop policy if exists "categories_write_admin" on public.categories;
create policy "categories_write_admin"
  on public.categories for all
  to authenticated
  using (public.is_admin())
  with check (public.is_admin());
