import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { getRuntimeSecrets } from "./runtime-secrets.mts";
import { currentVersions } from "./users.mts";
import type { Role } from "./storage.mts";

const COOKIE_NAME = "mx_session";
const MONTH_SECONDS = 60 * 60 * 24 * 30;

export interface Session {
  role: Role;
  /** Forer signed in with the temporary password and must set his own before anything else. */
  mustChange: boolean;
}

function equalText(a: string, b: string) {
  const left = createHash("sha256").update(a).digest();
  const right = createHash("sha256").update(b).digest();
  return timingSafeEqual(left, right);
}

async function sign(payload: string) {
  const secrets = await getRuntimeSecrets();
  return createHmac("sha256", secrets.sessionSecret).update(`v2|${payload}`).digest("base64url");
}

/** Payload is role.expiry.passwordVersion, so a password change signs out that user's older sessions. */
export async function createSessionCookie(role: Role, version: number) {
  const expires = Math.floor(Date.now() / 1000) + MONTH_SECONDS;
  const payload = `${role}.${expires}.${version}`;
  const token = `${payload}.${await sign(payload)}`;
  return `${COOKIE_NAME}=${token}; Path=/; Max-Age=${MONTH_SECONDS}; HttpOnly; Secure; SameSite=Strict`;
}

export function clearSessionCookie() {
  return `${COOKIE_NAME}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Strict`;
}

export async function getSession(request: Request): Promise<Session | null> {
  const cookie = request.headers.get("cookie") ?? "";
  const pair = cookie.split(/;\s*/).find((part) => part.startsWith(`${COOKIE_NAME}=`));
  const token = pair?.slice(COOKIE_NAME.length + 1) ?? "";
  const parts = token.split(".");
  // Sessions from before the two-user update have a different shape and are refused.
  if (parts.length !== 4) return null;
  const [role, expires, version, signature] = parts as [string, string, string, string];
  if (role !== "forer" && role !== "noam") return null;
  if (!/^\d+$/.test(expires) || !/^\d+$/.test(version)) return null;
  if (Number(expires) < Math.floor(Date.now() / 1000)) return null;
  if (!equalText(signature, await sign(`${role}.${expires}.${version}`))) return null;
  const versions = await currentVersions();
  if (Number(version) !== versions[role]) return null;
  return { role, mustChange: role === "forer" && !versions.forerSet };
}

export async function requireSession(request: Request) {
  const session = await getSession(request);
  if (!session) throw new Error("Unauthorized");
  return session;
}

export function clientIp(request: Request) {
  return request.headers.get("x-nf-client-connection-ip")
    ?? request.headers.get("x-forwarded-for")?.split(",")[0]?.trim()
    ?? "unknown";
}
