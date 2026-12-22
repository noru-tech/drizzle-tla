import { integer, pgTable } from "drizzle-orm/pg-core";

export const events = pgTable("events", {
  id: integer("id").primaryKey(),
  seatsLeft: integer("seats_left").notNull(),
});
