import { drizzle } from "drizzle-tla";
import * as schema from "../src/schema";

export const db = drizzle({ tables: schema });
