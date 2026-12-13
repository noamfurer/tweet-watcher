import { readEncrypted, writeEncrypted, type Platform, type StoredTweet } from "./storage.mts";

const KEY = "telegram-settings.v1";
const API = "https://api.telegram.org";
const MAX_ALERTS_PER_RUN = 10;

interface TelegramSettings {
  token: string | null;
  botUsername: string | null;
  chatId: string | null;
  chatTitle: string | null;
  updatedAt: number | null;
  lastError: string | null;
  lastErrorAt: number | null;
  lastSentAt: number | null;
}

const EMPTY: TelegramSettings = {
  token: null,
  botUsername: null,
  chatId: null,
  chatTitle: null,
  updatedAt: null,
  lastError: null,
  lastErrorAt: null,
  lastSentAt: null,
};

async function readSettings(): Promise<TelegramSettings> {
  return { ...EMPTY, ...(await readEncrypted<Partial<TelegramSettings>>(KEY, {})) };
}

async function patchSettings(patch: Partial<TelegramSettings>) {
  await writeEncrypted(KEY, { ...(await readSettings()), ...patch });
}

/** What the browser may see. Never the token. */
export async function publicTelegramSettings() {
  const s = await readSettings();
  return {
    configured: Boolean(s.token),
    botUsername: s.botUsername,
    connected: Boolean(s.token && s.chatId),
    chatTitle: s.chatTitle,
    updatedAt: s.updatedAt,
    lastError: s.lastError,
    lastErrorAt: s.lastErrorAt,
    lastSentAt: s.lastSentAt,
  };
}

async function call(token: string, method: string, body?: Record<string, unknown>) {
  const response = await fetch(`${API}/bot${token}/${method}`, {
    method: body ? "POST" : "GET",
    headers: body ? { "content-type": "application/json" } : {},
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(6_000),
  });
  const payload = await response.json().catch(() => ({})) as { ok?: boolean; result?: any; description?: string };
  return { status: response.status, ok: payload.ok === true, result: payload.result, description: payload.description ?? "" };
}

export function cleanBotToken(value: unknown) {
  const token = String(value ?? "").trim();
  if (!/^\d{5,15}:[A-Za-z0-9_-]{25,60}$/.test(token)) {
    throw new Error("הטוקן לא נראה כמו טוקן של בוט טלגרם (מספר, נקודתיים ואחריהם רצף אותיות)");
  }
  return token;
}

export async function saveBotToken(token: string) {
  const me = await call(token, "getMe").catch(() => null);
  if (!me) throw new Error("לא ניתן להתחבר לטלגרם כרגע. נסה שוב בעוד דקה.");
  if (!me.ok) throw new Error("טלגרם דחה את הטוקן. ודא שהעתקת אותו במלואו מ-BotFather.");
  const current = await readSettings();
  const sameBot = current.token?.split(":")[0] === token.split(":")[0];
  await patchSettings({
    token,
    botUsername: me.result?.username ? `@${me.result.username}` : null,
    chatId: sameBot ? current.chatId : null,
    chatTitle: sameBot ? current.chatTitle : null,
    updatedAt: Date.now(),
    lastError: null,
    lastErrorAt: null,
  });
}

/** Finds the chat of the latest message sent to the bot, so nobody has to look up a chat ID. */
export async function detectChat() {
  const s = await readSettings();
  if (!s.token) throw new Error("קודם צריך לשמור טוקן של בוט");
  const updates = await call(s.token, "getUpdates", { limit: 50, allowed_updates: ["message", "my_chat_member"] });
  if (updates.status === 409) {
    throw new Error("הבוט מחובר ל-webhook של שירות אחר, ולכן אי אפשר לזהות את הצ'אט. עדיף ליצור בוט חדש לאתר הזה.");
  }
  if (!updates.ok || !Array.isArray(updates.result)) throw new Error("לא הצלחתי לקרוא הודעות מהבוט");
  const chats = updates.result
    .map((u: any) => u.message?.chat ?? u.my_chat_member?.chat)
    .filter((chat: any) => chat && (typeof chat.id === "number" || typeof chat.id === "string"));
  const chat = chats.at(-1);
  if (!chat) {
    throw new Error(`לא נמצאה הודעה. פתח בטלגרם את ${s.botUsername ?? "הבוט"}, לחץ Start ושלח לו "שלום", ואז לחץ שוב.`);
  }
  const title = chat.type === "private"
    ? [chat.first_name, chat.last_name].filter(Boolean).join(" ") || (chat.username ? `@${chat.username}` : "צ'אט פרטי")
    : chat.title || "קבוצה";
  await patchSettings({ chatId: String(chat.id), chatTitle: String(title), updatedAt: Date.now(), lastError: null });
  await send("✅ <b>הבוט חובר ללוח המעקב</b>\nמעכשיו יגיעו לכאן התראות על המעקבים שסימנת.");
}

export async function clearTelegram() {
  await writeEncrypted(KEY, { ...EMPTY, updatedAt: Date.now() });
}

async function send(html: string) {
  const s = await readSettings();
  if (!s.token || !s.chatId) return false;
  const result = await call(s.token, "sendMessage", {
    chat_id: s.chatId,
    text: html,
    parse_mode: "HTML",
    link_preview_options: { is_disabled: true },
  }).catch((error) => ({ ok: false, status: 0, description: error instanceof Error ? error.message : "" }));
  if (!result.ok) {
    await patchSettings({ lastError: `שליחה נכשלה${result.description ? `: ${result.description}` : ""}`.slice(0, 200), lastErrorAt: Date.now() });
    return false;
  }
  await patchSettings({ lastSentAt: Date.now(), lastError: null, lastErrorAt: null });
  return true;
}

export async function sendTest() {
  const s = await readSettings();
  if (!s.token || !s.chatId) throw new Error("הבוט עוד לא מחובר לצ'אט");
  if (!await send("🔔 <b>הודעת בדיקה</b> מלוח המעקב. הכל מחובר.")) throw new Error("השליחה נכשלה. בדוק שהבוט לא נחסם בטלגרם.");
}

export function escapeHtml(value: string) {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function timeIL(ts: number) {
  return new Intl.DateTimeFormat("he-IL", { timeZone: "Asia/Jerusalem", hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(ts));
}

function dayIL(ts: number) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jerusalem" }).format(new Date(ts));
}

function dateIL(ts: number) {
  return new Intl.DateTimeFormat("he-IL", { timeZone: "Asia/Jerusalem", day: "2-digit", month: "2-digit" }).format(new Date(ts));
}

/** "התראה על ___ שפורסמה בשעה ___", then who posted, the text, and the link. */
export function formatAlert(watchTitle: string, platform: Platform, item: StoredTweet, now = Date.now()) {
  const when = dayIL(item.ts) === dayIL(now) ? timeIL(item.ts) : `${timeIL(item.ts)} (${dateIL(item.ts)})`;
  const kind = platform === "facebook" ? "פוסט בפייסבוק" : "ציוץ ב-X";
  const who = [item.name, platform === "x" ? item.handle : ""].filter(Boolean).join(" ");
  const text = item.text.length > 700 ? `${item.text.slice(0, 700)}…` : item.text;
  return [
    `🔔 התראה על <b>${escapeHtml(watchTitle)}</b> שפורסמה בשעה ${when}`,
    `${kind}${who ? ` · ${escapeHtml(who)}` : ""}`,
    "",
    escapeHtml(text || "(ללא טקסט)"),
    "",
    escapeHtml(item.url),
  ].join("\n");
}

/** Sends alerts for new items, oldest first, capped per run so a burst can't flood the chat. */
export async function sendAlerts(alerts: Array<{ watchTitle: string; platform: Platform; item: StoredTweet }>) {
  if (alerts.length === 0) return 0;
  const s = await readSettings();
  if (!s.token || !s.chatId) return 0;
  const ordered = [...alerts].sort((a, b) => a.item.ts - b.item.ts);
  let sent = 0;
  for (const alert of ordered.slice(0, MAX_ALERTS_PER_RUN)) {
    if (await send(formatAlert(alert.watchTitle, alert.platform, alert.item))) sent += 1;
    else break;
  }
  const rest = ordered.length - MAX_ALERTS_PER_RUN;
  if (rest > 0 && sent === MAX_ALERTS_PER_RUN) await send(`➕ ועוד ${rest} התראות חדשות. אפשר לראות את כולן בלוח.`);
  return sent;
}

/** A plain notice to the bot, for example when Facebook asks to confirm the sign-in. */
export async function sendNotice(html: string) {
  return send(html);
}
