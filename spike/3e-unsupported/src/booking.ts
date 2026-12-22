import { and, eq, gt, sql } from "drizzle-orm";
import { db, getLeft } from "../../db.ts";
import { seats } from "../../schema.ts";
export const book = async (id: 1) => {
  await db.delete(seats).where(eq(seats.id, id));
};
