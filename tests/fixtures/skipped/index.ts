import { eq } from "drizzle-orm";
import { db } from "../db";
import { orders } from "../schema";

export const open = async (id: 1) => {
  await db.update(orders).set({ status: "open" }).where(eq(orders.id, id));
};
export const pay = async (id: any) => {
  await db.update(orders).set({ status: "paid" }).where(eq(orders.id, id));
};
