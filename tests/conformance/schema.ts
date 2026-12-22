import { eq, sql } from "drizzle-orm";
import { boolean, check, integer, pgTable, serial, text, uniqueIndex } from "drizzle-orm/pg-core";

export const accounts = pgTable(
  "accounts",
  { id: integer("id").primaryKey(), owner: text("owner").notNull(), balance: integer("balance").notNull() },
  (table) => [check("balance_positive", sql`${table.balance} >= 0`)],
);
export const users = pgTable("users", {
  id: integer("id").primaryKey(),
  email: text("email").notNull().unique(),
  name: text("name"),
});
export const bookings = pgTable(
  "bookings",
  {
    id: serial("id").primaryKey(),
    userId: integer("user_id").references(() => users.id, { onDelete: "cascade" }),
    slot: integer("slot").notNull(),
    isActive: boolean("is_active").notNull().default(true),
  },
  (table) => [uniqueIndex("bookings_active_slot").on(table.slot).where(eq(table.isActive, true))],
);
export const posts = pgTable("posts", {
  id: integer("id").primaryKey(),
  userId: integer("user_id").notNull().references(() => users.id),
});
export const tables = [accounts, users, bookings, posts];

// Written by hand, so a mistake in reading the Drizzle schema shows up as a difference.
export const DDL = `
drop table if exists posts, bookings, users, accounts;
create table accounts (id integer primary key, owner text not null, balance integer not null,
  constraint balance_positive check (balance >= 0));
create table users (id integer primary key, email text not null constraint users_email_key unique, name text);
create table bookings (id serial primary key, user_id integer constraint bookings_user_id_users_id_fkey references users (id) on delete cascade,
  slot integer not null, is_active boolean not null default true);
create unique index bookings_active_slot on bookings (slot) where is_active = true;
create table posts (id integer primary key, user_id integer not null constraint posts_user_id_users_id_fkey references users (id));
`;
export const SEED = [
  `insert into accounts (id, owner, balance) values (1, 'a', 10), (2, 'b', 0), (3, 'c', 5)`,
  `insert into users (id, email, name) values (1, 'a@x', 'a'), (2, 'b@x', null)`,
  `insert into bookings (user_id, slot) values (1, 1)`,
  `insert into posts (id, user_id) values (1, 2)`,
];
export const FINAL = [
  "select id, owner, balance from accounts",
  "select id, email, name from users",
  "select user_id, slot, is_active from bookings",
  "select id, user_id from posts",
];
