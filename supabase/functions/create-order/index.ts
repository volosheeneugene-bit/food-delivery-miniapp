// «Скатерть» — создание заказа (Edge Function).
// Деплой: supabase functions deploy create-order --no-verify-jwt
// Секреты (Supabase → Edge Functions → Secrets):
//   BOT_TOKEN            — токен бота (только здесь, никогда на фронте/в репозитории)
//   OPERATOR_CHAT_ID     — куда падают уведомления о заказах (чат оператора/группы)
// SUPABASE_URL и SUPABASE_SERVICE_ROLE_KEY платформа подставляет сама.
//
// Фронт присылает только id товаров и количества; цены, доставку и минимум
// сервер пересчитывает из БД — подменить сумму с клиента нельзя.

// Минимум 100 000 ₫, доставка 20 000 ₫, бесплатно от 500 000 ₫ товаров.
// Эти правила продублированы в SQL-функции public.create_order — она
// пересчитывает суммы из БД и не доверяет клиенту.

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

async function hmacHex(key: ArrayBuffer | Uint8Array, msg: string): Promise<string> {
  const cryptoKey = await crypto.subtle.importKey(
    "raw",
    key as BufferSource,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", cryptoKey, new TextEncoder().encode(msg));
  return Array.from(new Uint8Array(sig)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

// Проверка initData Telegram по токену бота.
// Возвращает пользователя {id, first_name, last_name,...} или null.
async function validateInitData(initData: string, botToken: string) {
  try {
    const params = new URLSearchParams(initData);
    const hash = params.get("hash");
    if (!hash) return null;
    const entries: string[] = [];
    params.forEach((value, key) => {
      if (key !== "hash") entries.push(`${key}=${value}`);
    });
    entries.sort();
    const dataCheckString = entries.join("\n");
    const secretHex = await hmacHex(new TextEncoder().encode("WebAppData"), botToken);
    const secretBytes = new Uint8Array(secretHex.match(/.{2}/g)!.map((h) => parseInt(h, 16)));
    const expected = await hmacHex(secretBytes, dataCheckString);
    if (!timingSafeEqual(expected, hash)) return null;
    const userRaw = params.get("user");
    if (!userRaw) return null;
    const user = JSON.parse(userRaw);
    if (!user || !Number.isFinite(Number(user.id))) return null;
    return user;
  } catch {
    return null;
  }
}

const SUPABASE_URL = (Deno.env.get("SUPABASE_URL") || "").replace(/\/+$/, "");
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
const BOT_TOKEN = Deno.env.get("BOT_TOKEN") || "";
const OPERATOR_CHAT_ID = Deno.env.get("OPERATOR_CHAT_ID") || "";

async function sb(path: string, init: { method?: string; body?: unknown; prefer?: string } = {}) {
  const res = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, {
    method: init.method || "GET",
    headers: {
      apikey: SERVICE_KEY,
      Authorization: `Bearer ${SERVICE_KEY}`,
      "Content-Type": "application/json",
      ...(init.prefer ? { Prefer: init.prefer } : {}),
    },
    body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
  });
  const text = await res.text();
  let data: unknown = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  if (!res.ok) throw new Error(`supabase ${init.method || "GET"} ${path} -> ${res.status}: ${text.slice(0, 300)}`);
  return data;
}

function fmtK(v: number): string {
  return v >= 1000 ? `${Math.round(v / 1000)}k ₫` : `${v} ₫`;
}

async function sendTelegram(chatId: string | number, text: string): Promise<void> {
  if (!BOT_TOKEN || !chatId) return;
  try {
    await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chat_id: chatId, text, disable_web_page_preview: true }),
    });
  } catch (e) {
    console.error("telegram notify failed", e);
  }
}

// Дананг живёт в UTC+7 круглый год (DST во Вьетнаме нет), поэтому
// локальное время считаем сдвигом, не завися от таймзоны сервера.
const TZ_OFFSET_MS = 7 * 60 * 60 * 1000;
const SLOT_STEP_MIN = 30;
const OPEN_MIN = 11 * 60;
const LAST_SLOT_MIN = 23 * 60;
const ASAP_FROM_MIN = 10 * 60;
const ASAP_UNTIL_MIN = 22 * 60;

function vnParts(ms: number) {
  const d = new Date(ms + TZ_OFFSET_MS);
  return {
    y: d.getUTCFullYear(),
    mo: d.getUTCMonth(),
    d: d.getUTCDate(),
    h: d.getUTCHours(),
    mi: d.getUTCMinutes(),
    s: d.getUTCSeconds(),
    ms: d.getUTCMilliseconds(),
  };
}

// Возвращает код ошибки или null. Клиент предлагает слоты каждые 30 минут
// с 11:00 до 23:00 только на сегодня/завтра, сервер обязан это повторить.
function validateSlot(raw: string): string | null {
  const t = new Date(raw).getTime();
  if (!raw || !Number.isFinite(t)) return "bad_slot";

  const now = Date.now();
  if (t < now + 50 * 60000) return "slot_too_soon";

  const p = vnParts(t);
  if (p.s !== 0 || p.ms !== 0 || p.mi % SLOT_STEP_MIN !== 0) return "slot_not_aligned";

  const minutesOfDay = p.h * 60 + p.mi;
  if (minutesOfDay < OPEN_MIN || minutesOfDay > LAST_SLOT_MIN) return "slot_out_of_hours";

  const nowP = vnParts(now);
  const endOfTomorrow = Date.UTC(nowP.y, nowP.mo, nowP.d + 2, 0, 0, 0, 0) - TZ_OFFSET_MS;
  if (t >= endOfTomorrow) return "slot_too_far";

  return null;
}

function asapOpen(now = Date.now()): boolean {
  const p = vnParts(now);
  const minutesOfDay = p.h * 60 + p.mi;
  return minutesOfDay >= ASAP_FROM_MIN && minutesOfDay < ASAP_UNTIL_MIN;
}

function normalizeItems(items: unknown[]): { clean: { id: string; qty: number }[]; error?: string } {
  const map = new Map<string, number>();
  for (const it of items) {
    const id = String((it as Record<string, unknown>).id || "");
    const qty = Math.floor(Number((it as Record<string, unknown>).qty || 0));
    if (!/^[a-z0-9_]+$/.test(id) || qty < 1 || qty > 99) return { clean: [], error: "bad_item" };
    map.set(id, (map.get(id) || 0) + qty);
  }
  const clean = Array.from(map, ([id, qty]) => ({ id, qty }));
  if (clean.some((i) => i.qty > 99)) return { clean: [], error: "bad_item" };
  return { clean };
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "method_not_allowed" }, 405);
  if (!SUPABASE_URL || !SERVICE_KEY) return json({ error: "server_not_configured" }, 500);
  if (!BOT_TOKEN) return json({ error: "bot_not_configured" }, 500);

  let payload: Record<string, unknown>;
  try {
    payload = await req.json();
  } catch {
    return json({ error: "bad_json" }, 400);
  }

  const tgUser = await validateInitData(String(payload.initData || ""), BOT_TOKEN);
  if (!tgUser) return json({ error: "invalid_init_data" }, 401);
  const telegramId = Number(tgUser.id);

  const items = Array.isArray(payload.items) ? payload.items : [];
  if (!items.length) return json({ error: "empty_items" }, 400);
  const normalized = normalizeItems(items);
  if (normalized.error) return json({ error: normalized.error }, 400);
  const cleanItems = normalized.clean;

  const phone = String(payload.phone || "");
  if (!/^(\+84\d{9}|\+7\d{10})$/.test(phone)) return json({ error: "bad_phone" }, 400);
  const address = String(payload.address || "").trim();
  if (address.length < 5) return json({ error: "bad_address" }, 400);

  const timeMode = payload.time_mode === "slot" ? "slot" : "asap";
  let deliveryAt: string | null = null;
  if (timeMode === "slot") {
    const slotError = validateSlot(String(payload.delivery_at || ""));
    if (slotError) return json({ error: slotError }, 400);
    deliveryAt = new Date(String(payload.delivery_at)).toISOString();
  } else if (!asapOpen()) {
    return json({ error: "asap_closed" }, 400);
  }

  const payMode = payload.pay_mode === "qr_bank" ? "qr_bank" : "cash_courier";
  const lang = ["ru", "en", "vi"].includes(String(payload.lang)) ? String(payload.lang) : "ru";
  const customerName = String(payload.name || `${tgUser.first_name || ""} ${tgUser.last_name || ""}`).trim();
  const courierNote = String(payload.courier_note || "").trim().slice(0, 500);
  const lat = payload.lat !== null && payload.lat !== undefined && payload.lat !== "" ? Number(payload.lat) : null;
  const lng = payload.lng !== null && payload.lng !== undefined && payload.lng !== "" ? Number(payload.lng) : null;

  let changeFrom: number | null = null;
  if (payMode === "cash_courier") {
    const rawChange = payload.change_from_vnd;
    const ch = rawChange === null || rawChange === undefined || rawChange === "" ? 0 : Math.floor(Number(rawChange));
    if (!Number.isFinite(ch) || ch < 0) return json({ error: "bad_change" }, 400);
    changeFrom = ch;
  }

  try {
    const users = await sb("users?on_conflict=telegram_id", {
      method: "POST",
      prefer: "resolution=merge-duplicates,return=representation",
      body: { telegram_id: telegramId, name: customerName, phone, lang },
    }) as Array<Record<string, unknown>>;
    const userId = users && users[0] ? String(users[0].id) : null;

    // Вся проверка цен/остатков и запись заказа — одной транзакцией в Postgres.
    // Это исключает оверселл: параллельный заказ ждёт FOR UPDATE и видит новый stock.
    const rpc = await sb("rpc/create_order", {
      method: "POST",
      body: {
        p: {
          user_id: userId,
          telegram_id: telegramId,
          customer_name: customerName,
          phone,
          address,
          lat: lat !== null && Number.isFinite(lat) ? lat : null,
          lng: lng !== null && Number.isFinite(lng) ? lng : null,
          courier_note: courierNote,
          time_mode: timeMode,
          delivery_at: deliveryAt,
          pay_mode: payMode,
          change_from_vnd: changeFrom,
          lang,
          items: cleanItems,
        },
      },
    }) as Record<string, unknown>;

    if (!rpc || rpc.ok !== true) {
      const code = String(rpc?.error || "internal_error");
      const clientErrors = [
        "empty_items", "bad_item", "item_unavailable", "item_out_of_stock",
        "below_minimum", "bad_change",
      ];
      return json({
        error: code,
        id: rpc?.id,
        subtotal: rpc?.subtotal,
        available: rpc?.available,
      }, clientErrors.includes(code) ? 400 : 500);
    }

    const order = rpc.order as Record<string, unknown>;
    const orderItems = (rpc.items || []) as Array<Record<string, unknown>>;
    const subtotal = Number(order.subtotal_vnd);
    const delivery = Number(order.delivery_vnd);
    const total = Number(order.total_vnd);
    const orderNo = String(order.order_no);

    const lines = orderItems.map((i) => {
      const nm = (i.name_snapshot || {}) as Record<string, string>;
      return `• ${nm[lang] || nm.ru || i.product_id} ×${i.qty} — ${fmtK(Number(i.price_vnd) * Number(i.qty))}`;
    });
    const mapsLink = lat !== null && lng !== null && Number.isFinite(lat) && Number.isFinite(lng)
      ? `\nКарта: https://www.google.com/maps?q=${lat},${lng}`
      : "";
    const when = timeMode === "slot" && deliveryAt
      ? `Ко времени: ${deliveryAt}`
      : "Как можно скорее (до 1 часа)";
    const paymentRef = `SKATERT-${orderNo}`;
    const payText = payMode === "qr_bank"
      ? `Оплата: QR-код (банк), ожидает подтверждения · сумма ${fmtK(total)} · назначение ${paymentRef}`
      : `Оплата: наличные курьеру${changeFrom ? `, сдача с ${fmtK(changeFrom)}` : ", сдача не нужна"}`;
    const orderText =
      `🛎 Новый заказ №${orderNo} — «Скатерть»\n` +
      `${lines.join("\n")}\n` +
      `Товары: ${fmtK(subtotal)} · Доставка: ${delivery === 0 ? "бесплатно" : fmtK(delivery)} · Итого: ${fmtK(total)}\n` +
      `📍 ${address}${mapsLink}\n` +
      `📞 ${phone}${customerName ? ` (${customerName})` : ""}\n` +
      `🕐 ${when}\n${payText}` +
      (courierNote ? `\n💬 ${courierNote}` : "");

    if (OPERATOR_CHAT_ID) await sendTelegram(OPERATOR_CHAT_ID, orderText);
    const clientText = payMode === "qr_bank"
      ? {
          ru: `✅ Заказ №${orderNo} на ${fmtK(total)} принят и ожидает оплаты по QR. Назначение платежа: ${paymentRef}. Оплатите точную сумму на экране заказа; оператор подтвердит оплату вручную.`,
          en: `✅ Order #${orderNo} for ${fmtK(total)} was accepted and is awaiting QR payment. Payment reference: ${paymentRef}. Pay the exact amount on the order screen; the operator will confirm manually.`,
          vi: `✅ Đơn #${orderNo} trị giá ${fmtK(total)} đã tiếp nhận và đang chờ thanh toán QR. Nội dung thanh toán: ${paymentRef}. Vui lòng trả đúng số tiền trên màn hình đơn; nhân viên sẽ xác nhận thủ công.`,
        }[lang]
      : `✅ Заказ №${orderNo} на ${fmtK(total)} принят! Мы свяжемся для подтверждения.`;
    await sendTelegram(telegramId, clientText);

    return json({
      order_id: order.id,
      order_no: order.order_no,
      subtotal_vnd: subtotal,
      delivery_vnd: delivery,
      total_vnd: total,
      pay_mode: payMode,
      payment_status: order.payment_status || "pending",
      payment_ref: paymentRef,
    }, 201);
  } catch (e) {
    console.error("create-order failed", e);
    return json({ error: "internal_error" }, 500);
  }
});
