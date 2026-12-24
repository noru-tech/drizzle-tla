// Fuzzes the SQL engine. What it does not understand must stop with UnsupportedError: never crash in another way, and
// never be skipped.
import assert from "node:assert/strict";
import { it } from "node:test";
import * as fc from "fast-check";
import { Database } from "../src/engine/database.ts";
import { PostgresError, UnsupportedError } from "../src/engine/errors.ts";
import { introspect } from "../src/engine/introspect.ts";
import { parseStatement } from "../src/engine/sql.ts";
import { boolean, integer, PgDialect, pgTable, text } from "drizzle-orm/pg-core";

// fast-check's assert returns a promise. Without await, a failure would go unseen.
const RUNS = Number(process.env.FUZZ_RUNS ?? 20_000);

const STATEMENTS = [
  `select "a", count(*) from "t" where ("t"."a" = $1 and not "b" is null) or "a" in (1, 2)`,
  `select "a" from "t" where "a" between 1 and 3 order by "a" desc limit 2 offset 1 for no key update skip locked`,
  `insert into "t" ("a", "b") values (default, 'x'), ($1, null) on conflict ("a") do update set "b" = excluded."b" returning "a"`,
  `insert into "t" ("a") values (1) on conflict do nothing`,
  `update "t" set "a" = "t"."a" + 1, "c" = true where coalesce("a", 0) >= 2 returning "a", "b"`,
  `delete from "t" where "a" <> 1`,
];
const split = (statement: string) => statement.match(/"[^"]*"|'[^']*'|\$\d+|\w+|<>|<=|>=|[^\s\w]/g) ?? [];
const WORDS = [
  ...new Set(STATEMENTS.flatMap(split)),
  ..."join inner left on group by having distinct union with exists like ilike any all case when then end cast :: || / % ; -- /* */ is true false nulls first last using as of sum max lower interval 1.5 1e3 E'x' [ ] { } ~ @".split(" "),
];
const word = fc.constantFrom(...WORDS);

const parse = (statement: string) => {
  try {
    return parseStatement(statement);
  } catch (error) {
    assert.ok(error instanceof UnsupportedError, `${statement}\n${String(error)}`);
    return undefined;
  }
};

it("parses any words or stops", async () => {
  await fc.assert(fc.property(fc.array(word, { maxLength: 25 }), (words) => void parse(words.join(" "))), { numRuns: RUNS });
  await fc.assert(fc.property(fc.string({ unit: "binary", maxLength: 60 }), (statement) => void parse(statement)), { numRuns: RUNS });
});

it("never skips an added word", async () => {
  // Words that change nothing in Postgres either.
  const isHarmless = (added: string, statement: string) =>
    ["(", ")", "as"].includes(added) || (added === "all" && statement.startsWith("select")) || added === "--" || added === "/*";
  await fc.assert(
    fc.property(fc.constantFrom(...STATEMENTS), fc.nat(), word, (statement, seed, added) => {
      const words = split(statement);
      const position = seed % (words.length + 1);
      const changed = [...words.slice(0, position), added, ...words.slice(position)].join(" ");
      const result = parse(changed);
      if (result === undefined || isHarmless(added, statement)) return;
      assert.notDeepEqual(result, parseStatement(statement), `"${added}" was skipped in: ${changed}`);
    }),
    { numRuns: RUNS },
  );
});

it("runs a changed statement or fails as Postgres would", async () => {
  const table = pgTable("t", { a: integer("a").primaryKey(), b: text("b"), c: boolean("c") });
  const definition = introspect(table, new PgDialect());
  await fc.assert(
    fc.asyncProperty(fc.constantFrom(...STATEMENTS), fc.nat(), word, fc.constantFrom(1, 2, null, "x"), async (statement, seed, replacement, param) => {
      const words = split(statement);
      words[seed % words.length] = replacement;
      const database = new Database([definition]);
      database.seed("t", { a: 1, b: "x", c: true });
      try {
        await database.execute(database.begin(), words.join(" "), [param]);
      } catch (error) {
        assert.ok(error instanceof UnsupportedError || error instanceof PostgresError, `${words.join(" ")}\n${String(error)}`);
      }
    }),
    { numRuns: RUNS },
  );
});
