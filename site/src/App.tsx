import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Bell,
  BellOff,
  Check,
  ChevronLeft,
  ChevronRight,
  Eye,
  EyeOff,
  ExternalLink,
  Image as ImageIcon,
  Lock,
  LogOut,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  X,
} from "lucide-react";
import type { Board, Platform, Role, SortMode, TweetRow, WatchDraft, WatchRow } from "./types";
import { Settings } from "./Settings";
import { dateIL, request, timeIL } from "./util";

const EMPTY: Board = { watches: [], tweets: [], runStatus: null };

/** Words that change between the two boards. */
export const TERMS: Record<Platform, {
  board: string;
  subtitle: string;
  item: string;
  items: string;
  original: string;
  search: string;
  empty: string;
  cadence: string;
  everyMinutes: number;
}> = {
  x: {
    board: "לוח טוויטר",
    subtitle: "לוח ניטור ציוצים פרטי",
    item: "ציוץ",
    items: "ציוצים",
    original: "הציוץ המקורי",
    search: "חיפוש בציוצים",
    empty: "אין ציוצים חדשים במעקב הזה",
    cadence: "בדיקה אוטומטית כל 15 דקות, בין 06:00 ל-23:00",
    everyMinutes: 15,
  },
  facebook: {
    board: "לוח פייסבוק",
    subtitle: "לוח ניטור פוסטים פרטי",
    item: "פוסט",
    items: "פוסטים",
    original: "הפוסט המקורי",
    search: "חיפוש בפוסטים",
    empty: "אין פוסטים חדשים במעקב הזה",
    cadence: "בדיקה אוטומטית פעם בשעה, בין 06:00 ל-23:00",
    everyMinutes: 60,
  },
};

function ago(now: number, then: number) {
  if (!then) return "טרם נבדק";
  const minutes = Math.max(0, Math.round((now - then) / 60_000));
  if (minutes < 1) return "עכשיו";
  if (minutes < 60) return `לפני ${minutes} דק׳`;
  const hours = Math.round(minutes / 60);
  if (hours === 1) return "לפני שעה";
  if (hours === 2) return "לפני שעתיים";
  if (hours < 24) return `לפני ${hours} שעות`;
  return `לפני ${Math.round(hours / 24)} ימים`;
}

const ACTIVE_FROM_HOUR = 6;
const ACTIVE_UNTIL_HOUR = 23;
const TICK_MS = 5 * 60_000;

function israelHour(at: number) {
  return Number(new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Jerusalem", hour: "2-digit", hour12: false }).format(new Date(at))) % 24;
}

/** The next search: one interval after the last check, on the site's 5-minute tick, never 23:00-06:00. */
export function nextAutomaticRun(now: number, platform: Platform, lastCheck: number) {
  const interval = TERMS[platform].everyMinutes * 60_000;
  let at = Math.max(lastCheck ? lastCheck + interval : now, now);
  at = Math.ceil(at / TICK_MS) * TICK_MS;
  const hour = israelHour(at);
  if (hour >= ACTIVE_UNTIL_HOUR || hour < ACTIVE_FROM_HOUR) {
    // Move forward to the next 06:00 in Israel.
    while (israelHour(at) !== ACTIVE_FROM_HOUR) at += 15 * 60_000;
    // Israel's offset is whole hours, so the top of the UTC hour is 06:00 there.
    at = Math.floor(at / 3_600_000) * 3_600_000;
    return { at, quiet: true, minutes: Math.round((at - now) / 60_000) };
  }
  return { at, quiet: false, minutes: Math.max(0, Math.round((at - now) / 60_000)) };
}

function nextRunText(now: number, next: ReturnType<typeof nextAutomaticRun>) {
  if (next.quiet) {
    const sameDay = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jerusalem" }).format(new Date(now))
      === new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jerusalem" }).format(new Date(next.at));
    return `${sameDay ? "היום" : "מחר"} ב-${timeIL(next.at)} (אין חיפוש בין 23:00 ל-06:00)`;
  }
  if (next.minutes <= 1) return "בדקות הקרובות";
  return `${timeIL(next.at)} (בעוד ${next.minutes} דק׳)`;
}

function initials(name: string) {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .map((part) => part[0])
    .slice(0, 2)
    .join("");
}

type AuthState =
  | { kind: "loading" }
  | { kind: "locked" }
  | { kind: "setup" }
  | { kind: "open"; role: Role; name: string };

type AuthReply = { unlocked?: boolean; ok?: boolean; role?: Role; name?: string; mustChange?: boolean };

function stateFrom(reply: AuthReply): AuthState {
  if (!reply.role) return { kind: "locked" };
  if (reply.mustChange) return { kind: "setup" };
  return { kind: "open", role: reply.role, name: reply.name ?? "" };
}

export default function App() {
  const [auth, setAuth] = useState<AuthState>({ kind: "loading" });

  useEffect(() => {
    request<AuthReply>("/api/auth")
      .then((reply) => setAuth(reply.unlocked ? stateFrom(reply) : { kind: "locked" }))
      .catch(() => setAuth({ kind: "locked" }));
  }, []);

  const lock = useCallback(() => setAuth({ kind: "locked" }), []);

  if (auth.kind === "loading") return <div className="center-screen muted">טוען...</div>;
  if (auth.kind === "locked") return <Login onDone={(reply) => setAuth(stateFrom(reply))} />;
  if (auth.kind === "setup") return <FirstPassword onDone={(reply) => setAuth(stateFrom(reply))} onCancel={lock} />;
  return <Monitor role={auth.role} name={auth.name} onLock={lock} />;
}

function Login({ onDone }: { onDone: (reply: AuthReply) => void }) {
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      onDone(await request<AuthReply>("/api/auth", { method: "POST", body: JSON.stringify({ password }) }));
    } catch (e) {
      setError(e instanceof Error ? e.message : "סיסמה שגויה");
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="center-screen login-wrap" dir="rtl">
      <form className="login-card" onSubmit={submit}>
        <div className="login-icon"><Lock size={22} /></div>
        <h1>מוניטור</h1>
        <p>הזן סיסמת גישה. המחשב הזה ייזכר לחודש.</p>
        <label htmlFor="password">סיסמה</label>
        <input
          id="password"
          type="password"
          autoComplete="current-password"
          autoFocus
          value={password}
          onChange={(e) => setPassword(e.target.value)}
        />
        {error && <div className="form-error">{error}</div>}
        <button className="button brand full" disabled={busy || !password}>
          {busy ? "בודק..." : "כניסה"}
        </button>
      </form>
    </main>
  );
}

/** Shown once, after Forer signs in with the temporary password. */
function FirstPassword({ onDone, onCancel }: { onDone: (reply: AuthReply) => void; onCancel: () => void }) {
  const [next, setNext] = useState("");
  const [again, setAgain] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (next !== again) {
      setError("שתי הסיסמאות לא זהות");
      return;
    }
    setBusy(true);
    setError("");
    try {
      onDone(await request<AuthReply>("/api/auth", { method: "POST", body: JSON.stringify({ action: "setup", next }) }));
    } catch (e) {
      setError(e instanceof Error ? e.message : "השמירה נכשלה");
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="center-screen login-wrap" dir="rtl">
      <form className="login-card" onSubmit={submit}>
        <div className="login-icon"><Lock size={22} /></div>
        <h1>שלום פורר</h1>
        <p>נכנסת עם הסיסמה הזמנית. קבע עכשיו סיסמה משלך. אחרי השמירה הסיסמה הזמנית מפסיקה לעבוד.</p>
        <label htmlFor="next">סיסמה חדשה (8 תווים לפחות)</label>
        <input id="next" type="password" autoComplete="new-password" autoFocus value={next} onChange={(e) => setNext(e.target.value)} />
        <label htmlFor="again">הקלדה חוזרת</label>
        <input id="again" type="password" autoComplete="new-password" value={again} onChange={(e) => setAgain(e.target.value)} />
        {error && <div className="form-error">{error}</div>}
        <button className="button brand full" disabled={busy || next.length < 8 || !again}>
          {busy ? "שומר..." : "שמירה וכניסה"}
        </button>
        <button type="button" className="button ghost full" onClick={() => void request("/api/auth", { method: "DELETE" }).finally(onCancel)}>
          יציאה
        </button>
      </form>
    </main>
  );
}

type View = "deck" | "manage" | "settings";

const newDraft = (platform: Platform): WatchDraft => ({
  platform,
  type: "keyword",
  title: "",
  query: "",
  exclude: "",
  active: true,
  telegram: false,
  shared: true,
});

function Monitor({ role, name, onLock }: { role: Role; name: string; onLock: () => void }) {
  const isForer = role === "forer";
  const [platform, setPlatform] = useState<Platform>("x");
  const [view, setView] = useState<View>("deck");
  const [board, setBoard] = useState<Board>(EMPTY);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [search, setSearch] = useState("");
  const [sort, setSort] = useState<SortMode>("newest");
  const [mobileIndex, setMobileIndex] = useState(0);
  const [draft, setDraft] = useState<WatchDraft | null>(null);
  const [now, setNow] = useState(Date.now());
  const [busy, setBusy] = useState(false);
  /** When "search now" was pressed on each board, until its results arrive. */
  const [searching, setSearching] = useState<Partial<Record<Platform, number>>>({});
  const terms = TERMS[platform];

  const load = useCallback(async (quiet = false) => {
    if (!quiet) setLoading(true);
    try {
      const data = await request<Board>(`/api/board?platform=${platform}`, { cache: "no-store" });
      setBoard(data);
      setError("");
    } catch (e) {
      const message = e instanceof Error ? e.message : "טעינת הלוח נכשלה";
      setError(message);
      if (/כניסה מחדש|session|401/i.test(message)) onLock();
    } finally {
      if (!quiet) setLoading(false);
    }
  }, [onLock, platform]);

  useEffect(() => {
    setBoard(EMPTY);
    setMobileIndex(0);
    void load();
    const poll = window.setInterval(() => void load(true), 60_000);
    const clock = window.setInterval(() => setNow(Date.now()), 20_000);
    return () => {
      clearInterval(poll);
      clearInterval(clock);
    };
  }, [load]);

  const action = useCallback(async (actionName: string, payload: Record<string, unknown> = {}) => {
    setBusy(true);
    try {
      const result = await request<{ queued?: boolean; id?: string; mode?: string }>("/api/board", {
        method: "POST",
        body: JSON.stringify({ action: actionName, payload: { platform, ...payload } }),
      });
      await load(true);
      return result;
    } catch (e) {
      setNotice(e instanceof Error ? e.message : "הפעולה נכשלה");
      throw e;
    } finally {
      setBusy(false);
    }
  }, [load, platform]);

  const columns = useMemo(() => {
    const needle = search.trim().toLowerCase();
    return board.watches.map((watch, index) => {
      let tweets = board.tweets.filter((tweet) => tweet.w === watch.id);
      if (needle) {
        tweets = tweets.filter((tweet) =>
          `${tweet.text} ${tweet.name} ${tweet.handle}`.toLowerCase().includes(needle),
        );
      }
      tweets = [...tweets].sort((a, b) => {
        if (sort === "oldest") return a.ts - b.ts;
        if (sort === "unread" && a.unread !== b.unread) return a.unread ? -1 : 1;
        return b.ts - a.ts;
      });
      return {
        ...watch,
        index,
        tweets,
        unread: board.tweets.filter((tweet) => tweet.w === watch.id && tweet.unread).length,
      };
    });
  }, [board, search, sort]);

  const stamps = board.watches.map((watch) => watch.lastCheck).filter(Boolean);
  const lastCheck = stamps.length ? Math.max(...stamps) : 0;
  const next = nextAutomaticRun(now, platform, lastCheck);
  const searchingSince = searching[platform];
  const isSearching = Boolean(searchingSince && lastCheck < searchingSince && now - searchingSince < 8 * 60_000);

  // While a requested search runs, check for its results every 20 seconds.
  useEffect(() => {
    if (!isSearching) return;
    const timer = window.setInterval(() => { void load(true); setNow(Date.now()); }, 20_000);
    return () => clearInterval(timer);
  }, [isSearching, load]);

  useEffect(() => {
    if (searchingSince && lastCheck >= searchingSince) {
      setSearching((current) => ({ ...current, [platform]: undefined }));
      setNotice(`החיפוש הסתיים. הלוח עודכן.`);
    }
  }, [lastCheck, platform, searchingSince]);

  async function searchNow() {
    setNotice("");
    try {
      const result = await action("searchNow") as { started?: boolean; alreadyRunning?: boolean; startedAt?: number };
      const startedAt = result.startedAt ?? Date.now();
      setSearching((current) => ({ ...current, [platform]: startedAt }));
      setNow(Date.now());
      setNotice(result.started
        ? `החיפוש ב${terms.board} התחיל. התוצאות יופיעו כאן בעוד כ-${platform === "facebook" ? "3 עד 5" : "2 עד 4"} דקות.`
        : "חיפוש כבר התחיל לפני רגע. התוצאות יופיעו כאן בקרוב.");
    } catch {
      // The reason is already shown by action().
    }
  }

  async function refresh() {
    setNotice("");
    await load(true);
    setNotice(`הלוח עודכן. ${terms.items} חדשים נאספים אוטומטית בבדיקה הקרובה.`);
  }

  async function saveDraft() {
    if (!draft?.query.trim()) return;
    const isUser = draft.platform === "x" && draft.type === "user";
    const cleanQuery = isUser
      ? `from:${draft.query.replace(/^@/, "").replace(/^from:/i, "").trim()}`
      : draft.query.trim();
    const cleanTitle = draft.title.trim() || (isUser ? `@${cleanQuery.replace(/^from:/, "")}` : cleanQuery);
    const exclude = draft.exclude.split(",").map((x) => x.trim()).filter(Boolean);
    await action("saveWatch", {
      id: draft.id,
      platform: draft.platform,
      type: isUser ? "user" : "keyword",
      title: cleanTitle,
      query: cleanQuery,
      exclude,
      active: draft.active,
      telegram: draft.telegram,
      shared: draft.shared,
    });
    setDraft(null);
    if (!draft.id) setNotice(`המעקב נוסף. ה${terms.items} הראשונים יופיעו אחרי הבדיקה האוטומטית הקרובה.`);
  }

  async function logout() {
    await request("/api/auth", { method: "DELETE" });
    onLock();
  }

  function openBoard(next: Platform) {
    setPlatform(next);
    setView("deck");
    setNotice("");
    setSearch("");
  }

  const activeColumn = columns[Math.min(mobileIndex, Math.max(0, columns.length - 1))];

  return (
    <main className="app-shell" dir="rtl">
      <header className="topbar">
        <div className="brand-row">
          <div>
            <h1>מוניטור</h1>
            <p>{view === "deck" ? terms.subtitle : "לוח ניטור פרטי"}</p>
          </div>
          <div className="tabs">
            <button className={view === "deck" && platform === "x" ? "active" : ""} onClick={() => openBoard("x")}>לוח טוויטר</button>
            <button className={view === "deck" && platform === "facebook" ? "active" : ""} onClick={() => openBoard("facebook")}>לוח פייסבוק</button>
            {isForer && <button className={view === "manage" ? "active" : ""} onClick={() => { setView("manage"); setNotice(""); }}>ניהול מעקבים</button>}
            {isForer && <button className={view === "settings" ? "active" : ""} onClick={() => { setView("settings"); setNotice(""); }}>הגדרות</button>}
          </div>
          <div className="user-chip">
            <span>{name}</span>
            <button className="icon-button" title="יציאה" onClick={() => void logout()}><LogOut size={16} /></button>
          </div>
        </div>
        {view === "deck" && (
          <div className="toolbar">
            <div className="status-block">
              <span>בדיקה אחרונה</span>
              <b>{lastCheck ? `${timeIL(lastCheck)} (${ago(now, lastCheck)})` : "טרם בוצעה"}</b>
            </div>
            <div className="status-block">
              <span>הבדיקה הבאה</span>
              <b>{isSearching ? "מחפש עכשיו..." : nextRunText(now, next)}</b>
            </div>
            <div className="search-box">
              <Search size={15} />
              <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder={terms.search} />
            </div>
            <select value={sort} onChange={(e) => setSort(e.target.value as SortMode)} aria-label={`מיון ${terms.items}`}>
              <option value="newest">החדשים תחילה</option>
              <option value="oldest">הישנים תחילה</option>
              <option value="unread">לא נקראו תחילה</option>
            </select>
            <button className="button ghost" disabled={busy} onClick={() => void action("setManyUnread", { unread: false })}>
              <Check size={15} /> סמן הכל כנקרא
            </button>
            <button className="button ghost" disabled={busy} onClick={() => void refresh()} title="טעינה מחדש של הלוח">
              <RefreshCw size={15} className={busy ? "spin" : ""} /> רענון
            </button>
            <button className="button dark" disabled={busy || isSearching} onClick={() => void searchNow()}
              title={board.canSearchNow ? `הפעלת חיפוש ${terms.items} עכשיו` : "דורש חיבור ל-GitHub בהגדרות"}>
              <Search size={15} className={isSearching ? "pulse" : ""} /> {isSearching ? "מחפש..." : "חפש עכשיו"}
            </button>
          </div>
        )}
      </header>

      {view === "deck" && <div className="cadence">{terms.cadence}</div>}
      {notice && <div className="notice">{notice}</div>}
      {error && <div className="error-banner">{error}</div>}

      {view === "settings" && isForer ? (
        <Settings />
      ) : loading ? (
        <div className="empty-state">טוען את לוח המעקב...</div>
      ) : view === "manage" && isForer ? (
        <Manage
          platform={platform}
          onPlatform={setPlatform}
          watches={board.watches}
          tweets={board.tweets}
          busy={busy}
          onAdd={() => setDraft(newDraft(platform))}
          onEdit={(watch) => setDraft({
            ...newDraft(watch.platform),
            ...watch,
            exclude: watch.exclude.join(", "),
            telegram: watch.telegram === true,
            shared: watch.shared !== false,
          })}
          onAction={action}
        />
      ) : (
        <>
          <div className="mobile-watch-select">
            <select value={mobileIndex} onChange={(e) => setMobileIndex(Number(e.target.value))}>
              {columns.map((column, index) => <option key={column.id} value={index}>{column.title} ({column.unread})</option>)}
            </select>
            {isForer && <button className="button brand" onClick={() => setDraft(newDraft(platform))}><Plus size={15} /> חדש</button>}
          </div>
          <section className="desktop-deck">
            {columns.map((column) => (
              <ColumnCard key={column.id} column={column} now={now} platform={platform} isForer={isForer} onAction={action} />
            ))}
            {isForer && (
              <button className="add-column" onClick={() => setDraft(newDraft(platform))}>
                <Plus size={22} /> הוספת מעקב
              </button>
            )}
            {!isForer && columns.length === 0 && <div className="empty-state">אין עדיין מעקבים בלוח הזה</div>}
          </section>
          <section className="mobile-deck">
            {activeColumn
              ? <ColumnCard column={activeColumn} now={now} platform={platform} isForer={isForer} onAction={action} />
              : <div className="empty-state">אין מעקבים</div>}
          </section>
        </>
      )}

      {draft && <WatchDialog draft={draft} setDraft={setDraft} onClose={() => setDraft(null)} onSave={saveDraft} busy={busy} />}
    </main>
  );
}

type ColumnData = WatchRow & { index: number; tweets: TweetRow[]; unread: number };
type ActionFn = (name: string, payload?: Record<string, unknown>) => Promise<unknown>;

function ColumnCard({
  column,
  now,
  platform,
  isForer,
  onAction,
}: {
  column: ColumnData;
  now: number;
  platform: Platform;
  isForer: boolean;
  onAction: ActionFn;
}) {
  const terms = TERMS[platform];
  return (
    <article className={`column-card ${column.active ? "" : "paused"}`}>
      <header className="column-head">
        <div className="column-title-row">
          <span className={`type-chip ${column.type}`}>{column.type === "user" ? "חשבון" : "מילת מפתח"}</span>
          <h2>{column.title}</h2>
          {column.unread > 0 && <span className="unread-badge">{column.unread}</span>}
        </div>
        <div className="column-query">{column.query}</div>
        <div className="column-meta">
          {column.active ? `נבדק ${ago(now, column.lastCheck)}` : "המעקב מושהה"}
          {isForer && column.telegram && <span className="flag-chip" title="נשלח לטלגרם"><Bell size={11} /> טלגרם</span>}
          {isForer && column.shared === false && <span className="flag-chip muted-chip" title="נועם עדי לא רואה את המעקב הזה"><EyeOff size={11} /> מוסתר</span>}
          {column.lastError && <span className="danger" title={column.lastError}>בעיה זמנית בשאיבה</span>}
        </div>
        <div className="column-actions">
          <button onClick={() => void onAction("setManyUnread", { unread: false, watchId: column.id })}><Check size={13} /> קראתי הכל</button>
        </div>
      </header>
      <div className="tweet-list">
        {column.tweets.length ? column.tweets.map((tweet) => (
          <TweetCard key={tweet.id} tweet={tweet} now={now} platform={platform}
            onToggle={() => void onAction("setTweetUnread", { id: tweet.id, unread: !tweet.unread })} />
        )) : (
          <div className="column-empty">{column.lastError ? `השאיבה נכשלה: ${column.lastError}` : terms.empty}</div>
        )}
      </div>
    </article>
  );
}

function TweetCard({ tweet, now, platform, onToggle }: { tweet: TweetRow; now: number; platform: Platform; onToggle: () => void }) {
  return (
    <article className={`tweet ${tweet.unread ? "unread" : ""}`} onClick={onToggle} title={tweet.unread ? "סמן כנקרא" : "סמן כלא נקרא"}>
      <div className="avatar">{initials(tweet.name)}</div>
      <div className="tweet-body">
        <div className="tweet-author">
          <b>{tweet.name}</b>{tweet.handle && <span>{tweet.handle}</span>}<time>{ago(now, tweet.ts)}</time>
        </div>
        <p>{tweet.text}</p>
        {tweet.media && <div className="media-placeholder"><ImageIcon size={16} /> מדיה מצורפת</div>}
        <div className="tweet-links">
          <a href={tweet.url} target="_blank" rel="noreferrer" onClick={(e) => e.stopPropagation()}><ExternalLink size={12} /> {TERMS[platform].original}</a>
          <span>{dateIL(tweet.ts)} · {timeIL(tweet.ts)}</span>
          {tweet.unread && <em>חדש</em>}
        </div>
      </div>
    </article>
  );
}

function Manage({
  platform,
  onPlatform,
  watches,
  tweets,
  busy,
  onAdd,
  onEdit,
  onAction,
}: {
  platform: Platform;
  onPlatform: (platform: Platform) => void;
  watches: WatchRow[];
  tweets: TweetRow[];
  busy: boolean;
  onAdd: () => void;
  onEdit: (watch: WatchRow) => void;
  onAction: ActionFn;
}) {
  const terms = TERMS[platform];
  return (
    <section className="manage-card">
      <div className="manage-head">
        <div>
          <h2>ניהול מעקבים</h2>
          <p>{watches.length} מעקבים · {watches.filter((w) => w.active).length} פעילים · {tweets.filter((t) => t.unread).length} {terms.items} לא נקראו</p>
        </div>
        <div className="segmented compact">
          <button className={platform === "x" ? "active" : ""} onClick={() => onPlatform("x")}>טוויטר</button>
          <button className={platform === "facebook" ? "active" : ""} onClick={() => onPlatform("facebook")}>פייסבוק</button>
        </div>
        <button className="button brand" onClick={onAdd}><Plus size={15} /> הוספת מעקב</button>
      </div>
      <p className="manage-hint">
        <Bell size={12} /> טלגרם: כל {terms.item} חדש במעקב נשלח לבוט. <Eye size={12} /> נועם עדי: המעקב מופיע גם בלוח שלה.
      </p>
      <div className="table-wrap">
        <table>
          <thead><tr><th>מעקב</th><th>שאילתה</th><th>סטטוס</th><th>טלגרם</th><th>נועם עדי</th><th>בדיקה אחרונה</th><th>{terms.items}</th><th>פעולות</th></tr></thead>
          <tbody>
            {watches.length === 0 && (
              <tr><td colSpan={8} className="table-empty">אין עדיין מעקבים ב{terms.board}</td></tr>
            )}
            {watches.map((watch, index) => (
              <tr key={watch.id}>
                <td><b>{watch.title}</b><small>{watch.type === "user" ? "חשבון" : "מילת מפתח"}</small></td>
                <td><code>{watch.query}</code><small>{watch.exclude.length ? `החרגות: ${watch.exclude.join(", ")}` : "אין החרגות"}</small></td>
                <td><span className={`status-pill ${watch.active ? "on" : "off"}`}>{watch.active ? "פעיל" : "מושהה"}</span></td>
                <td>
                  <button className={`toggle ${watch.telegram ? "on" : ""}`} disabled={busy}
                    title={watch.telegram ? "נשלח לטלגרם. לחיצה תפסיק" : "לא נשלח לטלגרם. לחיצה תפעיל"}
                    onClick={() => void onAction("setWatchFlag", { id: watch.id, field: "telegram", value: !watch.telegram })}>
                    {watch.telegram ? <Bell size={14} /> : <BellOff size={14} />} {watch.telegram ? "נשלח" : "כבוי"}
                  </button>
                </td>
                <td>
                  <button className={`toggle ${watch.shared !== false ? "on" : ""}`} disabled={busy}
                    title={watch.shared !== false ? "נועם עדי רואה. לחיצה תסתיר" : "מוסתר מנועם עדי. לחיצה תציג"}
                    onClick={() => void onAction("setWatchFlag", { id: watch.id, field: "shared", value: watch.shared === false })}>
                    {watch.shared !== false ? <Eye size={14} /> : <EyeOff size={14} />} {watch.shared !== false ? "רואה" : "מוסתר"}
                  </button>
                </td>
                <td>{watch.lastCheck ? timeIL(watch.lastCheck) : "—"}<small>{ago(Date.now(), watch.lastCheck)}</small></td>
                <td>{tweets.filter((t) => t.w === watch.id).length}<small>{tweets.filter((t) => t.w === watch.id && t.unread).length} לא נקראו</small></td>
                <td>
                  <div className="row-actions">
                    <button disabled={index === 0 || busy} title="הזזה למעלה" onClick={() => void onAction("moveWatch", { id: watch.id, direction: -1 })}><ChevronRight size={15} /></button>
                    <button disabled={index === watches.length - 1 || busy} title="הזזה למטה" onClick={() => void onAction("moveWatch", { id: watch.id, direction: 1 })}><ChevronLeft size={15} /></button>
                    <button title="עריכה" onClick={() => onEdit(watch)}><Pencil size={15} /></button>
                    <button title={watch.active ? "השהיה" : "הפעלה"} onClick={() => void onAction("setWatchActive", { id: watch.id, active: !watch.active })}><Play size={15} /></button>
                    <button className="delete" title="מחיקה" onClick={() => { if (confirm(`למחוק את המעקב "${watch.title}"? גם ה${terms.items} שנאספו בו יימחקו.`)) void onAction("deleteWatch", { id: watch.id }); }}><Trash2 size={15} /></button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function WatchDialog({
  draft,
  setDraft,
  onClose,
  onSave,
  busy,
}: {
  draft: WatchDraft;
  setDraft: (draft: WatchDraft) => void;
  onClose: () => void;
  onSave: () => Promise<void>;
  busy: boolean;
}) {
  const isX = draft.platform === "x";
  const terms = TERMS[draft.platform];
  return (
    <div className="modal-backdrop" onMouseDown={(e) => { if (e.currentTarget === e.target) onClose(); }}>
      <section className="modal" role="dialog" aria-modal="true">
        <button className="modal-close" onClick={onClose}><X size={18} /></button>
        <h2>{draft.id ? "עריכת מעקב" : "הוספת מעקב"} · {terms.board}</h2>
        <p>הפרטים נשמרים מוצפנים בצד השרת בלבד.</p>
        {isX && (
          <>
            <label>סוג המעקב</label>
            <div className="segmented">
              <button className={draft.type === "keyword" ? "active" : ""} onClick={() => setDraft({ ...draft, type: "keyword" })}>מילת מפתח</button>
              <button className={draft.type === "user" ? "active" : ""} onClick={() => setDraft({ ...draft, type: "user" })}>חשבון X</button>
            </div>
          </>
        )}
        <label>שם לתצוגה</label>
        <input value={draft.title} onChange={(e) => setDraft({ ...draft, title: e.target.value })} placeholder="למשל: שטראוס" />
        <label>{isX && draft.type === "user" ? "שם המשתמש" : "מילים לחיפוש"}</label>
        <input value={draft.query} onChange={(e) => setDraft({ ...draft, query: e.target.value })} placeholder={isX && draft.type === "user" ? "@username" : "מילים לחיפוש"} />
        <label>מילות החרגה, מופרדות בפסיקים</label>
        <input value={draft.exclude} onChange={(e) => setDraft({ ...draft, exclude: e.target.value })} placeholder="מילה אחת, מילה נוספת" />
        <label className="switch-row"><input type="checkbox" checked={draft.active} onChange={(e) => setDraft({ ...draft, active: e.target.checked })} /> מעקב פעיל</label>
        <label className="switch-row"><input type="checkbox" checked={draft.telegram} onChange={(e) => setDraft({ ...draft, telegram: e.target.checked })} /> שליחת כל {terms.item} חדש לבוט הטלגרם</label>
        <label className="switch-row"><input type="checkbox" checked={draft.shared} onChange={(e) => setDraft({ ...draft, shared: e.target.checked })} /> נועם עדי רואה את המעקב הזה</label>
        <div className="modal-actions">
          <button className="button ghost" onClick={onClose}>ביטול</button>
          <button className="button brand" disabled={busy || !draft.query.trim()} onClick={() => void onSave()}>{busy ? "שומר..." : "שמירה"}</button>
        </div>
      </section>
    </div>
  );
}
