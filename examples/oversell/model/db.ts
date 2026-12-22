import { drizzle } from "drizzle-tla";
import { events } from "../src/schema";

export const db = drizzle({
  tables: [events],
  seed: (insert) => insert(events, [{ id: 1, seatsLeft: 1 }]),
});
