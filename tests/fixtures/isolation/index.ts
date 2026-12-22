import { db } from "../db";
import { orders } from "../schema";

export const run = async () => {
  await db.transaction((tx) => tx.select().from(orders), { isolationLevel: "serializable" });
};
