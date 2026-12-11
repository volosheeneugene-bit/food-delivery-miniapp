(function () {
  "use strict";
  var $ = function (s) { return document.querySelector(s); };
  var esc = function (s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  };
  var fmt = function (v) { v = Math.round(Number(v) || 0); return v >= 1000 ? Math.round(v / 1000) + "k ₫" : v + " ₫"; };
  var sb = window.sb;
  var currentOrders = [];
  var selectedOrderId = null;

  function show(sel) { $(sel).classList.remove("hidden"); }
  function hide(sel) { $(sel).classList.add("hidden"); }

  if (!sb) { show("#notConfigured"); hide("#loginForm"); return; }

  function renderSession(user) {
    if (!user) {
      hide("#adminMain"); hide("#noAccess"); hide("#logoutBtn"); show("#loginForm");
      return;
    }
    hide("#loginForm");
    sb.from("admins").select("user_id").eq("user_id", user.id).maybeSingle().then(function (res) {
      if (res.data) {
        hide("#noAccess"); show("#logoutBtn"); show("#adminMain");
        loadOrders(); loadProducts();
      } else {
        hide("#adminMain"); show("#logoutBtn"); show("#noAccess");
      }
    });
  }

  $("#loginForm").addEventListener("submit", function (e) {
    e.preventDefault();
    hide("#loginError");
    sb.auth.signInWithPassword({
      email: $("#loginEmail").value.trim(),
      password: $("#loginPassword").value
    }).then(function (res) {
      if (res.error) {
        var el = $("#loginError");
        el.textContent = "Не удалось войти: " + res.error.message;
        el.classList.remove("hidden");
        return;
      }
      renderSession(res.data.user);
    });
  });

  $("#logoutBtn").addEventListener("click", function () {
    sb.auth.signOut().then(function () { renderSession(null); });
  });

  function statusLabel(s) {
    return { new: "Новый", confirmed: "Подтверждён", delivering: "Курьер везёт", delivered: "Доставлен", cancelled: "Отменён" }[s] || s;
  }

  function loadOrders() {
    sb.from("orders").select("*, order_items(*)").order("created_at", { ascending: false }).limit(100)
      .then(function (res) {
        if (res.error) { console.error(res.error); return; }
        currentOrders = res.data || [];
        $("#ordersEmpty").classList.toggle("hidden", currentOrders.length > 0);
        $("#ordersList").innerHTML = currentOrders.map(function (o) {
          return '<button type="button" class="order-row" data-order="' + o.id + '">' +
            "<span><b>№" + esc(o.order_no) + "</b> · " + esc(new Date(o.created_at).toLocaleString("ru-RU")) +
            "<br><span class=\"muted\">" + esc(o.customer_name || "") + " · " + esc(o.phone) + "</span></span>" +
            "<span><b>" + esc(fmt(o.total_vnd)) + "</b><br><span class=\"status\">" + esc(statusLabel(o.status)) + "</span></span></button>";
        }).join("");
        if (selectedOrderId) renderDetail();
      });
  }

  $("#ordersList").addEventListener("click", function (e) {
    var btn = e.target.closest("[data-order]");
    if (!btn) return;
    selectedOrderId = btn.getAttribute("data-order");
    renderDetail();
  });

  function notifyClient(o, prevStatus, newStatus, prevPay, newPay) {
    var cfg = window.SUPABASE_CONFIG || {};
    if (!cfg.url || !cfg.anonKey) return;
    sb.auth.getSession().then(function (res) {
      var token = res.data && res.data.session ? res.data.session.access_token : null;
      if (!token) return null;
      return fetch(cfg.url.replace(/\/+$/, "") + "/functions/v1/notify-status", {
        method: "POST",
        headers: { apikey: cfg.anonKey, Authorization: "Bearer " + token, "Content-Type": "application/json" },
        body: JSON.stringify({
          order_id: o.id, status: newStatus, payment_status: newPay,
          prev_status: prevStatus, prev_payment_status: prevPay
        })
      });
    }).then(function (r) {
      if (r && !r.ok) console.error("notify-status HTTP", r.status);
    }).catch(function (e) { console.error("notify-status failed", e); });
  }

  function renderDetail() {
    var o = currentOrders.filter(function (x) { return x.id === selectedOrderId; })[0];
    var box = $("#orderDetail");
    if (!o) { box.classList.add("hidden"); return; }
    var items = (o.order_items || []).map(function (it) {
      var nm = (it.name_snapshot && (it.name_snapshot.ru || it.name_snapshot.en)) || it.product_id || "";
      return '<div class="row"><span>' + esc(nm) + " ×" + it.qty + "</span><b>" + esc(fmt(it.price_vnd * it.qty)) + "</b></div>";
    }).join("");
    var maps = (o.lat != null && o.lng != null)
      ? '<div class="row"><span>Карта</span><a href="https://www.google.com/maps?q=' + esc(o.lat) + "," + esc(o.lng) + '" target="_blank" rel="noopener">открыть маршрут</a></div>' : "";
    var change = o.pay_mode === "cash_courier"
      ? '<div class="row"><span>Сдача</span><b>' + (o.change_from_vnd ? "с " + esc(fmt(o.change_from_vnd)) : "не нужна") + "</b></div>" : "";
    box.innerHTML =
      "<h2>Заказ №" + esc(o.order_no) + "</h2>" + items +
      '<div class="row"><span>Товары / доставка / итого</span><b>' + esc(fmt(o.subtotal_vnd)) + " + " + esc(fmt(o.delivery_vnd)) + " = " + esc(fmt(o.total_vnd)) + "</b></div>" +
      '<div class="row"><span>Адрес</span><b>' + esc(o.address) + "</b></div>" + maps +
      '<div class="row"><span>Телефон</span><a href="tel:' + esc(o.phone) + '">' + esc(o.phone) + "</a></div>" +
      '<div class="row"><span>Имя</span><b>' + esc(o.customer_name || "—") + "</b></div>" +
      '<div class="row"><span>Время</span><b>' + (o.time_mode === "slot" ? "ко времени: " + esc(o.delivery_at || "") : "как можно скорее") + "</b></div>" +
      '<div class="row"><span>Оплата</span><b>' + (o.pay_mode === "qr_bank" ? "QR-код (банк)" : "наличные курьеру") + "</b></div>" + change +
      (o.courier_note ? '<div class="row"><span>Комментарий</span><b>' + esc(o.courier_note) + "</b></div>" : "") +
      '<label>Статус<select id="ordStatus">' +
      ["new", "confirmed", "delivering", "delivered", "cancelled"].map(function (s) {
        return '<option value="' + s + '"' + (o.status === s ? " selected" : "") + ">" + statusLabel(s) + "</option>";
      }).join("") + "</select></label>" +
      '<label>Статус оплаты<select id="ordPayStatus">' +
      [["pending", "Ожидает"], ["paid", "Оплачен"], ["cancelled", "Отменён"]].map(function (p) {
        return '<option value="' + p[0] + '"' + (o.payment_status === p[0] ? " selected" : "") + ">" + p[1] + "</option>";
      }).join("") + "</select></label>" +
      '<button class="btn primary" id="ordSave" type="button">Сохранить статус</button>' +
      '<p class="err hidden" id="ordError"></p>';
    box.classList.remove("hidden");
    $("#ordSave").addEventListener("click", function () {
      var newStatus = $("#ordStatus").value;
      var newPay = $("#ordPayStatus").value;
      var prevStatus = o.status;
      var prevPay = o.payment_status;
      sb.from("orders").update({ status: newStatus, payment_status: newPay })
        .eq("id", o.id).then(function (res) {
          if (res.error) {
            var el = $("#ordError");
            el.textContent = "Ошибка: " + res.error.message;
            el.classList.remove("hidden");
            return;
          }
          loadOrders();
          notifyClient(o, prevStatus, newStatus, prevPay, newPay);
        });
    });
  }

  $("#refreshOrders").addEventListener("click", loadOrders);

  function loadProducts() {
    sb.from("products").select("id,name_ru,price_vnd,is_available,stock").order("sort", { ascending: true })
      .then(function (res) {
        if (res.error) { console.error(res.error); return; }
        $("#productsList").innerHTML = (res.data || []).map(function (p) {
          return '<div class="prod-row' + (p.is_available ? "" : " off") + '" data-product="' + esc(p.id) + '">' +
            "<span>" + esc(p.name_ru) + (typeof p.stock === "number" ? ' <span class="muted">(осталось ' + p.stock + ")</span>" : "") + "</span>" +
            '<input type="number" min="0" step="1000" value="' + esc(p.price_vnd) + '" data-price>' +
            '<label><input type="checkbox" data-avail' + (p.is_available ? " checked" : "") + "> доступен</label>" +
            '<button class="btn small" type="button" data-save>OK</button></div>';
        }).join("");
      });
  }

  $("#productsList").addEventListener("click", function (e) {
    var btn = e.target.closest("[data-save]");
    if (!btn) return;
    var row = btn.closest("[data-product]");
    var id = row.getAttribute("data-product");
    var price = parseInt(row.querySelector("[data-price]").value, 10);
    var avail = row.querySelector("[data-avail]").checked;
    if (isNaN(price) || price < 0) return;
    sb.from("products").update({ price_vnd: price, is_available: avail }).eq("id", id)
      .then(function (res) { if (!res.error) loadProducts(); else console.error(res.error); });
  });
  $("#refreshProducts").addEventListener("click", loadProducts);

  sb.auth.getSession().then(function (res) { renderSession(res.data && res.data.session ? res.data.session.user : null); });
  sb.auth.onAuthStateChange(function (_event, session) { renderSession(session ? session.user : null); });
})();
