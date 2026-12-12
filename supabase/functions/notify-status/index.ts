// «Скатерть» — уведомление клиенту о смене статуса заказа (Edge Function).
// Деплой: supabase functions deploy notify-status --no-verify-jwt
// Вызывает только админка после сохранения статуса: передаёт JWT текущего
// администратора Supabase Auth и новые/предыдущие значения статуса.
// Функция сама проверяет, что вызывающий есть в public.admins, и только
// потом пишет клиенту в Telegram через бота (BOT_TOKEN — секрет проекта).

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

const SUPABASE_URL = (Deno.env.get("SUPABASE_URL") || "").replace(/\/+$/, "");
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
const ANON_KEY = Deno.env.get("SUPABASE_ANON_KEY") || "";
const BOT_TOKEN = Deno.env.get("BOT_TOKEN") || "";

const STATUS_TEXT: Record<string, Record<string, string>> = {
  ru: {
    confirmed: "✅ Заказ №{n} подтверждён! Ресторан уже готовит ваш заказ.",
    delivering: "🛵 Заказ №{n} у курьера и уже в пути к вам!",
    delivered: "✅ Заказ №{n} доставлен. Приятного аппетита!",
    cancelled: "❌ Заказ №{n} отменён. Если это ошибка — напишите в поддержку: @antbotant",
    paid: "💳 Оплата по заказу №{n} подтверждена. Спасибо!",
    paid_qr: "💳 Оплата по QR для заказа №{n} подтверждена оператором. Спасибо!",
    cancelled_paid_refund: "Если оплата по QR уже выполнена, оператор вернёт деньги вручную вне приложения — напишите в поддержку: @antbotant",
  },
  en: {
    confirmed: "✅ Order #{n} confirmed! The restaurant is already cooking your order.",
    delivering: "🛵 Order #{n} is with the courier and on its way to you!",
    delivered: "✅ Order #{n} delivered. Enjoy your meal!",
    cancelled: "❌ Order #{n} cancelled. If this is a mistake, contact support: @antbotant",
    paid: "💳 Payment for order #{n} confirmed. Thank you!",
    paid_qr: "💳 QR payment for order #{n} has been confirmed by the operator. Thank you!",
    cancelled_paid_refund: "If the QR payment was already made, the operator will refund manually outside the app — contact support: @antbotant",
  },
  vi: {
    confirmed: "✅ Đơn #{n} đã được xác nhận! Nhà hàng đang chuẩn bị món của bạn.",
    delivering: "🛵 Đơn #{n} đang được giao và đang trên đường đến với bạn!",
    delivered: "✅ Đơn #{n} đã giao xong. Chúc bạn ngon miệng!",
    cancelled: "❌ Đơn #{n} đã bị hủy. Nếu đây là nhầm lẫn, hãy liên hệ hỗ trợ: @antbotant",
    paid: "💳 Thanh toán cho đơn #{n} đã được xác nhận. Cảm ơn bạn!",
    paid_qr: "💳 Thanh toán QR cho đơn #{n} đã được nhân viên xác nhận. Cảm ơn bạn!",
    cancelled_paid_refund: "Nếu đã thanh toán QR, nhân viên sẽ hoàn tiền thủ công bên ngoài ứng dụng — hãy liên hệ hỗ trợ: @antbotant",
  },
};

async function sb(path: string, apiKey: string, bearer: string) {
  const res = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, {
    headers: { apikey: apiKey, Authorization: `Bearer ${bearer}` },
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`supabase ${path} -> ${res.status}: ${text.slice(0, 200)}`);
  return text ? JSON.parse(text) : null;
}

async function sendTelegram(chatId: number, text: string): Promise<boolean> {
  if (!BOT_TOKEN || !chatId) return false;
  try {
    const res = await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chat_id: chatId, text, disable_web_page_preview: true }),
    });
    return res.ok;
  } catch (e) {
    console.error("telegram notify failed", e);
    return false;
  }
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "method_not_allowed" }, 405);
  if (!SUPABASE_URL || !SERVICE_KEY || !ANON_KEY) return json({ error: "server_not_configured" }, 500);
  if (!BOT_TOKEN) return json({ error: "bot_not_configured" }, 500);

  const authHeader = req.headers.get("Authorization") || "";
  const userToken = authHeader.replace(/^Bearer\s+/i, "").trim();
  if (!userToken) return json({ error: "unauthorized" }, 401);

  let payload: Record<string, unknown>;
  try {
    payload = await req.json();
  } catch {
    return json({ error: "bad_json" }, 400);
  }
  const orderId = String(payload.order_id || "");
  if (!/^[0-9a-f-]{36}$/i.test(orderId)) return json({ error: "bad_order_id" }, 400);

  try {
    // 1) Кто вызывает? Проверяем JWT пользователя через Auth API.
    const userRes = await fetch(`${SUPABASE_URL}/auth/v1/user`, {
      headers: { apikey: ANON_KEY, Authorization: `Bearer ${userToken}` },
    });
    if (!userRes.ok) return json({ error: "unauthorized" }, 401);
    const caller = await userRes.json();
    const callerId = String(caller.id || "");
    if (!callerId) return json({ error: "unauthorized" }, 401);

    // 2) Администратор ли он? Читаем admins под JWT самого пользователя:
    // RLS-политика admins_select_self отдаст строку только ему самому.
    const admins = await sb(`admins?select=user_id&user_id=eq.${callerId}`, ANON_KEY, userToken);
    if (!Array.isArray(admins) || !admins.length) return json({ error: "forbidden" }, 403);

    // 3) Заказ и его получатель.
    const orders = (await sb(
      `orders?select=id,order_no,telegram_id,lang,status,payment_status,pay_mode&id=eq.${orderId}`,
      SERVICE_KEY,
      SERVICE_KEY,
    )) as Array<Record<string, unknown>>;
    const order = orders && orders[0];
    if (!order) return json({ error: "order_not_found" }, 404);
    const telegramId = Number(order.telegram_id || 0);
    if (!telegramId) return json({ sent: false, reason: "no_telegram_id" });

    const lang = ["ru", "en", "vi"].includes(String(order.lang)) ? String(order.lang) : "ru";
    const tpl = STATUS_TEXT[lang];
    const lines: string[] = [];
    const newStatus = String(payload.status || order.status || "");
    const prevStatus = String(payload.prev_status || "");
    const newPay = String(payload.payment_status || order.payment_status || "");
    const prevPay = String(payload.prev_payment_status || "");

    if (tpl[newStatus] && newStatus !== prevStatus) {
      lines.push(tpl[newStatus].replace("{n}", String(order.order_no)));
    }
    if (newStatus === "cancelled" && prevPay === "paid" && order.pay_mode === "qr_bank" && tpl.cancelled_paid_refund) {
      lines.push(tpl.cancelled_paid_refund);
    }
    if (newPay === "paid" && prevPay !== "paid" && tpl.paid) {
      const paidText = order.pay_mode === "qr_bank" && tpl.paid_qr ? tpl.paid_qr : tpl.paid;
      lines.push(paidText.replace("{n}", String(order.order_no)));
    }
    if (!lines.length) return json({ sent: false, reason: "no_changes" });

    const sent = await sendTelegram(telegramId, lines.join("\n"));
    return json({ sent });
  } catch (e) {
    console.error("notify-status failed", e);
    return json({ error: "internal_error" }, 500);
  }
});
