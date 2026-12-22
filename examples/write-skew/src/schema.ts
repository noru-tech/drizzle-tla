import { boolean, integer, pgTable } from "drizzle-orm/pg-core";

export const doctors = pgTable("doctors", {
  id: integer("id").primaryKey(),
  isOnCall: boolean("is_on_call").notNull(),
});
