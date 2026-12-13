export type WatchType = "keyword" | "user";
export type SortMode = "newest" | "oldest" | "unread";
export type Platform = "x" | "facebook";
export type Role = "forer" | "noam";

export interface WatchRow {
  id: string;
  platform: Platform;
  type: WatchType;
  title: string;
  query: string;
  exclude: string[];
  active: boolean;
  /** Present for Forer only. */
  telegram?: boolean;
  /** Present for Forer only. */
  shared?: boolean;
  position: number;
  lastCheck: number;
  lastError: string | null;
}

export interface TweetRow {
  id: string;
  w: string;
  name: string;
  handle: string;
  text: string;
  ts: number;
  /** Unread for the signed-in user. */
  unread: boolean;
  media: boolean;
  url: string;
  tweetId?: string;
}

export interface RunStatus {
  state: "running" | "completed" | "failed";
  startedAt: number;
  completedAt: number | null;
  checked: number;
  inserted: number;
  failed: number;
  message: string | null;
}

export interface Board {
  role?: Role;
  platform?: Platform;
  watches: WatchRow[];
  tweets: TweetRow[];
  runStatus?: RunStatus | null;
  /** When the site last asked GitHub to search this board. */
  lastDispatchAt?: number | null;
  /** A GitHub token is saved, so "search now" and the reliable schedule work. */
  canSearchNow?: boolean;
}

export interface WatchDraft {
  id?: string;
  platform: Platform;
  type: WatchType;
  title: string;
  query: string;
  exclude: string;
  active: boolean;
  telegram: boolean;
  shared: boolean;
}

export interface ApifySettings {
  configured: boolean;
  last4: string | null;
  updatedAt: number | null;
  username: string | null;
  lastRun: {
    at: number;
    source: "site" | "github-secret" | "none";
    ok: boolean;
    code: string | null;
    detail: string | null;
  } | null;
}

export interface TelegramSettings {
  configured: boolean;
  botUsername: string | null;
  connected: boolean;
  chatTitle: string | null;
  updatedAt: number | null;
  lastError: string | null;
  lastErrorAt: number | null;
  lastSentAt: number | null;
}

export interface FacebookSettings {
  configured: boolean;
  login: string | null;
  updatedAt: number | null;
  sessionSaved: boolean;
  sessionSavedAt: number | null;
  lastRun: { at: number; ok: boolean; code: string; detail: string | null } | null;
  lastSuccessAt: number | null;
}

export interface AllSettings {
  apify: ApifySettings;
  telegram: TelegramSettings;
  facebook: FacebookSettings;
  passwords: { forerUpdatedAt: number | null; noamUpdatedAt: number | null };
  github: GithubSettings;
}

export interface GithubSettings {
  configured: boolean;
  login: string | null;
  last4: string | null;
  updatedAt: number | null;
  lastError: string | null;
  lastErrorAt: number | null;
  lastDispatch: Partial<Record<Platform, { at: number; reason: "schedule" | "manual" }>>;
}
