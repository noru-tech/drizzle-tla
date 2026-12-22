import { sql } from "drizzle-orm";
import { db } from "../db";

export const run = async () => {
  try {
    await db.execute(sql`select pg_advisory_xact_lock(1)`);
  } catch {
    return "failed";
  }
  return "done";
};
