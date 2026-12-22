import { and, count, desc, eq, gt, gte, inArray, ne, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pg-proxy";
import { accounts, bookings, posts, users } from "./schema.ts";

export interface Query {
  sql: string;
  params: unknown[];
}
export type Step = "begin" | "commit" | "rollback" | Query;

const db = drizzle(async () => ({ rows: [] }));
const balance = { balance: accounts.balance };
const query = (builder: { toSQL(): Query }): Query => {
  const { sql: text, params } = builder.toSQL();
  return { sql: text, params };
};
const transaction = (...builders: { toSQL(): Query }[]): Step[] => ["begin", ...builders.map(query), "commit"];
const read = (id: number) => db.select(balance).from(accounts).where(eq(accounts.id, id));
const set = (id: number, value: number) => db.update(accounts).set({ balance: value }).where(eq(accounts.id, id));
const add = (id: number, by: number) =>
  db.update(accounts).set({ balance: sql`${accounts.balance} + ${by}` }).where(eq(accounts.id, id));
const account = (id: number, value: number) => db.insert(accounts).values({ id, owner: "n", balance: value });
const booking = (userId: number, slot: number) => db.insert(bookings).values({ userId, slot });

export const accountPrograms: Record<string, Step[]> = {
  "read, set": transaction(read(1), set(1, 9)),
  "read for update, set": transaction(read(1).for("update"), set(1, 8)),
  "read for no key update": transaction(read(1).for("no key update"), read(1)),
  "read for share, add": transaction(read(1).for("share"), add(1, 1)),
  "read for key share, add": transaction(read(1).for("key share"), add(1, 2)),
  "add 1, add 2": transaction(add(1, 3), add(2, 3)),
  "add 2, add 1": transaction(add(2, 4), add(1, -4)),
  "charge every rich account": transaction(
    db.update(accounts).set({ balance: sql`${accounts.balance} - 5` }).where(gte(accounts.balance, 5)).returning({ id: accounts.id, ...balance }),
    db.select(balance).from(accounts).where(gt(accounts.balance, 0)),
  ),
  "conditional charge": [query(db.update(accounts).set({ balance: sql`${accounts.balance} - 7` }).where(and(eq(accounts.id, 1), gte(accounts.balance, 7))).returning(balance))],
  delete: transaction(db.delete(accounts).where(eq(accounts.id, 1)).returning({ id: accounts.id })),
  "delete, insert": transaction(db.delete(accounts).where(eq(accounts.id, 1)), account(1, 50)),
  "change key": transaction(db.update(accounts).set({ id: 4 }).where(eq(accounts.id, 1)), read(4)),
  "insert 4": transaction(account(4, 1), read(4)),
  "insert 4 or nothing": transaction(account(4, 2).onConflictDoNothing().returning({ id: accounts.id }), read(4)),
  "upsert 1": transaction(
    account(1, 3).onConflictDoUpdate({ target: accounts.id, set: { balance: sql`${accounts.balance} + excluded.balance` } }).returning(balance),
  ),
  "upsert 4": transaction(
    account(4, 3).onConflictDoUpdate({ target: accounts.id, set: { balance: sql`${accounts.balance} + 1` } }).returning(balance),
  ),
  "count, set": transaction(db.select({ n: count() }).from(accounts).where(gt(accounts.balance, 0)), set(3, 0)),
  "take richest, skip locked": transaction(
    db.select({ id: accounts.id, ...balance }).from(accounts).orderBy(desc(accounts.balance)).limit(1).for("update", { skipLocked: true }),
  ),
  "take richest": transaction(
    db.select({ id: accounts.id, ...balance }).from(accounts).where(gt(accounts.balance, 4)).orderBy(desc(accounts.balance)).limit(1).for("update"),
    read(1),
  ),
  "no wait": transaction(read(1).for("update", { noWait: true }), add(1, 5)),
  "overdraw, read": transaction(add(1, -11), read(1)),
  "set, roll back": ["begin", query(set(1, 77)), "rollback"],
};

export const userPrograms: Record<string, Step[]> = {
  "sign up c": transaction(db.insert(users).values({ id: 10, email: "c@x" }), db.select({ id: users.id }).from(users).where(eq(users.email, "c@x"))),
  "check, sign up c": transaction(db.select({ id: users.id }).from(users).where(eq(users.email, "c@x")), db.insert(users).values({ id: 11, email: "c@x" })),
  "sign up c or nothing": [query(db.insert(users).values({ id: 12, email: "c@x" }).onConflictDoNothing({ target: users.email }).returning({ id: users.id }))],
  "sign up c, roll back": ["begin", query(db.insert(users).values({ id: 13, email: "c@x" })), "rollback"],
  "delete user 1": transaction(db.delete(users).where(eq(users.id, 1))),
  "delete user 2": transaction(db.delete(users).where(eq(users.id, 2))),
  "delete post, user 2": transaction(db.delete(posts).where(eq(posts.userId, 2)), db.delete(users).where(eq(users.id, 2))),
  "post by 2": transaction(db.insert(posts).values({ id: 5, userId: 2 })),
  "post by 10": transaction(db.insert(posts).values({ id: 6, userId: 10 })),
  "rename 1": transaction(db.update(users).set({ name: "z" }).where(eq(users.id, 1)), db.select({ name: users.name }).from(users).where(ne(users.id, 2))),
  "change email 2": transaction(db.update(users).set({ email: "c@x" }).where(eq(users.id, 2))),
  "book 1, slot 2": transaction(booking(1, 2), booking(1, 3)),
  "book 2, slot 1": transaction(booking(2, 1)),
  "book slot 1 or nothing": transaction(booking(2, 1).onConflictDoNothing().returning({ slot: bookings.slot })),
  "book slots 3, 2": transaction(booking(2, 3), booking(2, 2)),
  "cancel slot 1": transaction(db.update(bookings).set({ isActive: false }).where(and(eq(bookings.slot, 1), eq(bookings.isActive, true))).returning({ slot: bookings.slot })),
  "move bookings to 2": transaction(db.update(bookings).set({ userId: 2 }).where(inArray(bookings.userId, [1]))),
};
