/* Тонкий API-слой к Supabase.
   Если SUPABASE_CONFIG пуст — enabled=false и приложение работает как демо
   на js/data.js + localStorage (поведение прототипа не меняется). */
(function () {
  "use strict";
  var cfg = window.SUPABASE_CONFIG || {};
  var base = (cfg.url || "").replace(/\/+$/, "");
  var enabled = !!(base && cfg.anonKey);

  function headers(extra) {
    var h = { apikey: cfg.anonKey, Authorization: "Bearer " + cfg.anonKey };
    if (extra) Object.keys(extra).forEach(function (k) { h[k] = extra[k]; });
    return h;
  }

  function mapCatalog(categories, products) {
    return {
      categories: (categories || []).map(function (c) {
        return {
          id: c.id, icon: c.icon || "🍽️", sort: c.sort, image: c.image || null,
          name: { ru: c.name_ru || "", en: c.name_en || "", vi: c.name_vi || "" }
        };
      }).sort(function (a, b) { return (a.sort || 0) - (b.sort || 0); }),
      products: (products || []).map(function (p) {
        return {
          id: p.id, category_id: p.category_id,
          name: { ru: p.name_ru || "", en: p.name_en || "", vi: p.name_vi || "" },
          description: { ru: p.description_ru || "", en: p.description_en || "", vi: p.description_vi || "" },
          price_vnd: p.price_vnd, old_price_vnd: p.old_price_vnd || null,
          portion: p.portion || "", stock: (typeof p.stock === "number" ? p.stock : null),
          is_promo: !!p.is_promo, is_available: !!p.is_available, image: p.image || null
        };
      })
    };
  }

  function loadCatalog() {
    var catP = fetch(base + "/rest/v1/categories?select=*&active=eq.true&order=sort.asc", { headers: headers() })
      .then(function (r) { if (!r.ok) throw new Error("categories " + r.status); return r.json(); });
    var prodP = fetch(base + "/rest/v1/products?select=*&active=eq.true&order=sort.asc", { headers: headers() })
      .then(function (r) { if (!r.ok) throw new Error("products " + r.status); return r.json(); });
    return Promise.all([catP, prodP]).then(function (res) { return mapCatalog(res[0], res[1]); });
  }

  function createOrder(payload) {
    var wa = window.Telegram && Telegram.WebApp;
    var initData = wa && wa.initData ? wa.initData : "";
    var body = JSON.parse(JSON.stringify(payload || {}));
    body.initData = initData;
    return fetch(base + "/functions/v1/create-order", {
      method: "POST",
      headers: headers({ "Content-Type": "application/json" }),
      body: JSON.stringify(body)
    }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (data) {
        if (!r.ok) throw new Error(data.error || ("HTTP " + r.status));
        return data;
      });
    });
  }

  function getMyOrders() {
    var wa = window.Telegram && Telegram.WebApp;
    var initData = wa && wa.initData ? wa.initData : "";
    return fetch(base + "/functions/v1/get-my-orders", {
      method: "POST",
      headers: headers({ "Content-Type": "application/json" }),
      body: JSON.stringify({ initData: initData })
    }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (data) {
        if (!r.ok) throw new Error(data.error || ("HTTP " + r.status));
        return data.orders || [];
      });
    });
  }

  window.SkatertAPI = { enabled: enabled, loadCatalog: loadCatalog, createOrder: createOrder, getMyOrders: getMyOrders };
})();
