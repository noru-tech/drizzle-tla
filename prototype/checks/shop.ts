// SQL and types that the in-memory model refuses. Runs on Drizzle 0.45 and on 1.0.
import { randomUUID } from "node:crypto";
import { and, eq, gte, sql, sum } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { date, integer, jsonb, numeric, pgTable, serial, text, timestamp, uuid } from "drizzle-orm/pg-core";

const accounts = pgTable("accounts", { id: integer("id").primaryKey(), name: text("name").notNull(), settings: jsonb("settings").$type<Record<string, unknown>>().notNull() });
const entries = pgTable("entries", {
  id: uuid("id").primaryKey().defaultRandom(), number: serial("number"), accountId: integer("account_id").notNull(),
  amount: numeric("amount").notNull(), day: date("day").notNull().default(sql`current_date`), createdAt: timestamp("created_at").notNull().defaultNow(),
});
const db = drizzle(process.env.DATABASE_URL!);

export const setup = `
  create table accounts (id int primary key, name text not null, settings jsonb not null);
  create table entries (id uuid primary key default gen_random_uuid(), number serial, account_id int not null references accounts, amount numeric not null, day date not null default current_date, created_at timestamp not null default now());
  insert into accounts values (1, 'A', '{"a": 1}'), (2, 'B', '{}');
  insert into entries (account_id, amount) values (1, 100), (2, 100);
`;

const getBalance = async (tx: any, id: number) => {
  const [row] = await tx.select({ total: sum(entries.amount), name: accounts.name }).from(accounts)
    .leftJoin(entries, eq(entries.accountId, accounts.id)).where(eq(accounts.id, id)).groupBy(accounts.id);
  return Number(row.total);
};
const withdraw = (isolationLevel: "read committed" | "repeatable read" | "serializable") => () =>
  db.transaction(async (tx) => {
    if ((await getBalance(tx, 1)) < 80) return "refused";
    const [entry] = await tx.insert(entries).values({ accountId: 1, amount: "-80" }).returning();
    return entry;
  }, { isolationLevel });
const withRetry = async <Value>(run: () => Promise<Value>) => {
  for (;;) {
    try { return await run(); } catch (error: any) { if ((error.cause?.code ?? error.code) !== "40001") throw error; }
  }
};
const touch = (ids: number[]) => () =>
  db.transaction(async (tx) => { for (const id of ids) await tx.update(accounts).set({ name: "x" }).where(eq(accounts.id, id)); });

export const calls = {
  withdraw: withdraw("read committed"),
  withdrawRepeatable: withdraw("repeatable read"),
  withdrawSerializable: withdraw("serializable"),
  withdrawSerializableRetried: () => withRetry(withdraw("serializable")),
  withdrawAdvisory: () => db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(1)`);
    if ((await getBalance(tx, 1)) < 80) return "refused";
    await tx.insert(entries).values({ accountId: 1, amount: "-80" });
    return "ok";
  }),
  mergeSettings: async () => {
    const [account] = await db.select().from(accounts).where(eq(accounts.id, 1));
    const n = (account.settings.n as number | undefined) ?? 0;
    await db.update(accounts).set({ settings: { ...account.settings, n: n + 1 } }).where(eq(accounts.id, 1));
  },
  mergeSettingsAtomic: async () => {
    await db.update(accounts).set({ settings: sql`${accounts.settings} || jsonb_build_object('n', coalesce((${accounts.settings}->>'n')::int, 0) + 1)` }).where(eq(accounts.id, 1));
  },
  addWithClientId: async () => {
    const id = randomUUID();
    await db.insert(entries).values({ id, accountId: 2, amount: "1" });
    return db.transaction(async (tx) => tx.transaction(async (inner) => (await inner.select().from(entries).where(and(eq(entries.id, id), gte(entries.number, 1)))).length));
  },
  transfer: touch([1, 2]),
  transferReversed: touch([2, 1]),
  addTwo: async () => { await Promise.all([db.insert(entries).values({ accountId: 2, amount: "1" }), db.insert(entries).values({ accountId: 2, amount: "2" })]); },
};
