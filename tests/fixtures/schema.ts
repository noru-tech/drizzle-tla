import { bigint, integer, pgEnum, pgTable, serial, text, timestamp, varchar } from "drizzle-orm/pg-core";

export const status = pgEnum("status", ["open", "paid"]);
export const orders = pgTable("orders", {
  id: integer("id").primaryKey(),
  status: status("status").notNull().default("open"),
  total: bigint("total", { mode: "number" }).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});
export const payments = pgTable("payments", {
  id: serial("id").primaryKey(),
  orderId: integer("order_id").notNull().unique().references(() => orders.id, { onDelete: "cascade" }),
  note: varchar("note", { length: 20 }),
});
