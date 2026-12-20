import { randomUUID } from "node:crypto";
import {
  acquireLease,
  readItems,
  readWatches,
  releaseLease,
  writeIngestStatus,
  writeItems,
  writeWatches,
  type Platform,
  type StoredTweet,
} from "./storage.mts";
import { apifyErrorMessage } from "./apify-settings.mts";
import { sendAlerts } from "./telegram.mts";
import { matchesQuery } from "./relevance.mts";

export interface ExternalTweet {
  tweetId: string;
  authorName: string;
  handle: string;
  body: string;
  postedAt: string;
  media: boolean;
  url: string;
}

export interface ExternalWatchResult {
  watchId: string;
  tweets?: ExternalTweet[];
  error?: string;
}

function clean(value: unknown, max: number) {
  return String(value ?? "").trim().slice(0, max);
}

function postedAt(value: unknown) {
  const posted = new Date(String(value ?? ""));
  const now = Date.now();
  // Unknown or future times fall back to "now", the moment the item was found.
  return Number.isNaN(posted.getTime()) || posted.getTime() > now + 5 * 60_000 ? new Date(now) : posted;
}

function normalizeTweet(value: ExternalTweet): ExternalTweet | null {
  const tweetId = clean(value.tweetId, 80);
  if (!/^\d{8,}$/.test(tweetId)) return null;
  const handle = clean(value.handle, 80).replace(/^@?/, "@");
  const url = clean(value.url, 500);
  return {
    tweetId,
    authorName: clean(value.authorName, 180) || handle || "לא ידוע",
    handle,
    body: clean(value.body, 5_000),
    postedAt: postedAt(value.postedAt).toISOString(),
    media: value.media === true,
    url: /^https:\/\/(?:x|twitter)\.com\//i.test(url)
      ? url
      : `https://x.com/${handle.replace(/^@/, "")}/status/${tweetId}`,
  };
}

function normalizePost(value: ExternalTweet): ExternalTweet | null {
  const tweetId = clean(value.tweetId, 160);
  if (!/^[A-Za-z0-9_:.\-]{2,160}$/.test(tweetId)) return null;
  const url = clean(value.url, 600);
  if (!/^https:\/\/(?:www\.|web\.|m\.)?facebook\.com\//i.test(url)) return null;
  return {
    tweetId,
    authorName: clean(value.authorName, 180) || "פייסבוק",
    handle: "",
    body: clean(value.body, 5_000),
    postedAt: postedAt(value.postedAt).toISOString(),
    media: value.media === true,
    url: url.replace(/^https:\/\/(?:web\.|m\.)?facebook\.com\//i, "https://www.facebook.com/"),
  };
}

function errorMessage(platform: Platform, code: string) {
  if (platform === "x") return apifyErrorMessage(code);
  switch (code) {
    case "checkpoint":
      return "פייסבוק מבקש לאשר את ההתחברות. פרטים בלשונית הגדרות";
    case "login-failed":
      return "ההתחברות לפייסבוק נכשלה. אפשר לבדוק את הפרטים בלשונית הגדרות";
    case "no-credentials":
      return "לא הוגדר חשבון פייסבוק לסריקה. אפשר להוסיף אותו בלשונית הגדרות";
    case "blocked":
      return "פייסבוק חסם זמנית את החיפוש; יתבצע ניסיון נוסף";
    case "no-results":
      return "דף החיפוש של פייסבוק נטען בלי תוצאות. ייתכן שמבנה הדף השתנה";
    default:
      return "החיפוש בפייסבוק נכשל בהרצה האחרונה; יתבצע ניסיון נוסף";
  }
}

export async function ingestExternalResults(input: ExternalWatchResult[], platform: Platform = "x") {
  if (!(await acquireLease(3 * 60, platform))) return { skipped: true, checked: 0, inserted: 0, failed: 0, alerted: 0 };
  const startedAt = Date.now();
  await writeIngestStatus({ state: "running", startedAt, completedAt: null, checked: 0, inserted: 0, failed: 0, message: null }, platform);
  try {
    const [watches, currentItems] = await Promise.all([readWatches(), readItems(platform)]);
    const active = new Map(watches
      .filter((watch) => watch.active && watch.platform === platform)
      .map((watch) => [watch.id, watch]));
    const updates = new Map<string, { lastCheck: number; lastError: string | null }>();
    const additions: StoredTweet[] = [];
    const normalize = platform === "facebook" ? normalizePost : normalizeTweet;
    let checked = 0;
    let failed = 0;

    for (const result of input.slice(0, 12)) {
      const watch = active.get(clean(result.watchId, 80));
      if (!watch) continue;
      checked += 1;
      if (result.error) {
        failed += 1;
        updates.set(watch.id, { lastCheck: Date.now(), lastError: errorMessage(platform, clean(result.error, 40)) });
        continue;
      }

      const excludes = watch.exclude.map((value) => value.toLowerCase()).filter(Boolean);
      for (const raw of (Array.isArray(result.tweets) ? result.tweets : []).slice(0, 60)) {
        const item = normalize(raw);
        if (!item) continue;
        if (excludes.some((value) => `${item.body} ${item.handle} ${item.authorName}`.toLowerCase().includes(value))) continue;
        // Facebook search is loose; keep only posts that really mention the search.
        if (platform === "facebook" && !matchesQuery(watch.query, item.body, item.authorName)) continue;
        additions.push({
          id: randomUUID(),
          w: watch.id,
          tweetId: item.tweetId,
          name: item.authorName,
          handle: item.handle,
          text: item.body,
          ts: new Date(item.postedAt).getTime(),
          unreadF: true,
          unreadN: true,
          media: item.media,
          url: item.url,
        });
      }
      updates.set(watch.id, { lastCheck: Date.now(), lastError: null });
    }

    // Clear out unrelated posts collected before the word check existed.
    const kept = platform === "facebook"
      ? currentItems.filter((item) => {
        const watch = watches.find((candidate) => candidate.id === item.w);
        return !watch || matchesQuery(watch.query, item.text, item.name);
      })
      : currentItems;
    const seen = new Set(kept.map((item) => `${item.w}:${item.tweetId}`));
    const fresh = additions.filter((item) => {
      const key = `${item.w}:${item.tweetId}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    await Promise.all([
      writeItems(platform, [...fresh, ...kept].sort((a, b) => b.ts - a.ts)),
      writeWatches(watches.map((watch) => ({ ...watch, ...(updates.get(watch.id) ?? {}) }))),
    ]);

    // A watch's first collection is a backfill, so it fills the board without alerting.
    const alerts = fresh.flatMap((item) => {
      const watch = active.get(item.w);
      return watch?.telegram && watch.lastCheck > 0 ? [{ watchTitle: watch.title, platform, item }] : [];
    });
    const alerted = await sendAlerts(alerts).catch(() => 0);

    await writeIngestStatus({
      state: "completed",
      startedAt,
      completedAt: Date.now(),
      checked,
      inserted: fresh.length,
      failed,
      message: null,
    }, platform);
    return { skipped: false, checked, inserted: fresh.length, failed, alerted };
  } catch (error) {
    await writeIngestStatus({
      state: "failed",
      startedAt,
      completedAt: Date.now(),
      checked: 0,
      inserted: 0,
      failed: 0,
      message: "קליטת התוצאות נכשלה",
    }, platform);
    throw error;
  } finally {
    await releaseLease(platform);
  }
}
