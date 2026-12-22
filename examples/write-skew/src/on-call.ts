import { count, eq } from "drizzle-orm";
import { db } from "./db";
import { doctors } from "./schema";

/** Two doctors can both see two on call, and both leave. Neither call writes a row that the other one read and locked. */
export const goOffCall = (doctorId: number) =>
  db.transaction(async (tx) => {
    const [onCall] = await tx.select({ total: count() }).from(doctors).where(eq(doctors.isOnCall, true));
    if (onCall.total < 2) return false;
    await tx.update(doctors).set({ isOnCall: false }).where(eq(doctors.id, doctorId));
    return true;
  });

/** Locking every row that the decision rests on makes the second call decide again. */
export const goOffCallLocked = (doctorId: number) =>
  db.transaction(async (tx) => {
    const onCall = await tx.select().from(doctors).where(eq(doctors.isOnCall, true)).orderBy(doctors.id).for("update");
    if (onCall.length < 2) return false;
    await tx.update(doctors).set({ isOnCall: false }).where(eq(doctors.id, doctorId));
    return true;
  });
