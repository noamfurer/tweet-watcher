import { readEncrypted, writeEncrypted } from "./storage.mts";
import { sendNotice } from "./telegram.mts";

const KEY = "facebook-settings.v1";

export type FacebookRunCode = "ok" | "no-credentials" | "login-failed" | "checkpoint" | "blocked" | "error";

export interface FacebookRunReport {
  at: number;
  ok: boolean;
  code: FacebookRunCode;
  detail: string | null;
}

export interface SessionCookie {
  name: string;
  value: string;
  domain: string;
  path: string;
  expires: number;
  httpOnly: boolean;
  secure: boolean;
  sameSite: "Strict" | "Lax" | "None";
}

interface StoredFacebookSettings {
  login: string | null;
  password: string | null;
  cookies: SessionCookie[] | null;
  updatedAt: number | null;
  sessionSavedAt: number | null;
  lastRun: FacebookRunReport | null;
  lastSuccessAt: number | null;
}

const EMPTY: StoredFacebookSettings = {
  login: null,
  password: null,
  cookies: null,
  updatedAt: null,
  sessionSavedAt: null,
  lastRun: null,
  lastSuccessAt: null,
};

async function readSettings(): Promise<StoredFacebookSettings> {
  return { ...EMPTY, ...(await readEncrypted<Partial<StoredFacebookSettings>>(KEY, {})) };
}

async function patchSettings(patch: Partial<StoredFacebookSettings>) {
  await writeEncrypted(KEY, { ...(await readSettings()), ...patch });
}

function maskLogin(login: string) {
  if (login.includes("@")) {
    const [user, domain] = login.split("@");
    return `${user!.slice(0, 2)}***@${domain}`;
  }
  return `***${login.slice(-3)}`;
}

/** What the browser may see. Never the password or the session. */
export async function publicFacebookSettings() {
  const s = await readSettings();
  return {
    configured: Boolean(s.login && s.password),
    login: s.login ? maskLogin(s.login) : null,
    updatedAt: s.updatedAt,
    sessionSaved: Boolean(s.cookies?.length),
    sessionSavedAt: s.sessionSavedAt,
    lastRun: s.lastRun,
    lastSuccessAt: s.lastSuccessAt,
  };
}

export async function saveFacebookCredentials(loginValue: unknown, passwordValue: unknown) {
  const login = String(loginValue ?? "").trim();
  const password = String(passwordValue ?? "");
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(login) && !/^\+?\d[\d\s-]{6,18}$/.test(login)) {
    throw new Error("צריך להזין כתובת מייל או מספר טלפון של חשבון הפייסבוק");
  }
  if (password.length < 6 || password.length > 200) throw new Error("הסיסמה לא נראית תקינה");
  // A new account starts with a fresh sign-in.
  await patchSettings({ login, password, cookies: null, sessionSavedAt: null, updatedAt: Date.now(), lastRun: null });
}

export async function clearFacebookSession() {
  await patchSettings({ cookies: null, sessionSavedAt: null });
}

export async function clearFacebookCredentials() {
  await writeEncrypted(KEY, { ...EMPTY, updatedAt: Date.now() });
}

/** Only the verified Facebook workflow receives this. */
export async function facebookCredentialsForWorkflow() {
  const s = await readSettings();
  return { login: s.login, password: s.password, cookies: s.cookies ?? [] };
}

function cleanCookies(value: unknown): SessionCookie[] | null {
  if (!Array.isArray(value)) return null;
  const cookies = value.flatMap((raw) => {
    if (!raw || typeof raw !== "object") return [];
    const c = raw as Record<string, unknown>;
    const domain = String(c.domain ?? "");
    if (!/(^|\.)facebook\.com$/.test(domain.replace(/^\./, ""))) return [];
    const sameSite = c.sameSite === "Strict" || c.sameSite === "None" ? c.sameSite : "Lax";
    return [{
      name: String(c.name ?? "").slice(0, 200),
      value: String(c.value ?? "").slice(0, 4000),
      domain,
      path: String(c.path ?? "/").slice(0, 200),
      expires: Number(c.expires ?? -1),
      httpOnly: c.httpOnly === true,
      secure: c.secure !== false,
      sameSite,
    } as SessionCookie];
  }).slice(0, 60);
  return cookies.length ? cookies : null;
}

const NOTICES: Partial<Record<FacebookRunCode, string>> = {
  "no-credentials": "⚠️ <b>פייסבוק</b>: לא הוגדר חשבון לסריקה. אפשר להוסיף אותו במסך ההגדרות באתר.",
  "login-failed": "⚠️ <b>פייסבוק</b>: ההתחברות נכשלה. כדאי לבדוק את המייל והסיסמה במסך ההגדרות.",
  checkpoint: "⚠️ <b>פייסבוק מבקש לאשר את ההתחברות</b>. היכנס לחשבון הסריקה מהטלפון, אשר את ההתחברות (\"זה הייתי אני\"), ואז לחץ באתר על \"התחברות מחדש\" בהגדרות.",
  blocked: "⚠️ <b>פייסבוק חסם זמנית את החשבון לחיפוש</b>. הסריקה תנסה שוב בהמשך.",
};

/** Records how the workflow went, keeps the fresh session, and tells Forer once when it breaks or recovers. */
export async function recordFacebookRun(input: { ok?: unknown; code?: unknown; detail?: unknown; cookies?: unknown }) {
  const before = await readSettings();
  const codes: FacebookRunCode[] = ["ok", "no-credentials", "login-failed", "checkpoint", "blocked", "error"];
  const code = codes.find((value) => value === input.code) ?? (input.ok === true ? "ok" : "error");
  const ok = code === "ok";
  const report: FacebookRunReport = {
    at: Date.now(),
    ok,
    code,
    detail: ok ? null : String(input.detail ?? "").slice(0, 200) || null,
  };
  const cookies = cleanCookies(input.cookies);
  await patchSettings({
    lastRun: report,
    ...(ok ? { lastSuccessAt: report.at } : {}),
    ...(cookies ? { cookies, sessionSavedAt: report.at } : {}),
    ...(code === "login-failed" ? { cookies: null, sessionSavedAt: null } : {}),
  });
  const previous = before.lastRun?.code ?? "ok";
  if (previous !== code) {
    if (!ok && NOTICES[code]) await sendNotice(NOTICES[code]!);
    if (ok && before.lastRun && !before.lastRun.ok) await sendNotice("✅ <b>פייסבוק</b>: הסריקה חזרה לעבוד.");
  }
  return report;
}
