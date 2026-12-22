import { eq } from "drizzle-orm";
import { db } from "../../stub.ts";
import { seats } from "../../schema.ts";
export const read = async (id: 1) => {
  const [row] = await db.select({ left: seats.left }).from(seats).where(eq(seats.id, id));
  return row.left;
};
