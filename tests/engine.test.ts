import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { eq, sql } from "drizzle-orm";
import { integer, json, numeric, PgDialect, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { Database } from "../src/engine/database.ts";
import { UnsupportedError } from "../src/engine/errors.ts";
import { introspect } from "../src/engine/introspect.ts";
import { parseStatement } from "../src/engine/sql.ts";

const read = (table: Parameters<typeof introspect>[0]) => introspect(table, new PgDialect());

describe("unsupported features stop", () => {
  for (const text of [
    `select "a" from "t" inner join "u" on "t"."id" = "u"."id"`,
    `select "a" from "t" group by "a"`,
    `select distinct "a" from "t"`,
    `select "a" from (select 1) "t"`,
    `select "a" from "t" where "a" like 'x%'`,
    `select "a" from "t" where exists (select 1 from "u")`,
    `select sum("a") from "t"`,
    `select 1.5 from "t"`,
    `with "x" as (select 1) select "a" from "x"`,
    `update "t" set "a" = 1 from "u"`,
    `savepoint sp1`,
    `select "a" from "t"; delete from "t"`,
    `select "a" from "t" order by "a" nulls first`,
    `insert into "t" ("a") select "a" from "u"`,
  ]) {
    it(text, () => assert.throws(() => parseStatement(text), UnsupportedError));
  }

  it("a column type", () => {
    assert.throws(() => read(pgTable("t", { a: numeric("a") })), /the type numeric of t\.a/);
    assert.throws(() => read(pgTable("t", { a: json("a") })), /the type json of t\.a/);
  });
  it("a default or an index that it can't evaluate", () => {
    assert.throws(() => read(pgTable("t", { a: uuid("a").defaultRandom() })), UnsupportedError);
    assert.throws(
      () => read(pgTable("t", { a: text("a") }, (table) => [uniqueIndex("lower_a").on(sql`lower(${table.a})`)])),
      /the expression in unique index lower_a/,
    );
  });
  it("a text order, which depends on the collation", async () => {
    const database = new Database([read(pgTable("t", { a: text("a") }))]);
    database.seed("t", { a: "x" });
    await assert.rejects(database.execute(database.begin(), `select "a" from "t" where "a" > $1`, ["b"]), UnsupportedError);
  });
});

describe("the seed", () => {
  const parents = pgTable("parents", { id: integer("id").primaryKey(), at: timestamp("at").defaultNow() });
  const children = pgTable("children", { id: integer("id").primaryKey(), parent: integer("parent").references(() => parents.id) });
  it("fills defaults and keeps constraints", () => {
    const database = new Database([read(parents), read(children)]);
    database.seed("parents", { id: 1 });
    assert.deepEqual(database.getRows("parents"), [{ id: 1, at: "2000-01-01 00:00:00" }]);
    assert.throws(() => database.seed("parents", { id: 1 }), /repeats a key of parents_pkey/);
    assert.throws(() => database.seed("children", { id: 1, parent: 9 }), /breaks children_parent_parents_id_fkey/);
  });
});

it("reads a partial unique index with its predicate", () => {
  const table = pgTable("t", { a: integer("a"), b: integer("b") }, (t) => [uniqueIndex("one").on(t.a).where(eq(t.b, 1))]);
  assert.deepEqual(read(table).uniques[0].where, {
    kind: "compare",
    operator: "=",
    left: { kind: "column", table: "t", name: "b" },
    right: { kind: "literal", value: 1 },
  });
});
