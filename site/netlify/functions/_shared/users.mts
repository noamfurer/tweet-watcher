import { createHash, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import { getRuntimeSecrets } from "./runtime-secrets.mts";
import { readEncrypted, writeEncrypted, type Role } from "./storage.mts";

/**
 * Forer's one-time setup password. Only its salted scrypt hash is kept here.
 * It opens Forer's screen only until Forer saves a password of his own;
 * from then on it is refused.
 */
const TEMP_FORER_SALT = "5a4fdcc548252f8906d98446bc43d8c1";
const TEMP_FORER_HASH = "c25be26238cb10ebce6d5d0b8c0536b39a33eeb7bd26c5598b861d7f327c0d00";

const USERS_KEY = "users.v1";
const GUARD_KEY = "login-guard.v1";
const MAX_FAILS = 8;
const FAIL_WINDOW_MS = 15 * 60_000;
const LOCK_MS = 15 * 60_000;

export const ROLE_NAMES: Record<Role, string> = { forer: "פורר", noam: "נועם עדי" };

interface Credential {
  salt: string;
  hash: string;
  /** Bumped on every change, which signs out that user's other sessions. */
  version: number;
  updatedAt: number;
}

interface Users {
  forer?: Credential;
  noam?: Credential;
}

function sameHex(a: string, b: string) {
  const left = createHash("sha256").update(a).digest();
  const right = createHash("sha256").update(b).digest();
  return timingSafeEqual(left, right);
}

const hashWith = (password: string, salt: string) => scryptSync(password, salt, 32).toString("hex");

function newCredential(password: string, previous?: Credential): Credential {
  const salt = randomBytes(16).toString("hex");
  return { salt, hash: hashWith(password, salt), version: (previous?.version ?? 0) + 1, updatedAt: Date.now() };
}

const readUsers = () => readEncrypted<Users>(USERS_KEY, {});
const writeUsers = (value: Users) => writeEncrypted(USERS_KEY, value);

async function matchesNoam(password: string, users: Users) {
  if (users.noam) return sameHex(hashWith(password, users.noam.salt), users.noam.hash);
  // Until Forer sets one, Noam Adi keeps the site's original password.
  const secrets = await getRuntimeSecrets();
  return sameHex(hashWith(password, secrets.passwordSalt), secrets.passwordHash);
}

export function matchesTempPassword(password: string) {
  return sameHex(hashWith(password, TEMP_FORER_SALT), TEMP_FORER_HASH);
}

export interface LoginResult {
  role: Role;
  version: number;
  mustChange: boolean;
}

export async function checkPassword(password: string): Promise<LoginResult | null> {
  const users = await readUsers();
  if (users.forer) {
    if (sameHex(hashWith(password, users.forer.salt), users.forer.hash)) {
      return { role: "forer", version: users.forer.version, mustChange: false };
    }
  } else if (matchesTempPassword(password)) {
    return { role: "forer", version: 0, mustChange: true };
  }
  if (await matchesNoam(password, users)) {
    return { role: "noam", version: users.noam?.version ?? 0, mustChange: false };
  }
  return null;
}

/** The session version each role must carry; a lower one means the password changed since. */
export async function currentVersions() {
  const users = await readUsers();
  return {
    forer: users.forer?.version ?? 0,
    noam: users.noam?.version ?? 0,
    forerSet: Boolean(users.forer),
  };
}

function validateNew(password: string) {
  if (password.length < 8) throw new Error("הסיסמה צריכה להיות באורך 8 תווים לפחות");
  if (password.length > 200) throw new Error("הסיסמה ארוכה מדי");
  if (matchesTempPassword(password)) throw new Error("אי אפשר להשתמש בסיסמה הזמנית");
}

/** Sets Forer's password. `current` is required once a password of his own exists. */
export async function setForerPassword(next: string, current: string | null) {
  validateNew(next);
  const users = await readUsers();
  if (users.forer) {
    if (!current || !sameHex(hashWith(current, users.forer.salt), users.forer.hash)) {
      throw new Error("הסיסמה הנוכחית שגויה");
    }
  }
  if (await matchesNoam(next, users)) throw new Error("הסיסמה של פורר חייבת להיות שונה מזו של נועם עדי");
  users.forer = newCredential(next, users.forer);
  await writeUsers(users);
  return users.forer.version;
}

export async function setNoamPassword(next: string) {
  validateNew(next);
  const users = await readUsers();
  if (users.forer && sameHex(hashWith(next, users.forer.salt), users.forer.hash)) {
    throw new Error("הסיסמה של נועם עדי חייבת להיות שונה מזו של פורר");
  }
  users.noam = newCredential(next, users.noam);
  await writeUsers(users);
}

export async function passwordInfo() {
  const users = await readUsers();
  return {
    forerUpdatedAt: users.forer?.updatedAt ?? null,
    noamUpdatedAt: users.noam?.updatedAt ?? null,
  };
}

/* ---------- brute-force guard, per client address ---------- */

interface GuardEntry { fails: number; since: number; until: number }
type Guard = Record<string, GuardEntry>;

const clientKey = (ip: string) => createHash("sha256").update(`login:${ip}`).digest("hex").slice(0, 24);

export async function loginBlockedFor(ip: string) {
  const guard = await readEncrypted<Guard>(GUARD_KEY, {});
  const entry = guard[clientKey(ip)];
  return entry && entry.until > Date.now() ? Math.ceil((entry.until - Date.now()) / 60_000) : 0;
}

export async function recordLogin(ip: string, ok: boolean) {
  const guard = await readEncrypted<Guard>(GUARD_KEY, {});
  const now = Date.now();
  for (const [key, entry] of Object.entries(guard)) {
    if (entry.until < now && now - entry.since > FAIL_WINDOW_MS) delete guard[key];
  }
  const key = clientKey(ip);
  if (ok) {
    if (!guard[key]) return;
    delete guard[key];
  } else {
    const entry = guard[key] && now - guard[key].since <= FAIL_WINDOW_MS ? guard[key] : { fails: 0, since: now, until: 0 };
    entry.fails += 1;
    if (entry.fails >= MAX_FAILS) entry.until = now + LOCK_MS;
    guard[key] = entry;
  }
  await writeEncrypted(GUARD_KEY, guard);
}
