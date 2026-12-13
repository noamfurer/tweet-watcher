import { useCallback, useEffect, useState } from "react";
import { Check, GitBranch, KeyRound, LogIn, MessageCircle, RefreshCw, Send, Trash2 } from "lucide-react";
import type { AllSettings } from "./types";
import { dateIL, request, timeIL } from "./util";

type Message = { kind: "ok" | "error"; text: string } | null;
type ApifyUsage = { username: string | null; usageUsd: number | null; limitUsd: number | null };

const stamp = (value: number | null | undefined) => value ? `${dateIL(value)} · ${timeIL(value)}` : "";

const APIFY_ERROR_TEXT: Record<string, string> = {
  "apify-auth": "Apify דחה את המפתח",
  "apify-credit": "נגמר הקרדיט החודשי בחשבון Apify",
  "apify-error": "Apify החזיר שגיאה",
  "source-unavailable": "Apify לא היה זמין",
};

const APIFY_SOURCE_TEXT: Record<string, string> = {
  site: "המפתח שנשמר כאן",
  "github-secret": "המפתח שמוגדר ב-GitHub",
  none: "לא הוגדר מפתח",
};

const FACEBOOK_CODE_TEXT: Record<string, string> = {
  ok: "תקינה",
  "no-credentials": "לא הוגדר חשבון",
  "login-failed": "ההתחברות נכשלה",
  checkpoint: "פייסבוק מבקש לאשר את ההתחברות",
  blocked: "פייסבוק חסם זמנית את החיפוש",
  error: "הסריקה נכשלה",
};

function usageText(usage?: ApifyUsage) {
  if (!usage || usage.usageUsd === null) return "";
  const used = `$${usage.usageUsd.toFixed(2)}`;
  return usage.limitUsd ? `ניצול החודש: ${used} מתוך $${usage.limitUsd.toFixed(2)}` : `ניצול החודש: ${used}`;
}

/** One busy flag and one message line per section, so a slow call in one doesn't lock the others. */
function useSection(setSettings: (value: AllSettings) => void) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<Message>(null);
  const run = useCallback(async (action: string, payload: Record<string, unknown>, success: string | ((r: any) => string)) => {
    setBusy(true);
    setMessage(null);
    try {
      const result = await request<any>("/api/board", { method: "POST", body: JSON.stringify({ action, payload }) });
      if (result && result.telegram) setSettings(result as AllSettings);
      setMessage({ kind: "ok", text: typeof success === "string" ? success : success(result) });
      return result;
    } catch (e) {
      setMessage({ kind: "error", text: e instanceof Error ? e.message : "הפעולה נכשלה" });
      return null;
    } finally {
      setBusy(false);
    }
  }, [setSettings]);
  return { busy, message, run };
}

/** An English name inside Hebrew text, kept in its own direction. */
function En({ children }: { children: React.ReactNode }) {
  return <b><bdi dir="ltr">{children}</bdi></b>;
}

function Note({ message }: { message: Message }) {
  if (!message) return null;
  return <div className={message.kind === "ok" ? "notice inline" : "error-banner inline"}>{message.text}</div>;
}

export function Settings() {
  const [settings, setSettings] = useState<AllSettings | null>(null);
  const [loadError, setLoadError] = useState("");

  useEffect(() => {
    request<AllSettings>("/api/board", { method: "POST", body: JSON.stringify({ action: "getSettings", payload: {} }) })
      .then(setSettings)
      .catch((e) => setLoadError(e instanceof Error ? e.message : "טעינת ההגדרות נכשלה"));
  }, []);

  if (loadError) return <div className="error-banner">{loadError}</div>;
  if (!settings) return <div className="empty-state">טוען הגדרות...</div>;

  return (
    <div className="settings-stack">
      <Passwords settings={settings} setSettings={setSettings} />
      <Github settings={settings} setSettings={setSettings} />
      <Telegram settings={settings} setSettings={setSettings} />
      <Facebook settings={settings} setSettings={setSettings} />
      <Apify settings={settings} setSettings={setSettings} />
    </div>
  );
}

type SectionProps = { settings: AllSettings; setSettings: (value: AllSettings) => void };

function Passwords({ settings, setSettings }: SectionProps) {
  const forer = useSection(setSettings);
  const noam = useSection(setSettings);
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [again, setAgain] = useState("");
  const [noamNext, setNoamNext] = useState("");
  const [noamAgain, setNoamAgain] = useState("");

  async function saveForer(event: React.FormEvent) {
    event.preventDefault();
    if (next !== again) return;
    const ok = await forer.run("changeForerPassword", { current, next }, "הסיסמה של פורר הוחלפה. מכשירים אחרים יצטרכו להיכנס מחדש.");
    if (ok) { setCurrent(""); setNext(""); setAgain(""); }
  }

  async function saveNoam(event: React.FormEvent) {
    event.preventDefault();
    if (noamNext !== noamAgain) return;
    const ok = await noam.run("setNoamPassword", { next: noamNext }, "הסיסמה של נועם עדי הוחלפה. היא תצטרך להיכנס מחדש עם הסיסמה החדשה.");
    if (ok) { setNoamNext(""); setNoamAgain(""); }
  }

  return (
    <section className="manage-card settings-card">
      <div className="manage-head"><div><h2>סיסמאות</h2><p>לכל משתמש סיסמה נפרדת. הסיסמאות נשמרות רק כגיבוב מוצפן ולא ניתנות לשחזור.</p></div></div>
      <div className="settings-body two-cols">
        <form className="settings-form" onSubmit={saveForer}>
          <h3>פורר</h3>
          <small className="settings-hint">{settings.passwords.forerUpdatedAt ? `עודכנה ${stamp(settings.passwords.forerUpdatedAt)}` : ""}</small>
          <label>סיסמה נוכחית</label>
          <input type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} />
          <label>סיסמה חדשה (8 תווים לפחות)</label>
          <input type="password" autoComplete="new-password" value={next} onChange={(e) => setNext(e.target.value)} />
          <label>הקלדה חוזרת</label>
          <input type="password" autoComplete="new-password" value={again} onChange={(e) => setAgain(e.target.value)} />
          {again && next !== again && <div className="form-error">שתי הסיסמאות לא זהות</div>}
          <button className="button brand" disabled={forer.busy || !current || next.length < 8 || next !== again}>
            <KeyRound size={15} /> {forer.busy ? "שומר..." : "החלפת הסיסמה שלי"}
          </button>
          <Note message={forer.message} />
        </form>
        <form className="settings-form" onSubmit={saveNoam}>
          <h3>נועם עדי</h3>
          <small className="settings-hint">
            {settings.passwords.noamUpdatedAt ? `עודכנה ${stamp(settings.passwords.noamUpdatedAt)}` : "עדיין בשימוש הסיסמה המקורית של האתר"}
          </small>
          <label>סיסמה חדשה (8 תווים לפחות)</label>
          <input type="password" autoComplete="new-password" value={noamNext} onChange={(e) => setNoamNext(e.target.value)} />
          <label>הקלדה חוזרת</label>
          <input type="password" autoComplete="new-password" value={noamAgain} onChange={(e) => setNoamAgain(e.target.value)} />
          {noamAgain && noamNext !== noamAgain && <div className="form-error">שתי הסיסמאות לא זהות</div>}
          <button className="button brand" disabled={noam.busy || noamNext.length < 8 || noamNext !== noamAgain}>
            <KeyRound size={15} /> {noam.busy ? "שומר..." : "קביעת סיסמה לנועם עדי"}
          </button>
          <Note message={noam.message} />
        </form>
      </div>
    </section>
  );
}

function Github({ settings, setSettings }: SectionProps) {
  const { busy, message, run } = useSection(setSettings);
  const [token, setToken] = useState("");
  const g = settings.github;
  const lastX = g.lastDispatch.x?.at;
  const lastFb = g.lastDispatch.facebook?.at;

  async function save(event: React.FormEvent) {
    event.preventDefault();
    if (await run("saveGithubToken", { token }, "הטוקן נבדק ונשמר. מעכשיו החיפושים יופעלו בזמן, והכפתור \"חפש עכשיו\" פעיל.")) setToken("");
  }

  return (
    <section className="manage-card settings-card">
      <div className="manage-head"><div><h2>חיבור ל-GitHub</h2><p>מאפשר את הכפתור "חפש עכשיו", ומפעיל את החיפושים בזמן. בלי החיבור, GitHub מריץ אותם לפי לוח הזמנים שלו, שלעתים מתעכב.</p></div></div>
      <div className="settings-body">
        <div className="settings-status">
          <div>
            <span>מצב</span>
            <b className={g.configured ? "ok-text" : ""}>{g.configured ? <>מחובר{g.login ? <> · <bdi dir="ltr">{g.login}</bdi></> : null}</> : "לא מחובר"}</b>
            {g.configured && g.updatedAt ? <small>טוקן שמסתיים ב-<bdi dir="ltr">{g.last4}</bdi> · עודכן {stamp(g.updatedAt)}</small> : null}
          </div>
          <div>
            <span>חיפוש אחרון שהופעל מהאתר</span>
            <b>{lastX || lastFb ? [lastX ? `טוויטר ${timeIL(lastX)}` : "", lastFb ? `פייסבוק ${timeIL(lastFb)}` : ""].filter(Boolean).join(" · ") : "עדיין לא"}</b>
            {g.lastError ? <small className="danger">{g.lastError}</small> : null}
          </div>
        </div>

        <ol className="steps">
          <li>ב-GitHub נכנסים ל-<En>Settings</En> של החשבון (התמונה למעלה), ואז <En>Developer settings</En> ← <En>Personal access tokens</En> ← <En>Fine-grained tokens</En> ← <En>Generate new token</En>.</li>
          <li>שם: למשל "מוניטור". תוקף (<En>Expiration</En>): הארוך ביותר שאפשר.</li>
          <li>ב-<En>Repository access</En> בוחרים <En>Only select repositories</En> ואת המאגר <En>tweet-watcher</En>.</li>
          <li>ב-<En>Permissions</En>, בשורה <En>Actions</En>, בוחרים <En>Read and write</En>. לא צריך שום הרשאה אחרת.</li>
          <li>לוחצים <En>Generate token</En>, מעתיקים את הטוקן (מתחיל ב-<code><bdi dir="ltr">github_pat_</bdi></code>) ומדביקים כאן.</li>
        </ol>

        <form className="settings-form" onSubmit={save}>
          <label htmlFor="gh-token">טוקן GitHub</label>
          <div className="settings-row">
            <input id="gh-token" type="password" dir="ltr" autoComplete="off" spellCheck={false}
              placeholder="github_pat_..." value={token} onChange={(e) => setToken(e.target.value)} />
            <button className="button brand" disabled={busy || !token.trim()}><GitBranch size={15} /> {busy ? "בודק..." : "בדיקה ושמירה"}</button>
          </div>
          <p className="settings-hint">הטוקן נשמר מוצפן בשרת ולא מוצג שוב. ההרשאה שלו מוגבלת להפעלת החיפושים במאגר הזה בלבד.</p>
        </form>

        {g.configured && (
          <div className="settings-actions">
            <button className="button ghost danger" disabled={busy} onClick={() => {
              if (confirm("לנתק את GitHub? הכפתור \"חפש עכשיו\" יפסיק לעבוד, והחיפושים יחזרו ללוח הזמנים של GitHub.")) void run("clearGithubToken", {}, "החיבור נותק.");
            }}><Trash2 size={15} /> ניתוק</button>
          </div>
        )}
        <Note message={message} />
      </div>
    </section>
  );
}

function Telegram({ settings, setSettings }: SectionProps) {
  const { busy, message, run } = useSection(setSettings);
  const [token, setToken] = useState("");
  const t = settings.telegram;

  async function save(event: React.FormEvent) {
    event.preventDefault();
    if (await run("saveTelegramToken", { token }, "הטוקן נבדק ונשמר. עכשיו שלח לבוט הודעה בטלגרם ולחץ \"זיהוי הצ'אט שלי\".")) setToken("");
  }

  return (
    <section className="manage-card settings-card">
      <div className="manage-head"><div><h2>בוט טלגרם</h2><p>לאן נשלחות ההתראות. בחירת המעקבים שנשלחים נעשית בלשונית ניהול מעקבים.</p></div></div>
      <div className="settings-body">
        <div className="settings-status">
          <div>
            <span>בוט</span>
            <b>{t.configured ? <bdi dir="ltr">{t.botUsername ?? "נשמר"}</bdi> : "לא מחובר"}</b>
            {t.updatedAt ? <small>עודכן {stamp(t.updatedAt)}</small> : null}
          </div>
          <div>
            <span>נשלח אל</span>
            <b className={t.connected ? "ok-text" : ""}>{t.connected ? t.chatTitle ?? "צ'אט מחובר" : "עוד לא זוהה צ'אט"}</b>
            {t.lastError ? <small className="danger">{t.lastError}</small> : t.lastSentAt ? <small>הודעה אחרונה נשלחה {stamp(t.lastSentAt)}</small> : null}
          </div>
        </div>

        <ol className="steps">
          <li>בטלגרם, פתח צ'אט עם <En>@BotFather</En>, שלח <code><bdi dir="ltr">/newbot</bdi></code> ובחר שם. תקבל טוקן.</li>
          <li>הדבק את הטוקן כאן ולחץ "בדיקה ושמירה".</li>
          <li>פתח את הבוט החדש בטלגרם, לחץ <En>Start</En> ושלח לו "שלום".</li>
          <li>חזור לכאן ולחץ "זיהוי הצ'אט שלי". תגיע הודעת אישור לטלגרם.</li>
        </ol>

        <form className="settings-form" onSubmit={save}>
          <label htmlFor="tg-token">טוקן הבוט</label>
          <div className="settings-row">
            <input id="tg-token" type="password" dir="ltr" autoComplete="off" spellCheck={false}
              placeholder="123456789:AA..." value={token} onChange={(e) => setToken(e.target.value)} />
            <button className="button brand" disabled={busy || !token.trim()}><KeyRound size={15} /> {busy ? "בודק..." : "בדיקה ושמירה"}</button>
          </div>
          <p className="settings-hint">הטוקן נשמר מוצפן בשרת ולא מוצג שוב.</p>
        </form>

        <div className="settings-actions">
          <button className="button dark" disabled={busy || !t.configured} onClick={() => void run("detectTelegramChat", {}, "הצ'אט זוהה. נשלחה הודעת אישור לטלגרם.")}>
            <MessageCircle size={15} /> זיהוי הצ'אט שלי
          </button>
          <button className="button ghost" disabled={busy || !t.connected} onClick={() => void run("testTelegram", {}, "הודעת בדיקה נשלחה.")}>
            <Send size={15} /> שליחת הודעת בדיקה
          </button>
          {t.configured && (
            <button className="button ghost danger" disabled={busy} onClick={() => {
              if (confirm("לנתק את הבוט? ההתראות יפסיקו להישלח.")) void run("clearTelegram", {}, "הבוט נותק.");
            }}><Trash2 size={15} /> ניתוק</button>
          )}
        </div>
        <Note message={message} />
      </div>
    </section>
  );
}

function Facebook({ settings, setSettings }: SectionProps) {
  const { busy, message, run } = useSection(setSettings);
  const [login, setLogin] = useState("");
  const [password, setPassword] = useState("");
  const f = settings.facebook;
  const last = f.lastRun;

  async function save(event: React.FormEvent) {
    event.preventDefault();
    if (await run("saveFacebookAccount", { login, password }, "החשבון נשמר. הסריקה הבאה תתחבר איתו.")) {
      setLogin("");
      setPassword("");
    }
  }

  return (
    <section className="manage-card settings-card">
      <div className="manage-head"><div><h2>חשבון פייסבוק לסריקה</h2><p>החשבון שדרכו מתבצע החיפוש בלוח פייסבוק, פעם בשעה.</p></div></div>
      <div className="settings-body">
        <div className="settings-status">
          <div>
            <span>חשבון</span>
            <b>{f.configured ? <bdi dir="ltr">{f.login}</bdi> : "לא הוגדר"}</b>
            <small>{f.sessionSaved ? `התחברות שמורה מ-${stamp(f.sessionSavedAt)}` : f.configured ? "יתחבר בסריקה הבאה" : ""}</small>
          </div>
          <div>
            <span>הסריקה האחרונה</span>
            {last ? (
              <>
                <b className={last.ok ? "ok-text" : "danger"}>{FACEBOOK_CODE_TEXT[last.code] ?? "נכשלה"}</b>
                <small>{stamp(last.at)}{!last.ok && f.lastSuccessAt ? ` · אחרונה שהצליחה ${stamp(f.lastSuccessAt)}` : ""}</small>
              </>
            ) : <b>אין עדיין נתונים</b>}
          </div>
        </div>

        {last?.code === "checkpoint" && (
          <div className="error-banner inline">
            פייסבוק רוצה לוודא שזה אתה. היכנס לחשבון הסריקה מהטלפון, אשר את ההתחברות ("זה הייתי אני"), ואז לחץ כאן על "התחברות מחדש".
          </div>
        )}

        <div className="warning-box">
          מומלץ להשתמש בחשבון פייסבוק משני: התחברות קבועה מהשרתים של GitHub עלולה לגרום לפייסבוק לבקש אימות או לחסום את החשבון.
        </div>

        <form className="settings-form" onSubmit={save}>
          <label htmlFor="fb-login">מייל או טלפון</label>
          <input id="fb-login" dir="ltr" autoComplete="off" spellCheck={false} value={login} onChange={(e) => setLogin(e.target.value)} />
          <label htmlFor="fb-pass">סיסמת פייסבוק</label>
          <div className="settings-row">
            <input id="fb-pass" type="password" dir="ltr" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} />
            <button className="button brand" disabled={busy || !login.trim() || !password}><LogIn size={15} /> {busy ? "שומר..." : "שמירה"}</button>
          </div>
          <p className="settings-hint">
            הפרטים נשמרים מוצפנים בשרת ולא מוצגים שוב. רק תהליך הסריקה ב-GitHub, אחרי אימות חתימה, יכול לקבל אותם, והם לא נכתבים ליומני ההרצה.
          </p>
        </form>

        {f.configured && (
          <div className="settings-actions">
            <button className="button ghost" disabled={busy} onClick={() => void run("resetFacebookSession", {}, "בסריקה הבאה תתבצע התחברות מחדש.")}>
              <RefreshCw size={15} /> התחברות מחדש
            </button>
            <button className="button ghost danger" disabled={busy} onClick={() => {
              if (confirm("למחוק את פרטי חשבון הפייסבוק? הסריקה בלוח פייסבוק תיעצר.")) void run("clearFacebookAccount", {}, "פרטי החשבון נמחקו.");
            }}><Trash2 size={15} /> מחיקת החשבון</button>
          </div>
        )}
        <Note message={message} />
      </div>
    </section>
  );
}

function Apify({ settings, setSettings }: SectionProps) {
  const { busy, message, run } = useSection(setSettings);
  const [token, setToken] = useState("");
  const [apify, setApify] = useState(settings.apify);
  const lastRun = apify.lastRun;

  // Apify replies carry only the Apify part, so keep it locally.
  async function apifyRun(action: string, payload: Record<string, unknown>, text: (r: any) => string) {
    const result = await run(action, payload, text);
    if (result && "configured" in result) setApify(result);
    return result;
  }

  async function save(event: React.FormEvent) {
    event.preventDefault();
    const ok = await apifyRun("saveApifyToken", { token }, (result) =>
      [`המפתח נבדק ונשמר${result.username ? ` (חשבון ${result.username})` : ""}.`, usageText(result.usage), "הוא ישמש החל מהבדיקה האוטומטית הבאה."]
        .filter(Boolean).join(" "));
    if (ok) setToken("");
  }

  return (
    <section className="manage-card settings-card">
      <div className="manage-head"><div><h2>מפתח Apify</h2><p>משמש לחיפוש מילות המפתח בלוח טוויטר</p></div></div>
      <div className="settings-body">
        <div className="settings-status">
          <div>
            <span>מפתח פעיל</span>
            <b>{apify.configured ? `נשמר באתר, מסתיים ב-${apify.last4}` : "לא נשמר באתר (משתמש במפתח שמוגדר ב-GitHub, אם יש)"}</b>
            {apify.configured && apify.updatedAt ? (
              <small>עודכן {stamp(apify.updatedAt)}{apify.username ? ` · חשבון ${apify.username}` : ""}</small>
            ) : null}
          </div>
          <div>
            <span>ההרצה האחרונה של Apify</span>
            {lastRun ? (
              <>
                <b className={lastRun.ok ? "ok-text" : "danger"}>{lastRun.ok ? "תקינה" : APIFY_ERROR_TEXT[lastRun.code ?? ""] ?? "נכשלה"}</b>
                <small>{stamp(lastRun.at)} · {APIFY_SOURCE_TEXT[lastRun.source] ?? lastRun.source}</small>
              </>
            ) : <b>אין עדיין נתונים</b>}
          </div>
        </div>

        <form className="settings-form" onSubmit={save}>
          <label htmlFor="apify-token">מפתח חדש</label>
          <div className="settings-row">
            <input id="apify-token" type="password" dir="ltr" autoComplete="off" spellCheck={false}
              placeholder="apify_api_..." value={token} onChange={(e) => setToken(e.target.value)} />
            <button className="button brand" disabled={busy || !token.trim()}><KeyRound size={15} /> {busy ? "בודק..." : "בדיקה ושמירה"}</button>
          </div>
          <p className="settings-hint">
            את המפתח מעתיקים ב-Apify Console, תחת Settings → API &amp; Integrations.
            לפני השמירה המפתח נבדק מול Apify, ונשמר מוצפן בשרת. אחרי השמירה הוא לא מוצג שוב, רק 4 התווים האחרונים שלו.
          </p>
        </form>

        {apify.configured && (
          <div className="settings-actions">
            <button className="button ghost" disabled={busy} onClick={() => void apifyRun("testApifyToken", {}, (result) =>
              [`המפתח תקין${result.usage?.username ? ` (חשבון ${result.usage.username})` : ""}.`, usageText(result.usage)].filter(Boolean).join(" "))}>
              <Check size={15} /> בדיקת המפתח השמור
            </button>
            <button className="button ghost danger" disabled={busy} onClick={() => {
              if (confirm("למחוק את המפתח השמור? המערכת תחזור להשתמש במפתח שמוגדר ב-GitHub.")) {
                void apifyRun("clearApifyToken", {}, () => "המפתח נמחק מהאתר.");
              }
            }}><Trash2 size={15} /> מחיקת המפתח השמור</button>
          </div>
        )}
        <Note message={message} />
      </div>
    </section>
  );
}
