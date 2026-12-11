// «Скатерть» — история заказов текущего клиента (Edge Function).
// Деплой: supabase functions deploy get-my-orders --no-verify-jwt
// Клиент присылает initData; функция проверяет подпись Telegram по BOT_TOKEN
// и отдаёт заказы только этого telegram_id. Чужие заказы получить нельзя:
// id берётся из подписанного initData, а не из тела запроса.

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
    const secretHex = await hmacHex(new TextEncoder().encode("WebAppData"), botToken);
    const secretBytes = new Uint8Array(secretHex.match(/.{2}/g)!.map((h) => parseInt(h, 16)));
    const expected = await hmacHex(secretBytes, entries.join("\n"));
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

  try {
    const res = await fetch(
      `${SUPABASE_URL}/rest/v1/orders?telegram_id=eq.${Number(tgUser.id)}&order=created_at.desc&limit=50&select=*,order_items(*)`,
      {
        headers: {
          apikey: SERVICE_KEY,
          Authorization: `Bearer ${SERVICE_KEY}`,
        },
      },
    );
    const text = await res.text();
    if (!res.ok) {
      console.error("get-my-orders failed", res.status, text.slice(0, 300));
      return json({ error: "internal_error" }, 500);
    }
    return json({ orders: JSON.parse(text || "[]") });
  } catch (e) {
    console.error("get-my-orders failed", e);
    return json({ error: "internal_error" }, 500);
  }
});
