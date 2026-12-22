import { eq } from "drizzle-orm";
import { db } from "./db";
import { users } from "./schema";

/** Two calls can both see a free email. The unique constraint then fails one with an error nobody handles. */
export const signUp = async (email: string) => {
  const [existing] = await db.select({ id: users.id }).from(users).where(eq(users.email, email));
  if (existing !== undefined) return "taken";
  await db.insert(users).values({ email });
  return "created";
};

/** The insert itself decides, so the loser gets the ordinary answer. */
export const signUpOnce = async (email: string) => {
  const created = await db.insert(users).values({ email }).onConflictDoNothing({ target: users.email }).returning({ id: users.id });
  return created.length === 1 ? "created" : "taken";
};
