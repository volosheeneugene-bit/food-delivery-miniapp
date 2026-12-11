/* Клиент Supabase для админки. Загружается после config.js и библиотеки supabase-js.
   Если настройки не заполнены — window.sb не создаётся (админка покажет подсказку). */
(() => {
  "use strict";
  const config = window.SUPABASE_CONFIG || {};
  const hasConfig = Boolean(config.url && config.anonKey);
  const hasLib = Boolean(window.supabase && window.supabase.createClient);
  window.sb = hasConfig && hasLib ? window.supabase.createClient(config.url, config.anonKey) : null;
  window.isSupabaseConfigured = Boolean(window.sb);
})();
