/* =========================================================
   Настройки Supabase (публичные значения — можно хранить в репозитории).

   Заполните после создания проекта (см. BACKEND.md):
     Supabase → Project Settings → API
       - Project URL
       - anon public key

   Пока url пустой — приложение работает в демо-режиме:
   меню из js/data.js, заказы только в localStorage браузера.
   ВАЖНО: service_role key сюда класть НЕЛЬЗЯ (он только на сервере).
   ========================================================= */

window.SUPABASE_CONFIG = {
  url: "https://awpzkdteriliqfbjyptd.supabase.co",
  anonKey: "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImF3cHprZHRlcmlsaXFmYmp5cHRkIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTY5ODgwMTcsImV4cCI6MjExMjU2NDAxN30.1T1Zu7pYV2zgJNVF1Q4Iufvbo-X62QQzI7MqFA7TGo4"
};
