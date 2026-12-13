import type { Context } from "@netlify/functions";
import { randomUUID } from "node:crypto";
import { createSessionCookie, requireSession, type Session } from "./_shared/auth.mts";
import { json, safeError } from "./_shared/http.mts";
import {
  readIngestStatus,
  readItems,
  readWatches,
  writeItems,
  writeWatches,
  type Platform,
  type StoredTweet,
  type StoredWatch,
  type WatchType,
} from "./_shared/storage.mts";
import {
  cleanToken,
  clearApifyToken,
  inspectApifyToken,
  publicApifySettings,
  readApifyToken,
  saveApifyToken,
} from "./_shared/apify-settings.mts";
import {
  cleanBotToken,
  clearTelegram,
  detectChat,
  publicTelegramSettings,
  saveBotToken,
  sendTest,
} from "./_shared/telegram.mts";
import {
  clearFacebookCredentials,
  clearFacebookSession,
  publicFacebookSettings,
  saveFacebookCredentials,
} from "./_shared/facebook-settings.mts";
import { passwordInfo, setForerPassword, setNoamPassword } from "./_shared/users.mts";
import {
  cleanGithubToken,
  clearGithubToken,
  dispatchWorkflow,
  hasGithubToken,
  lastDispatch,
  MANUAL_COOLDOWN_MS,
  publicGithubSettings,
  saveGithubToken,
} from "./_shared/github-dispatch.mts";

type Payload = Record<string, unknown>;

class HttpError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

function asString(value: unknown, max = 500) {
  return String(value ?? "").trim().slice(0, max);
}

function asStringArray(value: unknown) {
  return Array.isArray(value) ? value.map((item) => asString(item, 100)).filter(Boolean).slice(0, 30) : [];
}

const asPlatform = (value: unknown): Platform => value === "facebook" ? "facebook" : "x";

function requireForer(session: Session) {
  if (session.role !== "forer") throw new HttpError(403, "אין הרשאה לפעולה הזו");
}

/** The watches a user may see: Noam Adi gets only the ones Forer opened to her. */
function visibleWatches(watches: StoredWatch[], platform: Platform, session: Session) {
  return watches
    .filter((watch) => watch.platform === platform && (session.role === "forer" || watch.shared))
    .sort((a, b) => a.position - b.position);
}

/** Each user has their own read marks; the client sees only its own as `unread`. */
function itemForClient(item: StoredTweet, session: Session) {
  const { unreadF, unreadN, ...rest } = item;
  return { ...rest, unread: session.role === "forer" ? unreadF : unreadN };
}

function watchForClient(watch: StoredWatch, session: Session) {
  if (session.role === "forer") return watch;
  const { telegram: _telegram, shared: _shared, ...rest } = watch;
  return rest;
}

const flagFor = (session: Session) => session.role === "forer" ? "unreadF" : "unreadN";

async function settingsSnapshot() {
  const [apify, telegram, facebook, passwords, github] = await Promise.all([
    publicApifySettings(),
    publicTelegramSettings(),
    publicFacebookSettings(),
    passwordInfo(),
    publicGithubSettings(),
  ]);
  return { apify, telegram, facebook, passwords, github };
}

export default async (request: Request, _context: Context) => {
  try {
    const session = await requireSession(request);
    if (session.mustChange) throw new HttpError(403, "צריך לקבוע סיסמה חדשה לפני שממשיכים");

    if (request.method === "GET") {
      const platform = asPlatform(new URL(request.url).searchParams.get("platform"));
      const [watches, items, runStatus, dispatched, canSearchNow] = await Promise.all([
        readWatches(), readItems(platform), readIngestStatus(platform), lastDispatch(platform), hasGithubToken(),
      ]);
      const visible = visibleWatches(watches, platform, session);
      const ids = new Set(visible.map((watch) => watch.id));
      return json({
        role: session.role,
        platform,
        watches: visible.map((watch) => watchForClient(watch, session)),
        tweets: items.filter((item) => ids.has(item.w)).map((item) => itemForClient(item, session)),
        runStatus,
        lastDispatchAt: dispatched?.at ?? null,
        canSearchNow,
      });
    }
    if (request.method !== "POST") return json({ error: "Method not allowed" }, 405);
    const body = await request.json().catch(() => ({})) as { action?: string; payload?: Payload };
    const action = asString(body.action, 60);
    const payload = body.payload ?? {};
    const platform = asPlatform(payload.platform);

    /* ---------- read marks: both users, each on their own flag ---------- */

    if (action === "setTweetUnread" || action === "setManyUnread") {
      const watches = await readWatches();
      const allowed = new Set(visibleWatches(watches, platform, session).map((watch) => watch.id));
      const flag = flagFor(session);
      const unread = payload.unread === true;
      const items = await readItems(platform);
      if (action === "setTweetUnread") {
        const id = asString(payload.id, 80);
        await writeItems(platform, items.map((item) => item.id === id && allowed.has(item.w) ? { ...item, [flag]: unread } : item));
      } else {
        const watchId = asString(payload.watchId, 80);
        await writeItems(platform, items.map((item) =>
          allowed.has(item.w) && (!watchId || item.w === watchId) ? { ...item, [flag]: unread } : item));
      }
      return json({ ok: true });
    }

    if (action === "runCheck") {
      return json({ queued: true, mode: "github-schedule" });
    }

    // "Search now": either user may press it; a short cooldown keeps it from piling up runs.
    if (action === "searchNow") {
      if (!(await hasGithubToken())) {
        throw new HttpError(409, session.role === "forer"
          ? "כדי להפעיל חיפוש מהאתר צריך לחבר את GitHub. אפשר לעשות את זה בלשונית הגדרות."
          : "החיפוש הידני עוד לא הוגדר. החיפוש האוטומטי ממשיך כרגיל.");
      }
      if (platform === "facebook" && !(await publicFacebookSettings()).configured) {
        throw new HttpError(409, "לא הוגדר חשבון פייסבוק לסריקה.");
      }
      const last = await lastDispatch(platform);
      const wait = last ? last.at + MANUAL_COOLDOWN_MS[platform] - Date.now() : 0;
      if (wait > 0) {
        return json({ started: false, alreadyRunning: true, startedAt: last!.at, waitSeconds: Math.ceil(wait / 1000) });
      }
      await dispatchWorkflow(platform, "manual");
      return json({ started: true, startedAt: Date.now() });
    }

    /* ---------- everything below is Forer's ---------- */
    requireForer(session);

    if (action === "saveWatch") {
      const watches = await readWatches();
      const id = asString(payload.id, 80) || randomUUID();
      const query = asString(payload.query, 500);
      if (!query) return json({ error: "שאילתה ריקה" }, 400);
      const existing = watches.find((watch) => watch.id === id);
      const watchPlatform = existing?.platform ?? platform;
      // Facebook watches are keyword searches only.
      const type: WatchType = watchPlatform === "x" && payload.type === "user" ? "user" : "keyword";
      const next: StoredWatch = {
        id,
        platform: watchPlatform,
        type,
        title: asString(payload.title, 160) || query,
        query,
        exclude: asStringArray(payload.exclude),
        active: payload.active !== false,
        telegram: payload.telegram === true,
        shared: payload.shared !== false,
        position: existing?.position ?? watches.reduce((max, watch) => Math.max(max, watch.position + 1), 0),
        lastCheck: existing?.lastCheck ?? 0,
        lastError: existing?.lastError ?? null,
      };
      const result = existing ? watches.map((watch) => watch.id === id ? next : watch) : [...watches, next];
      await writeWatches(result);
      return json({ id });
    }

    if (action === "deleteWatch") {
      const id = asString(payload.id, 80);
      const watches = await readWatches();
      const target = watches.find((watch) => watch.id === id);
      if (!target) return json({ ok: true });
      const items = await readItems(target.platform);
      await Promise.all([
        writeWatches(watches.filter((watch) => watch.id !== id)),
        writeItems(target.platform, items.filter((item) => item.w !== id)),
      ]);
      return json({ ok: true });
    }

    if (action === "setWatchActive" || action === "setWatchFlag") {
      const id = asString(payload.id, 80);
      const field = action === "setWatchActive" ? "active" : payload.field;
      if (field !== "active" && field !== "telegram" && field !== "shared") return json({ error: "שדה לא מוכר" }, 400);
      const value = action === "setWatchActive" ? payload.active === true : payload.value === true;
      const watches = await readWatches();
      await writeWatches(watches.map((watch) => watch.id === id ? { ...watch, [field]: value } : watch));
      return json({ ok: true });
    }

    if (action === "moveWatch") {
      const id = asString(payload.id, 80);
      const direction = Number(payload.direction) < 0 ? -1 : 1;
      const watches = (await readWatches()).sort((a, b) => a.position - b.position);
      const target = watches.find((watch) => watch.id === id);
      if (target) {
        // Swap with the neighbour on the same board.
        const lane = watches.filter((watch) => watch.platform === target.platform);
        const index = lane.findIndex((watch) => watch.id === id);
        const other = lane[index + direction];
        if (other) {
          const [a, b] = [target.position, other.position];
          await writeWatches(watches.map((watch) =>
            watch.id === target.id ? { ...watch, position: b } : watch.id === other.id ? { ...watch, position: a } : watch));
        }
      }
      return json({ ok: true });
    }

    /* ---------- settings ---------- */

    if (action === "getSettings") return json(await settingsSnapshot());

    if (action === "getApifySettings") return json(await publicApifySettings());

    if (action === "saveApifyToken") {
      const token = cleanToken(payload.token);
      const info = await inspectApifyToken(token);
      await saveApifyToken(token, info.username);
      return json({ ...(await publicApifySettings()), usage: info });
    }

    if (action === "testApifyToken") {
      const token = await readApifyToken();
      if (!token) return json({ error: "לא נשמר מפתח באתר. המערכת משתמשת במפתח שמוגדר ב-GitHub, אם יש כזה." }, 400);
      const info = await inspectApifyToken(token);
      return json({ ...(await publicApifySettings()), usage: info });
    }

    if (action === "clearApifyToken") {
      await clearApifyToken();
      return json(await publicApifySettings());
    }

    if (action === "saveTelegramToken") {
      await saveBotToken(cleanBotToken(payload.token));
      return json(await settingsSnapshot());
    }

    if (action === "detectTelegramChat") {
      await detectChat();
      return json(await settingsSnapshot());
    }

    if (action === "testTelegram") {
      await sendTest();
      return json(await settingsSnapshot());
    }

    if (action === "clearTelegram") {
      await clearTelegram();
      return json(await settingsSnapshot());
    }

    if (action === "saveFacebookAccount") {
      await saveFacebookCredentials(payload.login, payload.password);
      return json(await settingsSnapshot());
    }

    if (action === "resetFacebookSession") {
      await clearFacebookSession();
      return json(await settingsSnapshot());
    }

    if (action === "clearFacebookAccount") {
      await clearFacebookCredentials();
      return json(await settingsSnapshot());
    }

    if (action === "saveGithubToken") {
      await saveGithubToken(cleanGithubToken(payload.token));
      return json(await settingsSnapshot());
    }

    if (action === "clearGithubToken") {
      await clearGithubToken();
      return json(await settingsSnapshot());
    }

    if (action === "changeForerPassword") {
      const version = await setForerPassword(String(payload.next ?? ""), String(payload.current ?? ""));
      // The old session is now outdated; hand this browser a fresh one.
      return json(await settingsSnapshot(), 200, { "Set-Cookie": await createSessionCookie("forer", version) });
    }

    if (action === "setNoamPassword") {
      await setNoamPassword(String(payload.next ?? ""));
      return json(await settingsSnapshot());
    }

    return json({ error: "פעולה לא מוכרת" }, 400);
  } catch (error) {
    if (error instanceof HttpError) return json({ error: error.message }, error.status);
    const unauthorized = error instanceof Error && /Unauthorized/.test(error.message);
    return json({ error: safeError(error) }, unauthorized ? 401 : 500);
  }
};
