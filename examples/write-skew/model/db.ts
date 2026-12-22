import { drizzle } from "drizzle-tla";
import { doctors } from "../src/schema";

export const db = drizzle({
  tables: [doctors],
  seed: (insert) => insert(doctors, [{ id: 1, isOnCall: true }, { id: 2, isOnCall: true }]),
});
