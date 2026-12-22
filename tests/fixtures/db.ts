import { drizzle } from "drizzle-tla";
import * as schema from "./schema";

export const db = drizzle({
  tables: schema,
  seed: (insert) => insert(schema.orders, [{ id: 1, total: 5 }, { id: 2, total: 7, createdAt: new Date("2026-01-02T03:04:05Z") }]),
});
