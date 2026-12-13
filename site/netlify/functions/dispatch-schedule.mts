import type { Config } from "@netlify/functions";
import { dispatchWorkflow, hasGithubToken } from "./_shared/github-dispatch.mts";
import { dueBoards } from "./_shared/due.mts";

export default async () => {
  if (!(await hasGithubToken())) return;
  for (const platform of await dueBoards()) {
    await dispatchWorkflow(platform, "schedule").catch(() => undefined);
  }
};

export const config: Config = {
  schedule: "*/5 * * * *",
};
