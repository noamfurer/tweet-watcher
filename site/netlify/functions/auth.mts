import type { Context } from "@netlify/functions";
import {
  clearSessionCookie,
  clientIp,
  createSessionCookie,
  getSession,
} from "./_shared/auth.mts";
import { json } from "./_shared/http.mts";
import { checkPassword, loginBlockedFor, recordLogin, ROLE_NAMES, setForerPassword } from "./_shared/users.mts";

export default async (request: Request, _context: Context) => {
  if (request.method === "GET") {
    const session = await getSession(request);
    return json(session
      ? { unlocked: true, role: session.role, name: ROLE_NAMES[session.role], mustChange: session.mustChange }
      : { unlocked: false });
  }
  if (request.method === "DELETE") {
    return json({ ok: true }, 200, { "Set-Cookie": clearSessionCookie() });
  }
  if (request.method !== "POST") return json({ error: "Method not allowed" }, 405);

  const body = await request.json().catch(() => ({})) as { action?: string; password?: string; next?: string };

  // First-time setup: Forer replaces the temporary password with his own.
  if (body.action === "setup") {
    const session = await getSession(request);
    if (!session || !session.mustChange) return json({ error: "נדרשת כניסה מחדש" }, 401);
    try {
      const version = await setForerPassword(String(body.next ?? ""), null);
      return json({ ok: true, role: "forer", name: ROLE_NAMES.forer, mustChange: false }, 200, {
        "Set-Cookie": await createSessionCookie("forer", version),
      });
    } catch (error) {
      return json({ error: error instanceof Error ? error.message : "השמירה נכשלה" }, 400);
    }
  }

  const ip = clientIp(request);
  const blockedMinutes = await loginBlockedFor(ip);
  if (blockedMinutes) {
    return json({ error: `יותר מדי ניסיונות כושלים. אפשר לנסות שוב בעוד ${blockedMinutes} דקות.` }, 429);
  }
  const result = body.password ? await checkPassword(String(body.password)) : null;
  await recordLogin(ip, Boolean(result));
  if (!result) {
    await new Promise((resolve) => setTimeout(resolve, 450));
    return json({ error: "סיסמה שגויה, נסה שוב." }, 401);
  }
  return json(
    { ok: true, role: result.role, name: ROLE_NAMES[result.role], mustChange: result.mustChange },
    200,
    { "Set-Cookie": await createSessionCookie(result.role, result.version) },
  );
};
