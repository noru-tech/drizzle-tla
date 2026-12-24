// Small random programs that touch the same few rows, to compare the reduced search with the full one.
// node src/cli.ts checks/generated.ts --mode compare --workers 4
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";

const db = drizzle(process.env.DATABASE_URL!);
export const setup = `
  create table parent (id int primary key, n int not null, label text unique);
  create table child (id serial primary key, parent_id int references parent on delete cascade, n int not null);
  create table note (id serial primary key, child_n int not null, parent_id int references parent on delete set null);
  create table other (id int primary key, n int not null);
  insert into parent values (1, 1, 'a'), (2, 2, 'b');
  insert into child (parent_id, n) values (1, 1), (2, 2);
  insert into note (child_n, parent_id) values (1, 1);
  insert into other values (1, 1), (2, 2);
`;
const STATEMENTS = [
  "select sum(n)::int as v from parent", "select count(*)::int as v from child", "select count(parent_id)::int as v from note", "select sum(n)::int as v from other",
  "select n as v from parent where id = 1 for update", "select n as v from other where id = 1 for share",
  "update parent set n = n + 1 where id = 1", "update parent set n = n * 2 where id = 1", "update parent set label = 'c' where id = 2", "update child set n = n + 1 where parent_id = 1",
  "update other set n = n + 1 where id = 1", "update other set n = n * 3 where id = 2", "update other set n = (select sum(n) from child) where id = 1",
  "insert into child (parent_id, n) values (1, 5) returning n as v", "insert into note (child_n, parent_id) values (7, 2)", "insert into parent values (3, 3, 'c')", "insert into parent values (3, 3, 'c') on conflict do nothing",
  "delete from parent where id = 1", "delete from parent where id = 2", "delete from child where n = 1",
];
let state = 12345;
const next = (limit: number) => {
  state = (Math.imul(state, 1103515245) + 12345) >>> 0;
  return (state >>> 8) % limit;
};
export const calls = Object.fromEntries(
  Array.from({ length: 16 }, (_item, index) => {
    const statements = Array.from({ length: 1 + next(3) }, () => STATEMENTS[next(STATEMENTS.length)]);
    const inTransaction = next(4) > 0;
    const run = async (on: { execute: typeof db.execute }) => {
      const seen: unknown[] = [];
      for (const text of statements) seen.push((await on.execute(sql.raw(text))).rows[0]?.v);
      return seen;
    };
    return [`p${index}`, () => (inTransaction ? db.transaction((tx) => run(tx as any)) : run(db))];
  }),
);
