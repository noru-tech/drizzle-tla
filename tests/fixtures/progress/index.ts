import { eq } from "drizzle-orm";
import { db } from "../db";
import { orders } from "../schema";

export const pay = async (id: 1) => {
  await db.update(orders).set({ status: "paid" }).where(eq(orders.id, id));
};
export const neverPaid = () => db.committed(orders).every((order) => order.status === "open");
