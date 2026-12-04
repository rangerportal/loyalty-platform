// Scheduled Netlify Function: birthday, anniversary and win-back messages.
// Runs every day at 9:00 AM India time (03:30 UTC; India has no daylight saving).
import type { Config } from "@netlify/functions";
import { neon } from "@neondatabase/serverless";

export default async () => {
  const dbUrl = Netlify.env.get("DATABASE_URL");
  if (!dbUrl) { console.error("DATABASE_URL is not set"); return; }
  const sql = neon(dbUrl);
  const [row] = await sql`select run_daily_automations() as result`;
  console.log("daily automations:", JSON.stringify(row.result));
};

export const config: Config = {
  schedule: "30 3 * * *",
};
