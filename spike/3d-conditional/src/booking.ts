import { and, eq, gt, sql } from "drizzle-orm";
import { db, getLeft } from "../../db.ts";
import { seats } from "../../schema.ts";
export const book = async (id: 1) => {
  const rows = await db.update(seats).set({ left: sql`${seats.left} - 1` })
    .where(and(eq(seats.id, id), gt(seats.left, 0))).returning({ left: seats.left });
  return rows.length === 1;
};
