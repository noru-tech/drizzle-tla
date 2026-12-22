import { eq } from "drizzle-orm";
import { db } from "../db";
import { orders } from "../schema";

export const payBoth = async (first: 1 | 2) => {
  await db.transaction(async (tx) => {
    await tx.update(orders).set({ status: "paid" }).where(eq(orders.id, first));
    await tx.update(orders).set({ status: "paid" }).where(eq(orders.id, 3 - first));
  });
};
