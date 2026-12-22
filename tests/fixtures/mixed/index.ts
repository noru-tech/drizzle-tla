import { DrizzleQueryError } from "drizzle-orm";
import { db } from "../db";
import { payments } from "../schema";

/** Correct code that uses a regular expression, defaults and a caught constraint. It must pass. */
export const pay = async (orderId: 1, note: "cash" | "bad note!") => {
  if (!/^[a-z]+$/.test(note)) return "invalid";
  try {
    await db.insert(payments).values({ orderId, note });
    return "paid";
  } catch (error) {
    const cause = error instanceof DrizzleQueryError ? (error.cause as { code?: string; constraint?: string }) : undefined;
    if (cause?.code === "23505" && cause.constraint === "payments_order_id_key") return "already paid";
    if (cause?.code === "23503") return "no such order";
    throw error;
  }
};
