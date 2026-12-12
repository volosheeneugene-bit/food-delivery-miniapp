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

  function $$(s) { return Array.prototype.slice.call(document.querySelectorAll(s)); }

  function statusLabel(s) {
    return { new: "Новый", confirmed: "Подтверждён", delivering: "Курьер везёт", delivered: "Доставлен", cancelled: "Отменён" }[s] || s;
  }

  var orderFilters = { q: "", status: "all", pay: "all", period: "today" };
  var detailDirty = false;
  var autoRefreshTimer = null;

  function startOfToday() { var d = new Date(); d.setHours(0, 0, 0, 0); return d.getTime(); }

  function periodStart() {
    if (orderFilters.period === "all") return null;
    if (orderFilters.period === "week") {
      var d = new Date(); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() - 6);
      return d.getTime();
    }
    return startOfToday();
  }

  function inPeriod(o) {
    var from = periodStart();
    if (from == null) return true;
    var t = new Date(o.created_at).getTime();
    return isFinite(t) && t >= from;
  }

  function matchesFilters(o) {
    if (!inPeriod(o)) return false;
    if (orderFilters.status !== "all" && o.status !== orderFilters.status) return false;
    if (orderFilters.pay !== "all") {
      if (orderFilters.pay === "cash" && o.pay_mode !== "cash_courier") return false;
      if (orderFilters.pay === "qr_pending" && !(o.pay_mode === "qr_bank" && o.payment_status === "pending" && o.status !== "cancelled")) return false;
      if (orderFilters.pay === "pending" && o.payment_status !== "pending") return false;
      if (orderFilters.pay === "paid" && o.payment_status !== "paid") return false;
    }
    if (orderFilters.q) {
      var hay = [o.order_no, o.customer_name, o.phone, o.address, o.courier_note].join(" ").toLowerCase();
      if (hay.indexOf(orderFilters.q) === -1) return false;
    }
    return true;
  }

  function paymentBadge(o) {
    if (o.pay_mode === "cash_courier") return '<span class="badge cash">наличные</span>';
    if (o.payment_status === "paid") return '<span class="badge pay">QR оплачен</span>';
    if (o.payment_status === "cancelled") return '<span class="badge gray">QR отменён</span>';
    if (o.status === "cancelled") return '<span class="badge gray">QR</span>';
    return '<span class="badge qr">QR ждёт</span>';
  }

  function renderStats() {
    var periodOrders = currentOrders.filter(inPeriod);
    var active = periodOrders.filter(function (o) { return o.status === "new" || o.status === "confirmed" || o.status === "delivering"; }).length;
    var qrPending = periodOrders.filter(function (o) { return o.pay_mode === "qr_bank" && o.payment_status === "pending" && o.status !== "cancelled"; }).length;
    var sum = periodOrders.reduce(function (acc, o) { return o.status === "cancelled" ? acc : acc + (Number(o.total_vnd) || 0); }, 0);
    var cards = [
      ["Заказы", String(periodOrders.length)],
      ["Сумма", fmt(sum)],
      ["В работе", String(active)],
      ["Ждут QR", String(qrPending)]
    ];
    $("#ordersStats").innerHTML = cards.map(function (c) {
      return '<div class="stat"><span>' + esc(c[0]) + "</span><b>" + esc(c[1]) + "</b></div>";
    }).join("");
  }

  function orderRowHtml(o) {
    var d = new Date(o.created_at);
    var when = d.toLocaleDateString("ru-RU", { day: "2-digit", month: "2-digit" }) + " " + d.toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" });
    return '<button type="button" class="order-row' + (o.id === selectedOrderId ? " sel" : "") + '" data-order="' + o.id + '">' +
      "<span><b>№" + esc(o.order_no) + "</b> · " + esc(when) +
      "<br><span class=\"muted\">" + esc(o.customer_name || "—") + " · " + esc(o.phone) + "</span></span>" +
      '<span class="row-right"><b>' + esc(fmt(o.total_vnd)) + "</b><br><span class=\"status\">" + esc(statusLabel(o.status)) + "</span> " + paymentBadge(o) + "</span></button>";
  }

  function renderOrders(silent) {
    renderStats();
    var list = currentOrders.filter(matchesFilters);
    var empty = $("#ordersEmpty");
    var filtered = !!(orderFilters.q || orderFilters.status !== "all" || orderFilters.pay !== "all" || orderFilters.period !== "all");
    if (!list.length) {
      empty.textContent = filtered ? "По выбранным фильтрам заказов нет." : "Заказов пока нет.";
      empty.classList.remove("hidden");
    } else {
      empty.classList.add("hidden");
    }
    $("#ordersList").innerHTML = list.map(orderRowHtml).join("");
    var selected = currentOrders.filter(function (x) { return x.id === selectedOrderId; })[0];
    if (!selected) {
      $("#orderDetail").classList.add("hidden");
      selectedOrderId = null;
      return;
    }
    if (!silent || !detailDirty) renderDetail();
  }

  function loadOrders(silent) {
    sb.from("orders").select("*, order_items(*)").order("created_at", { ascending: false }).limit(200)
      .then(function (res) {
        if (res.error) { console.error(res.error); return; }
        currentOrders = res.data || [];
        renderOrders(!!silent);
      });
  }

  $("#ordersList").addEventListener("click", function (e) {
    var btn = e.target.closest("[data-order]");
    if (!btn) return;
    selectedOrderId = btn.getAttribute("data-order");
    detailDirty = false;
    $$("[data-order]").forEach(function (b) { b.classList.toggle("sel", b.getAttribute("data-order") === selectedOrderId); });
    renderDetail();
  });

  $("#orderSearch").addEventListener("input", function () {
    orderFilters.q = this.value.trim().toLowerCase();
    renderOrders();
  });
  $("#orderStatusFilter").addEventListener("change", function () {
    orderFilters.status = this.value;
    renderOrders();
  });
  $("#orderPayFilter").addEventListener("change", function () {
    orderFilters.pay = this.value;
    renderOrders();
  });
  $("#orderPeriodFilter").addEventListener("change", function () {
    orderFilters.period = this.value;
    renderOrders();
  });
  $("#orderAutoRefresh").addEventListener("change", function () {
    if (autoRefreshTimer) { clearInterval(autoRefreshTimer); autoRefreshTimer = null; }
    if (this.checked) autoRefreshTimer = setInterval(function () { loadOrders(true); }, 30000);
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

  function detailError(text) {
    var el = $("#ordError");
    el.textContent = text || "";
    el.classList.toggle("hidden", !text);
  }

  function saveOrder(o, patch, btn) {
    var prevStatus = o.status, prevPay = o.payment_status;
    var newStatus = patch.status || prevStatus;
    var newPay = patch.payment_status || prevPay;
    detailError("");
    if (prevStatus === "cancelled" && newStatus !== "cancelled") {
      detailError("Отменённый заказ нельзя вернуть в работу: остатки уже возвращены. Создайте новый заказ.");
      return;
    }
    if (btn) btn.disabled = true;
    var done = function (updated) {
      detailDirty = false;
      loadOrders();
      notifyClient(updated || o, prevStatus, newStatus, prevPay, newPay);
    };
    var fail = function (err) {
      if (btn) btn.disabled = false;
      detailError("Ошибка: " + (err && err.message ? err.message : err));
    };

    // Отмена идёт через RPC: он атомарно возвращает остатки на склад.
    if (newStatus === "cancelled" && prevStatus !== "cancelled") {
      sb.rpc("cancel_order", { p_order_id: o.id }).then(function (res) {
        if (res.error) return fail(res.error);
        var data = res.data || {};
        if (!data.ok) return fail(data.error || "cancel_failed");
        var updated = Object.assign({}, o, data.order || {}, { status: "cancelled" });
        if (patch.payment_status && patch.payment_status !== o.payment_status) {
          sb.from("orders").update({ payment_status: patch.payment_status }).eq("id", o.id).then(function (r2) {
            if (r2.error) return fail(r2.error);
            updated.payment_status = patch.payment_status;
            done(updated);
          }, fail);
          return;
        }
        done(updated);
      }, fail);
      return;
    }

    sb.from("orders").update(patch).eq("id", o.id).then(function (res) {
      if (res.error) return fail(res.error);
      done(Object.assign({}, o, patch));
    }, fail);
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
    var qrPending = o.pay_mode === "qr_bank" && o.payment_status === "pending" && o.status !== "cancelled";
    var qrCancelledPaid = o.pay_mode === "qr_bank" && o.status === "cancelled" && o.payment_status === "paid";
    var paymentNote = qrPending
      ? '<div class="row"><span>QR-оплата</span><b>ожидает подтверждения · ' + esc(fmt(o.total_vnd)) + " · назначение SKATERT-" + esc(o.order_no) + "</b></div>"
      : qrCancelledPaid
        ? '<div class="row"><span>QR отменён</span><b>если уже оплачен — вернуть вручную вне приложения</b></div>'
        : "";
    var payState = o.payment_status === "paid" ? "оплачен" : o.payment_status === "cancelled" ? "отменён" : "ожидает";
    var quick = [];
    if (o.status === "new") quick.push(["confirmed", "Подтвердить заказ", "ok"]);
    if (o.status === "confirmed") quick.push(["delivering", "Передать курьеру", "ok"]);
    if (o.status === "delivering") quick.push(["delivered", "Доставлен", "ok"]);
    if (o.status !== "cancelled" && o.status !== "delivered") quick.push(["cancelled", "Отменить", "danger"]);
    var quickHtml = quick.length ? '<div class="quick-actions">' + quick.map(function (q) {
      return '<button class="btn quick-btn ' + q[2] + '" type="button" data-quick-status="' + q[0] + '">' + esc(q[1]) + "</button>";
    }).join("") + "</div>" : "";
    box.innerHTML =
      "<h2>Заказ №" + esc(o.order_no) + "</h2>" + items +
      '<div class="row"><span>Товары / доставка / итого</span><b>' + esc(fmt(o.subtotal_vnd)) + " + " + esc(fmt(o.delivery_vnd)) + " = " + esc(fmt(o.total_vnd)) + "</b></div>" +
      '<div class="row"><span>Адрес</span><b>' + esc(o.address) + "</b></div>" + maps +
      '<div class="row"><span>Телефон</span><a href="tel:' + esc(o.phone) + '">' + esc(o.phone) + "</a></div>" +
      '<div class="row"><span>Имя</span><b>' + esc(o.customer_name || "—") + "</b></div>" +
      '<div class="row"><span>Время</span><b>' + (o.time_mode === "slot" ? "ко времени: " + esc(o.delivery_at || "") : "как можно скорее") + "</b></div>" +
      '<div class="row"><span>Оплата</span><b>' + (o.pay_mode === "qr_bank" ? "QR-код (банк)" : "наличные курьеру") + " · " + esc(payState) + "</b></div>" + change + paymentNote +
      (o.courier_note ? '<div class="row"><span>Комментарий</span><b>' + esc(o.courier_note) + "</b></div>" : "") +
      quickHtml +
      (qrPending ? '<button class="btn qr-confirm" id="confirmQrBtn" type="button">Подтвердить оплату по QR</button>' : "") +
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
    $("#ordStatus").addEventListener("change", function () { detailDirty = true; });
    $("#ordPayStatus").addEventListener("change", function () { detailDirty = true; });
    $$("[data-quick-status]").forEach(function (b) {
      b.addEventListener("click", function () {
        var next = b.getAttribute("data-quick-status");
        if (next === "cancelled" && !window.confirm("Отменить заказ №" + o.order_no + "?\n\nОстатки блюд вернутся на склад, клиент получит уведомление в Telegram.")) return;
        saveOrder(o, { status: next }, b);
      });
    });
    var confirmQrBtn = $("#confirmQrBtn");
    if (confirmQrBtn) {
      confirmQrBtn.addEventListener("click", function () {
        if (!window.confirm("Подтвердить получение оплаты по QR для заказа №" + o.order_no + "?\n\nСначала проверьте поступление в банке на " + fmt(o.total_vnd) + " с назначением SKATERT-" + o.order_no + ".")) {
          return;
        }
        saveOrder(o, { payment_status: "paid" }, confirmQrBtn);
      });
    }
    $("#ordSave").addEventListener("click", function () {
      saveOrder(o, { status: $("#ordStatus").value, payment_status: $("#ordPayStatus").value }, this);
    });
  }

  $("#refreshOrders").addEventListener("click", function () { loadOrders(true); });

  var currentProducts = [];
  var currentCategories = [];
  var editingProductId = null;
  var editingCategoryId = null;

  function catalogMessage(text, isError) {
    var notice = $("#catalogNotice");
    var error = $("#catalogError");
    if (isError) {
      error.textContent = text;
      error.classList.remove("hidden");
      notice.classList.add("hidden");
    } else {
      notice.textContent = text;
      notice.classList.remove("hidden");
      error.classList.add("hidden");
    }
  }

  function formError(sel, text) {
    var el = $(sel);
    el.textContent = text;
    el.classList.toggle("hidden", !text);
  }

  function validId(v) { return /^[a-z0-9]+(?:_[a-z0-9]+)*$/.test(v || ""); }

  function parseOptionalInt(v) {
    v = String(v == null ? "" : v).trim();
    if (v === "") return null;
    if (!/^-?\d+$/.test(v)) return NaN;
    var n = parseInt(v, 10);
    return Number.isSafeInteger(n) ? n : NaN;
  }

  function validImageUrl(v) {
    if (!v) return true;
    try {
      var u = new URL(v, window.location.href);
      return u.protocol === "http:" || u.protocol === "https:";
    } catch (e) { return false; }
  }

  function loadProducts() {
    catalogMessage("", false);
    hide("#catalogNotice");
    Promise.all([
      sb.from("categories").select("*").order("sort", { ascending: true }),
      sb.from("products").select("*").order("sort", { ascending: true })
    ]).then(function (results) {
      var catRes = results[0];
      var prodRes = results[1];
      if (catRes.error) throw catRes.error;
      if (prodRes.error) throw prodRes.error;
      currentCategories = catRes.data || [];
      currentProducts = prodRes.data || [];
      renderCategories();
      renderProducts();
      if (editingProductId) {
        var p = currentProducts.filter(function (x) { return x.id === editingProductId; })[0];
        if (p) fillProductForm(p);
      }
      if (editingCategoryId) {
        var c = currentCategories.filter(function (x) { return x.id === editingCategoryId; })[0];
        if (c) fillCategoryForm(c);
      }
    }).catch(function (err) {
      console.error(err);
      catalogMessage("Не удалось загрузить каталог: " + (err.message || err), true);
    });
  }

  function categoryName(id) {
    var c = currentCategories.filter(function (x) { return x.id === id; })[0];
    return c ? (c.name_ru || c.id) : id;
  }

  function productRow(p) {
    var hidden = p.active !== true;
    var stockText = typeof p.stock === "number" ? "осталось " + p.stock : "без лимита";
    var state = hidden ? '<span class="badge gray">скрыт</span>' : (p.is_available ? "" : '<span class="badge gray">стоп-лист</span>');
    var thumb = p.image
      ? '<img class="thumb" src="' + esc(p.image) + '" alt="" loading="lazy">'
      : '<span class="thumb empty">🍽️</span>';
    return '<div class="prod-row' + ((hidden || !p.is_available) ? " off" : "") + '" data-product="' + esc(p.id) + '">' +
      thumb +
      '<div class="prod-info"><b>' + esc(p.name_ru || p.id) + "</b>" + state +
      (p.is_promo ? '<span class="badge">акция</span>' : "") +
      '<div class="prod-meta">' + esc(p.id) + " · " + esc(fmt(p.price_vnd)) +
      (p.old_price_vnd ? " · старая " + esc(fmt(p.old_price_vnd)) : "") +
      " · " + esc(p.portion || "без порции") + " · " + stockText + "</div></div>" +
      '<div class="prod-actions">' +
      '<button class="btn small" type="button" data-edit-product>Изменить</button>' +
      '<button class="btn small ghost" type="button" data-toggle-product>' + (hidden ? "Показать" : "Скрыть") + "</button>" +
      '<button class="btn small danger" type="button" data-delete-product>Удалить</button>' +
      "</div></div>";
  }

  function renderProducts() {
    var q = String($("#productSearch").value || "").trim().toLowerCase();
    var list = currentProducts.filter(function (p) {
      if (!q) return true;
      var hay = [p.id, p.name_ru, p.name_en, p.name_vi, p.description_ru, categoryName(p.category_id)]
        .join(" ").toLowerCase();
      return hay.indexOf(q) !== -1;
    });
    if (!list.length) {
      $("#productsList").innerHTML = '<p class="muted">Товары не найдены.</p>';
      return;
    }
    var html = "";
    var seen = {};
    currentCategories.forEach(function (c) {
      var rows = list.filter(function (p) { return p.category_id === c.id; });
      if (!rows.length) return;
      seen[c.id] = true;
      html += '<h3 class="cat-head">' + esc(c.icon || "🍽️") + " " + esc(c.name_ru || c.id) + '</h3>' + rows.map(productRow).join("");
    });
    var orphan = list.filter(function (p) { return !seen[p.category_id]; });
    if (orphan.length) html += '<h3 class="cat-head">Без категории</h3>' + orphan.map(productRow).join("");
    $("#productsList").innerHTML = html;
  }

  function renderCategories() {
    $("#categoryList").innerHTML = currentCategories.length ? currentCategories.map(function (c) {
      return '<div class="cat-row" data-category="' + esc(c.id) + '"><span><b>' + esc(c.icon || "🍽️") + " " +
        esc(c.name_ru || c.id) + '</b> <span class="muted">' + esc(c.id) + " · порядок " + esc(c.sort) +
        (c.active ? "" : " · скрыта") + '</span></span><span class="prod-actions">' +
        '<button class="btn small" type="button" data-edit-category>Изменить</button>' +
        '<button class="btn small danger" type="button" data-delete-category>Удалить</button></span></div>';
    }).join("") : '<p class="muted">Категорий пока нет.</p>';
  }

  function fillCategoryOptions(selectedId) {
    $("#pfCategory").innerHTML = currentCategories.map(function (c) {
      return '<option value="' + esc(c.id) + '"' + (c.id === selectedId ? " selected" : "") + ">" +
        esc((c.icon || "") + " " + (c.name_ru || c.id) + " (" + c.id + ")") + "</option>";
    }).join("");
  }

  function updateImagePreview() {
    var src = $("#pfImage").value.trim();
    var img = $("#pfPreview");
    img.src = src;
    img.classList.toggle("hidden", !src);
  }

  function nextProductSort(categoryId) {
    var max = 0;
    currentProducts.forEach(function (p) {
      if (p.category_id === categoryId && typeof p.sort === "number" && p.sort > max) max = p.sort;
    });
    return max + 1;
  }

  function fillProductForm(p) {
    editingProductId = p ? p.id : null;
    $("#productFormTitle").textContent = p ? "Изменить товар: " + p.id : "Новый товар";
    hide("#pfError");
    fillCategoryOptions(p ? p.category_id : (currentCategories[0] || {}).id);
    $("#pfId").value = p ? p.id : "";
    $("#pfId").disabled = !!p;
    $("#pfNameRu").value = p ? (p.name_ru || "") : "";
    $("#pfNameEn").value = p ? (p.name_en || "") : "";
    $("#pfNameVi").value = p ? (p.name_vi || "") : "";
    $("#pfDescRu").value = p ? (p.description_ru || "") : "";
    $("#pfDescEn").value = p ? (p.description_en || "") : "";
    $("#pfDescVi").value = p ? (p.description_vi || "") : "";
    $("#pfImage").value = p ? (p.image || "") : "";
    $("#pfPrice").value = p ? p.price_vnd : "";
    $("#pfOldPrice").value = p && p.old_price_vnd != null ? p.old_price_vnd : "";
    $("#pfStock").value = p && typeof p.stock === "number" ? p.stock : "";
    $("#pfSort").value = p ? p.sort : nextProductSort($("#pfCategory").value);
    $("#pfPortion").value = p ? (p.portion || "") : "";
    $("#pfPromo").checked = p ? !!p.is_promo : false;
    $("#pfAvailable").checked = p ? !!p.is_available : true;
    $("#pfActive").checked = p ? p.active !== false : true;
    updateImagePreview();
    show("#productForm");
    $("#productForm").scrollIntoView({ behavior: "smooth", block: "start" });
  }

  function closeProductForm() {
    editingProductId = null;
    hide("#productForm");
    $("#productForm").reset();
    $("#pfId").disabled = false;
  }

  function fillCategoryForm(c) {
    editingCategoryId = c ? c.id : null;
    $("#categoryFormTitle").textContent = c ? "Изменить категорию: " + c.id : "Новая категория";
    hide("#cfError");
    $("#cfId").value = c ? c.id : "";
    $("#cfId").disabled = !!c;
    $("#cfIcon").value = c ? (c.icon || "") : "🍽️";
    $("#cfNameRu").value = c ? (c.name_ru || "") : "";
    $("#cfNameEn").value = c ? (c.name_en || "") : "";
    $("#cfNameVi").value = c ? (c.name_vi || "") : "";
    $("#cfSort").value = c ? c.sort : currentCategories.length + 1;
    $("#cfImage").value = c ? (c.image || "") : "";
    $("#cfActive").checked = c ? c.active !== false : true;
    show("#categoryForm");
    $("#categoryForm").scrollIntoView({ behavior: "smooth", block: "start" });
  }

  function closeCategoryForm() {
    editingCategoryId = null;
    hide("#categoryForm");
    $("#categoryForm").reset();
    $("#cfId").disabled = false;
  }

  $("#newProductBtn").addEventListener("click", function () { fillProductForm(null); });
  $("#pfCancel").addEventListener("click", closeProductForm);
  $("#pfImage").addEventListener("input", updateImagePreview);
  $("#pfCategory").addEventListener("change", function () {
    if (!editingProductId) $("#pfSort").value = nextProductSort($("#pfCategory").value);
  });
  $("#productSearch").addEventListener("input", renderProducts);

  $("#productForm").addEventListener("submit", function (e) {
    e.preventDefault();
    formError("#pfError", "");
    var id = $("#pfId").value.trim();
    var payload = {
      category_id: $("#pfCategory").value,
      name_ru: $("#pfNameRu").value.trim(),
      name_en: $("#pfNameEn").value.trim(),
      name_vi: $("#pfNameVi").value.trim(),
      description_ru: $("#pfDescRu").value.trim(),
      description_en: $("#pfDescEn").value.trim(),
      description_vi: $("#pfDescVi").value.trim(),
      portion: $("#pfPortion").value.trim(),
      image: $("#pfImage").value.trim() || null,
      is_promo: $("#pfPromo").checked,
      is_available: $("#pfAvailable").checked,
      active: $("#pfActive").checked
    };
    var price = parseOptionalInt($("#pfPrice").value);
    var oldPrice = parseOptionalInt($("#pfOldPrice").value);
    var stock = parseOptionalInt($("#pfStock").value);
    var sort = parseOptionalInt($("#pfSort").value);

    if (!editingProductId && !validId(id)) return formError("#pfError", "ID товара: только строчные латинские буквы, цифры и подчёркивания, например pelmeni_beef.");
    if (!editingProductId && currentProducts.some(function (p) { return p.id === id; })) return formError("#pfError", "Товар с таким ID уже есть. Выберите другой ID или откройте существующий товар.");
    if (!payload.category_id) return formError("#pfError", "Сначала создайте категорию меню.");
    if (!payload.name_ru) return formError("#pfError", "Укажите название на русском.");
    if (payload.active && (!payload.name_en || !payload.name_vi || !payload.description_ru || !payload.description_en || !payload.description_vi)) {
      return formError("#pfError", "Для показываемого товара обязательны названия и описания на RU, EN и VI. Либо снимите флажок «Показывать клиентам» и сохраните как черновик.");
    }
    if (isNaN(price) || price === null || price < 0) return formError("#pfError", "Укажите цену целым числом не меньше 0.");
    if (isNaN(oldPrice) || (oldPrice !== null && oldPrice <= price)) return formError("#pfError", "Старая цена должна быть пустой или больше текущей цены.");
    if (isNaN(stock) || (stock !== null && stock < 0)) return formError("#pfError", "Остаток: пусто (без лимита) или целое число не меньше 0.");
    if (isNaN(sort) || sort === null) return formError("#pfError", "Укажите порядок сортировки целым числом.");
    if (!validImageUrl(payload.image)) return formError("#pfError", "Ссылка на фото должна начинаться с http:// или https://.");

    payload.price_vnd = price;
    payload.old_price_vnd = oldPrice;
    payload.stock = stock;
    payload.sort = sort;

    var btn = $("#pfSave");
    btn.disabled = true;
    var done = function (res) {
      btn.disabled = false;
      if (res.error) {
        formError("#pfError", "Не удалось сохранить товар: " + res.error.message);
        return;
      }
      closeProductForm();
      catalogMessage("Товар сохранён. Клиентское меню обновится при следующем открытии приложения.", false);
      loadProducts();
    };
    if (editingProductId) {
      sb.from("products").update(payload).eq("id", editingProductId).then(done, function (err) {
        btn.disabled = false;
        formError("#pfError", "Не удалось сохранить товар: " + (err.message || err));
      });
    } else {
      payload.id = id;
      sb.from("products").insert(payload).then(done, function (err) {
        btn.disabled = false;
        formError("#pfError", "Не удалось создать товар: " + (err.message || err));
      });
    }
  });

  $("#productsList").addEventListener("click", function (e) {
    var editBtn = e.target.closest("[data-edit-product]");
    var toggleBtn = e.target.closest("[data-toggle-product]");
    var deleteBtn = e.target.closest("[data-delete-product]");
    var btn = editBtn || toggleBtn || deleteBtn;
    if (!btn) return;
    var row = btn.closest("[data-product]");
    var id = row.getAttribute("data-product");
    var p = currentProducts.filter(function (x) { return x.id === id; })[0];
    if (!p) return;
    if (editBtn) { fillProductForm(p); return; }
    if (toggleBtn) {
      sb.from("products").update({ active: p.active !== true }).eq("id", id).then(function (res) {
        if (res.error) catalogMessage("Не удалось изменить видимость товара: " + res.error.message, true);
        else { catalogMessage(p.active === true ? "Товар скрыт от клиентов." : "Товар снова показывается клиентам.", false); loadProducts(); }
      });
      return;
    }
    if (deleteBtn) {
      if (!window.confirm("Удалить товар «" + (p.name_ru || p.id) + "» из каталога?\n\nСтарые заказы сохранятся: в них останутся название, цена и количество. Действие нельзя отменить из админки.")) return;
      sb.from("products").delete().eq("id", id).then(function (res) {
        if (res.error) catalogMessage("Не удалось удалить товар: " + res.error.message, true);
        else { catalogMessage("Товар удалён из каталога.", false); if (editingProductId === id) closeProductForm(); loadProducts(); }
      });
    }
  });

  $("#newCategoryBtn").addEventListener("click", function () { fillCategoryForm(null); });
  $("#cfCancel").addEventListener("click", closeCategoryForm);

  $("#categoryForm").addEventListener("submit", function (e) {
    e.preventDefault();
    formError("#cfError", "");
    var id = $("#cfId").value.trim();
    var payload = {
      icon: $("#cfIcon").value.trim() || "🍽️",
      name_ru: $("#cfNameRu").value.trim(),
      name_en: $("#cfNameEn").value.trim(),
      name_vi: $("#cfNameVi").value.trim(),
      image: $("#cfImage").value.trim() || null,
      active: $("#cfActive").checked
    };
    var sort = parseOptionalInt($("#cfSort").value);
    if (!editingCategoryId && !validId(id)) return formError("#cfError", "ID категории: только строчные латинские буквы, цифры и подчёркивания, например soups.");
    if (!editingCategoryId && currentCategories.some(function (c) { return c.id === id; })) return formError("#cfError", "Категория с таким ID уже есть.");
    if (!payload.name_ru) return formError("#cfError", "Укажите название категории на русском.");
    if (payload.active && (!payload.name_en || !payload.name_vi)) return formError("#cfError", "Для показываемой категории нужны названия на RU, EN и VI.");
    if (isNaN(sort) || sort === null) return formError("#cfError", "Укажите порядок сортировки целым числом.");
    if (!validImageUrl(payload.image)) return formError("#cfError", "Ссылка на фото должна начинаться с http:// или https://.");
    payload.sort = sort;

    var btn = $("#cfSave");
    btn.disabled = true;
    var done = function (res) {
      btn.disabled = false;
      if (res.error) { formError("#cfError", "Не удалось сохранить категорию: " + res.error.message); return; }
      closeCategoryForm();
      catalogMessage("Категория сохранена.", false);
      loadProducts();
    };
    if (editingCategoryId) {
      sb.from("categories").update(payload).eq("id", editingCategoryId).then(done, function (err) {
        btn.disabled = false;
        formError("#cfError", "Не удалось сохранить категорию: " + (err.message || err));
      });
    } else {
      payload.id = id;
      sb.from("categories").insert(payload).then(done, function (err) {
        btn.disabled = false;
        formError("#cfError", "Не удалось создать категорию: " + (err.message || err));
      });
    }
  });

  $("#categoryList").addEventListener("click", function (e) {
    var editBtn = e.target.closest("[data-edit-category]");
    var deleteBtn = e.target.closest("[data-delete-category]");
    var btn = editBtn || deleteBtn;
    if (!btn) return;
    var row = btn.closest("[data-category]");
    var id = row.getAttribute("data-category");
    var c = currentCategories.filter(function (x) { return x.id === id; })[0];
    if (!c) return;
    if (editBtn) { fillCategoryForm(c); return; }
    if (!window.confirm("Удалить категорию «" + (c.name_ru || c.id) + "»?\n\nЕсли в ней есть товары, база запретит удаление — сначала переместите или удалите товары.")) return;
    sb.from("categories").delete().eq("id", id).then(function (res) {
      if (res.error) catalogMessage("Не удалось удалить категорию: " + res.error.message, true);
      else { catalogMessage("Категория удалена.", false); if (editingCategoryId === id) closeCategoryForm(); loadProducts(); }
    });
  });

  $("#refreshProducts").addEventListener("click", loadProducts);

  sb.auth.getSession().then(function (res) { renderSession(res.data && res.data.session ? res.data.session.user : null); });
  sb.auth.onAuthStateChange(function (_event, session) { renderSession(session ? session.user : null); });
})();
