import type { Config, Context } from "@netlify/functions";
import { ingestExternalResults, type ExternalWatchResult } from "./_shared/external-ingest.mts";
import { FACEBOOK_TARGET, requireGithubOidc } from "./_shared/github-oidc.mts";
import { json, safeError } from "./_shared/http.mts";
import { readWatches } from "./_shared/storage.mts";
import { facebookCredentialsForWorkflow, publicFacebookSettings, recordFacebookRun } from "./_shared/facebook-settings.mts";

const MAX_FACEBOOK_WATCHES = 10;

export default async (request: Request, _context: Context) => {
  try {
    // Only facebook.yml on main, verified by GitHub's signature, gets past this line.
    await requireGithubOidc(request, FACEBOOK_TARGET);
    if (request.method === "GET") {
      const watches = (await readWatches())
        .filter((watch) => watch.active && watch.platform === "facebook")
        .sort((a, b) => a.position - b.position)
        .slice(0, MAX_FACEBOOK_WATCHES)
        .map(({ id, query }) => ({ id, query }));
      const credentials = watches.length ? await facebookCredentialsForWorkflow() : null;
      const lastRunAt = (await publicFacebookSettings()).lastRun?.at ?? null;
      return json({ watches, credentials, lastRunAt });
    }
    if (request.method === "POST") {
      const body = await request.json().catch(() => ({})) as {
        results?: ExternalWatchResult[];
        run?: { ok?: unknown; code?: unknown; detail?: unknown };
        cookies?: unknown;
      };
      await recordFacebookRun({ ...(body.run ?? {}), cookies: body.cookies });
      if (!Array.isArray(body.results) || body.results.length === 0) return json({ checked: 0, inserted: 0, failed: 0 });
      return json(await ingestExternalResults(body.results, "facebook"));
    }
    return json({ error: "Method not allowed" }, 405);
  } catch (error) {
    const unauthorized = error instanceof Error && error.message === "Unauthorized";
    return json({ error: unauthorized ? "Unauthorized" : safeError(error) }, unauthorized ? 401 : 500);
  }
};

export const config: Config = {
  path: "/api/facebook-ingest",
  method: ["GET", "POST"],
};
