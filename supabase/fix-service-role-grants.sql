-- =========================================================
-- «Скатерть» — права service_role для серверной функции create-order
-- Лог функции: 403 / 42501 permission denied for table products,
-- hint: GRANT SELECT ON public.products TO service_role.
-- Таблицы созданы через SQL Editor и дефолтные привилегии проекта
-- на них не применились. Файл идемпотентный.
-- =========================================================

grant select on public.products, public.categories to service_role;
grant select, insert, update on public.users, public.orders, public.order_items to service_role;
grant usage, select on all sequences in schema public to service_role;
