import { readEncrypted, writeEncrypted, type Platform } from "./storage.mts";

const KEY = "github-dispatch.v1";
const REPOSITORY = "noamfurer/tweet-watcher";
const API = `https://api.github.com/repos/${REPOSITORY}`;
export const WORKFLOWS: Record<Platform, string> = { x: "watch.yml", facebook: "facebook.yml" };

/** How long the "search now" button waits between presses, per board. */
export const MANUAL_COOLDOWN_MS: Record<Platform, number> = { x: 2 * 60_000, facebook: 5 * 60_000 };

interface DispatchRecord { at: number; reason: "schedule" | "manual" }

interface GithubSettings {
  token: string | null;
  login: string | null;
  updatedAt: number | null;
  lastError: string | null;
  lastErrorAt: number | null;
  last: Partial<Record<Platform, DispatchRecord>>;
}

const EMPTY: GithubSettings = { token: null, login: null, updatedAt: null, lastError: null, lastErrorAt: null, last: {} };

async function readSettings(): Promise<GithubSettings> {
  const stored = await readEncrypted<Partial<GithubSettings>>(KEY, {});
  return { ...EMPTY, ...stored, last: { ...(stored.last ?? {}) } };
}

async function patchSettings(patch: Partial<GithubSettings>) {
  await writeEncrypted(KEY, { ...(await readSettings()), ...patch });
}

/** What the browser may see. Never the token. */
export async function publicGithubSettings() {
  const s = await readSettings();
  return {
    configured: Boolean(s.token),
    login: s.login,
    last4: s.token ? s.token.slice(-4) : null,
    updatedAt: s.updatedAt,
    lastError: s.lastError,
    lastErrorAt: s.lastErrorAt,
    lastDispatch: s.last,
  };
}

export async function lastDispatch(platform: Platform) {
  return (await readSettings()).last[platform] ?? null;
}

export async function hasGithubToken() {
  return Boolean((await readSettings()).token);
}

function headers(token: string) {
  return {
    authorization: `Bearer ${token}`,
    accept: "application/vnd.github+json",
    "x-github-api-version": "2022-11-28",
    "user-agent": "tweetdeckbha-monitor",
  };
}

export function cleanGithubToken(value: unknown) {
  const token = String(value ?? "").trim();
  if (!/^(github_pat_[A-Za-z0-9_]{40,120}|ghp_[A-Za-z0-9]{30,60})$/.test(token)) {
    throw new Error("הטוקן לא נראה כמו טוקן של GitHub (מתחיל ב-github_pat_)");
  }
  return token;
}

/** Checks that the token can see this repository's workflows before saving it. */
export async function saveGithubToken(token: string) {
  const response = await fetch(`${API}/actions/workflows`, { headers: headers(token), signal: AbortSignal.timeout(8_000) })
    .catch(() => null);
  if (!response) throw new Error("לא ניתן להתחבר ל-GitHub כרגע. נסה שוב בעוד דקה.");
  if (response.status === 401) throw new Error("GitHub דחה את הטוקן. ודא שהעתקת אותו במלואו.");
  if (response.status === 404 || response.status === 403) {
    throw new Error("הטוקן לא מורשה למאגר tweet-watcher. ביצירת הטוקן צריך לבחור את המאגר הזה ואת ההרשאה Actions: Read and write.");
  }
  if (!response.ok) throw new Error(`GitHub החזיר שגיאה (${response.status})`);
  const user = await fetch("https://api.github.com/user", { headers: headers(token), signal: AbortSignal.timeout(8_000) })
    .then((r) => r.ok ? r.json() : null).catch(() => null) as { login?: string } | null;
  await patchSettings({ token, login: user?.login ?? null, updatedAt: Date.now(), lastError: null, lastErrorAt: null });
}

export async function clearGithubToken() {
  const s = await readSettings();
  await writeEncrypted(KEY, { ...EMPTY, last: s.last, updatedAt: Date.now() });
}

/** Starts the board's workflow on main. Returns false when no token is saved. */
export async function dispatchWorkflow(platform: Platform, reason: DispatchRecord["reason"]) {
  const s = await readSettings();
  if (!s.token) return false;
  const response = await fetch(`${API}/actions/workflows/${WORKFLOWS[platform]}/dispatches`, {
    method: "POST",
    headers: { ...headers(s.token), "content-type": "application/json" },
    body: JSON.stringify({ ref: "main" }),
    signal: AbortSignal.timeout(8_000),
  }).catch(() => null);
  if (!response || response.status !== 204) {
    const status = response?.status ?? 0;
    const message = status === 401
      ? "הטוקן של GitHub פג או בוטל. צריך ליצור טוקן חדש בהגדרות."
      : status === 403 || status === 404
        ? "לטוקן של GitHub אין הרשאה להפעיל חיפוש (נדרש Actions: Read and write)."
        : "GitHub לא קיבל את בקשת החיפוש. ננסה שוב בבדיקה הבאה.";
    await patchSettings({ lastError: message, lastErrorAt: Date.now() });
    throw new Error(message);
  }
  await patchSettings({
    last: { ...s.last, [platform]: { at: Date.now(), reason } },
    lastError: null,
    lastErrorAt: null,
  });
  return true;
}
