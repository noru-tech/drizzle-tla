import { and, eq, gt, sql } from "drizzle-orm";
import { db, getLeft } from "../../db.ts";
import { seats } from "../../schema.ts";

export const book = async (id: 1) =>
  db.transaction(async (tx) => {
    const [row] = await tx.select({ left: seats.left }).from(seats).where(eq(seats.id, id)).for("update");
    if (row.left < 1) return false;
    await tx.update(seats).set({ left: row.left - 1 }).where(eq(seats.id, id));
    return true;
  });
export const cancel = async (id: 1) =>
  db.transaction(async (tx) => {
    const [row] = await tx.select({ left: seats.left }).from(seats).where(eq(seats.id, id)).for("update");
    if (row.left > 0) return false;
    await tx.update(seats).set({ left: row.left + 1 }).where(eq(seats.id, id));
    return true;
  });
