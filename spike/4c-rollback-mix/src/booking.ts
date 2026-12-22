import { and, eq, gt, sql } from "drizzle-orm";
import { db, getLeft } from "../../db.ts";
import { seats } from "../../schema.ts";

export const book = async (id: 1) =>
  db.transaction(async (tx) => {
    const [row] = await tx.select({ left: seats.left }).from(seats).where(eq(seats.id, id)).for("update");
    if (row.left < 1) throw new Error("sold out");
    await tx.update(seats).set({ left: row.left - 1 }).where(eq(seats.id, id));
    return true;
  });
export const reset = async (id: 1) => { await db.update(seats).set({ left: 1 }).where(eq(seats.id, id)); };
export const inRange = () => getLeft() === 0 || getLeft() === 1;
