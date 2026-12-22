import { integer, pgTable } from "drizzle-orm/pg-core";
export const seats = pgTable("seats", { id: integer("id").primaryKey(), left: integer("left").notNull() });
