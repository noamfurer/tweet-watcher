import { readIngestStatus, readWatches, type Platform } from "./storage.mts";
import { lastDispatch } from "./github-dispatch.mts";
import { publicFacebookSettings } from "./facebook-settings.mts";
import { isActiveWindow } from "./schedule.mts";

/** Minutes between automatic searches on each board. */
export const INTERVAL_MINUTES: Record<Platform, number> = { x: 15, facebook: 60 };

/**
 * GitHub's own schedule is best-effort and often late or skipped, so Netlify,
 * whose schedule is reliable, checks every 5 minutes and starts any search that is due.
 * GitHub's schedule stays as a backup; the scripts skip a run that comes too soon after another.
 */
export async function dueBoards(now = Date.now()) {
  if (!isActiveWindow(new Date(now))) return [];
  const watches = await readWatches();
  const due: Platform[] = [];

  if (watches.some((watch) => watch.active && watch.platform === "x")) {
    const status = await readIngestStatus("x");
    const last = Math.max(status?.completedAt ?? status?.startedAt ?? 0, (await lastDispatch("x"))?.at ?? 0);
    if (now - last >= INTERVAL_MINUTES.x * 60_000) due.push("x");
  }

  if (watches.some((watch) => watch.active && watch.platform === "facebook")) {
    const facebook = await publicFacebookSettings();
    const last = Math.max(facebook.lastRun?.at ?? 0, (await lastDispatch("facebook"))?.at ?? 0);
    if (facebook.configured && now - last >= INTERVAL_MINUTES.facebook * 60_000) due.push("facebook");
  }
  return due;
}
