import { eq } from "drizzle-orm";
import { db } from "./db";
import { events } from "./schema";

/** Two calls can both read the last seat, and both sell it. */
export const bookSeat = (eventId: number) =>
  db.transaction(async (tx) => {
    const [event] = await tx.select().from(events).where(eq(events.id, eventId));
    if (event === undefined || event.seatsLeft < 1) return false;
    await tx.update(events).set({ seatsLeft: event.seatsLeft - 1 }).where(eq(events.id, eventId));
    return true;
  });

/** The row lock makes the second call wait, then read the seats that the first one left. */
export const bookSeatLocked = (eventId: number) =>
  db.transaction(async (tx) => {
    const [event] = await tx.select().from(events).where(eq(events.id, eventId)).for("update");
    if (event === undefined || event.seatsLeft < 1) return false;
    await tx.update(events).set({ seatsLeft: event.seatsLeft - 1 }).where(eq(events.id, eventId));
    return true;
  });
