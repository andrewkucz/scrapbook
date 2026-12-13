import { definePlugin } from "nitro";

import { boot, jobs } from "../services";

/** Runs at server start: migrations, then pg-boss workers + cron inside the web process. */
export default definePlugin(async (nitro) => {
  await boot();
  nitro.hooks.hook("close", () => jobs.stop());
});
