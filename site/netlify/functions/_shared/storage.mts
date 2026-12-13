import { getStore } from "@netlify/blobs";
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { getRuntimeSecrets } from "./runtime-secrets.mts";

export type WatchType = "keyword" | "user";
export type Platform = "x" | "facebook";
export type Role = "forer" | "noam";

export interface StoredWatch {
  id: string;
  platform: Platform;
  type: WatchType;
  title: string;
  query: string;
  exclude: string[];
  active: boolean;
  /** Send each new item of this watch to the Telegram bot. */
  telegram: boolean;
  /** Visible on Noam Adi's board. */
  shared: boolean;
  position: number;
  lastCheck: number;
  lastError: string | null;
}

/** One collected item: a tweet on the X board, a post on the Facebook board. */
export interface StoredTweet {
  id: string;
  w: string;
  tweetId: string;
  name: string;
  handle: string;
  text: string;
  ts: number;
  /** Unread for Forer. */
  unreadF: boolean;
  /** Unread for Noam Adi. */
  unreadN: boolean;
  media: boolean;
  url: string;
}

export interface IngestStatus {
  state: "running" | "completed" | "failed";
  startedAt: number;
  completedAt: number | null;
  checked: number;
  inserted: number;
  failed: number;
  message: string | null;
}

interface Envelope {
  v: 1;
  iv: string;
  tag: string;
  data: string;
}

const store = () => getStore({ name: "monitor-private", consistency: "strong" });

async function encryptionKey() {
  const { dataEncryptionKey } = await getRuntimeSecrets();
  const key = Buffer.from(dataEncryptionKey, "hex");
  if (key.length !== 32) throw new Error("DATA_ENCRYPTION_KEY must be 32 bytes");
  return key;
}

async function encrypt(value: unknown) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", await encryptionKey(), iv);
  const plaintext = Buffer.from(JSON.stringify(value), "utf8");
  const data = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const envelope: Envelope = {
    v: 1,
    iv: iv.toString("base64"),
    tag: cipher.getAuthTag().toString("base64"),
    data: data.toString("base64"),
  };
  return JSON.stringify(envelope);
}

async function decrypt<T>(text: string): Promise<T> {
  const envelope = JSON.parse(text) as Envelope;
  const decipher = createDecipheriv("aes-256-gcm", await encryptionKey(), Buffer.from(envelope.iv, "base64"));
  decipher.setAuthTag(Buffer.from(envelope.tag, "base64"));
  const plaintext = Buffer.concat([
    decipher.update(Buffer.from(envelope.data, "base64")),
    decipher.final(),
  ]);
  return JSON.parse(plaintext.toString("utf8")) as T;
}

export async function readEncrypted<T>(key: string, fallback: T): Promise<T> {
  const value = await store().get(key, { type: "text" });
  return value ? await decrypt<T>(value) : fallback;
}

export async function writeEncrypted(key: string, value: unknown) {
  await store().set(key, await encrypt(value), { metadata: { encrypted: true, version: 1 } });
}

/** Older records have no platform/telegram/shared fields: they are X watches that Noam Adi already sees. */
function normalizeWatch(raw: Partial<StoredWatch>): StoredWatch {
  return {
    id: String(raw.id),
    platform: raw.platform === "facebook" ? "facebook" : "x",
    type: raw.type === "user" ? "user" : "keyword",
    title: String(raw.title ?? ""),
    query: String(raw.query ?? ""),
    exclude: Array.isArray(raw.exclude) ? raw.exclude.map(String) : [],
    active: raw.active !== false,
    telegram: raw.telegram === true,
    shared: raw.shared !== false,
    position: Number(raw.position ?? 0),
    lastCheck: Number(raw.lastCheck ?? 0),
    lastError: raw.lastError ?? null,
  };
}

/** Older items carry a single `unread` flag; both users start from it. */
function normalizeItem(raw: Partial<StoredTweet> & { unread?: boolean }): StoredTweet {
  const legacy = raw.unread !== false;
  return {
    id: String(raw.id),
    w: String(raw.w),
    tweetId: String(raw.tweetId ?? ""),
    name: String(raw.name ?? ""),
    handle: String(raw.handle ?? ""),
    text: String(raw.text ?? ""),
    ts: Number(raw.ts ?? 0),
    unreadF: typeof raw.unreadF === "boolean" ? raw.unreadF : legacy,
    unreadN: typeof raw.unreadN === "boolean" ? raw.unreadN : legacy,
    media: raw.media === true,
    url: String(raw.url ?? ""),
  };
}

export const ITEM_LIMIT = 1200;
const itemKey = (platform: Platform) => platform === "facebook" ? "fb-posts.v1" : "tweets.v1";
const statusKey = (platform: Platform) => platform === "facebook" ? "fb-ingest-status.v1" : "ingest-status.v1";
const leaseKey = (platform: Platform) => platform === "facebook" ? "fb-lease.v1" : "lease.v1";

export const readWatches = async () =>
  (await readEncrypted<Partial<StoredWatch>[]>("watches.v1", [])).map(normalizeWatch);
export const writeWatches = (value: StoredWatch[]) => writeEncrypted("watches.v1", value);

export const readItems = async (platform: Platform) =>
  (await readEncrypted<Partial<StoredTweet>[]>(itemKey(platform), [])).map(normalizeItem);
export const writeItems = (platform: Platform, value: StoredTweet[]) =>
  writeEncrypted(itemKey(platform), value.slice(0, ITEM_LIMIT));

/** X board items (kept for the older ingest path). */
export const readTweets = () => readItems("x");
export const writeTweets = (value: StoredTweet[]) => writeItems("x", value);

export const readIngestStatus = (platform: Platform = "x") =>
  readEncrypted<IngestStatus | null>(statusKey(platform), null);
export const writeIngestStatus = (value: IngestStatus, platform: Platform = "x") =>
  writeEncrypted(statusKey(platform), value);

export async function acquireLease(seconds: number, platform: Platform = "x") {
  const now = Date.now();
  const current = await readEncrypted<{ until: number }>(leaseKey(platform), { until: 0 });
  if (current.until > now) return false;
  await writeEncrypted(leaseKey(platform), { until: now + seconds * 1000 });
  return true;
}

export async function releaseLease(platform: Platform = "x") {
  await writeEncrypted(leaseKey(platform), { until: 0 });
}
