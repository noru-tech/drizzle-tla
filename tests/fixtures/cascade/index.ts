import { eq } from "drizzle-orm";
import { db } from "../db";
import { orders, payments } from "../schema";

/** Correct code that uses a date, a foreign key and a cascade. It must pass. */
export const pay = async (orderId: 1) => {
  try {
    await db.insert(payments).values({ orderId }).onConflictDoNothing();
    return true;
  } catch {
    return false;
  }
};
export const cancel = async (orderId: 1) => {
  const [order] = await db.delete(orders).where(eq(orders.id, orderId)).returning();
  return order === undefined ? "gone" : order.createdAt.toISOString();
};
export const everyPaymentHasAnOrder = () => {
  const ids = db.committed(orders).map((order) => order.id);
  return db.committed(payments).every((payment) => ids.includes(payment.orderId));
};
