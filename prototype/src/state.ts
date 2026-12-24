// Reads, resets and compares the test database.
import type pg from "pg";

const quote = (name: string) => `"${name.replaceAll('"', '""')}"`;

export interface Snapshot {
  tables: string[];
  sequences: string[];
  rows: string[][];
  /** All starting data as text, to tell a generated value from one that was there. */
  text: string;
  /** The starting times in it, in milliseconds. */
  times: Set<number>;
  reset: (rows: string[][]) => Promise<void>;
  read: () => Promise<string[][]>;
}

const SEQUENCE_STEP = 1_000_000;

export const takeSnapshot = async (client: pg.Client, fixedText: string): Promise<Snapshot> => {
  const { rows: found } = await client.query(`
    select c.oid::int, n.nspname, c.relname,
      array(select attname::text from pg_attribute where attrelid = c.oid and attnum > 0 and not attisdropped and attgenerated = '' order by attnum) as columns,
      array(select conrelid::int from pg_constraint where confrelid = c.oid and contype = 'f') as children
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where c.relkind = 'r' and n.nspname not in ('pg_catalog', 'information_schema', 'drizzle', 'drizzle_tla') order by 2, 3`);
  const tables = found.map((table) => `${quote(table.nspname)}.${quote(table.relname)}`);
  await client.query("create schema drizzle_tla");
  for (const [index, table] of tables.entries()) {
    await client.query(`create table drizzle_tla.t${index} as select row_number() over (order by ctid) as drizzle_tla_order, * from ${table}`);
  }
  // Each sequence hands out numbers from a range of its own, so that a generated number can be told from other numbers.
  const { rows: sequenceRows } = await client.query(
    `select format('%I.%I', schemaname, sequencename) as name, max_value::float8 as max from pg_sequences where schemaname not in ('drizzle', 'drizzle_tla') order by 1`,
  );
  const sequences = sequenceRows.filter((row) => row.max > SEQUENCE_STEP * (sequenceRows.length + 2)).map((row) => row.name as string);
  const setSequences = sequences.length === 0 ? "" :
    `select ${sequences.map((name, index) => `setval('${name.replaceAll("'", "''")}', ${(index + 1) * SEQUENCE_STEP})`).join(", ")};`;
  const readText = tables.length === 0 ? "select 1 where false" :
    `select ${tables.map((table, index) => `array(select to_jsonb(t)::text from ${table} t order by t.ctid) as t${index}`).join(", ")}`;
  const read = async () => {
    const { rows } = await client.query(readText);
    return tables.map((_table, index) => rows[0][`t${index}`] as string[]);
  };
  const initial = await read();
  await client.query(setSequences);
  const position = new Map(found.map((table, index) => [table.oid as number, index]));
  const reset = async (rows: string[][]) => {
    const changed = new Set<number>();
    const add = (index: number) => {
      if (changed.has(index)) return;
      changed.add(index);
      // Postgres empties a table only together with those that refer to it.
      for (const child of found[index].children as number[]) add(position.get(child)!);
    };
    for (const index of tables.keys()) if (rows[index].join("\n") !== initial[index].join("\n")) add(index);
    if (changed.size === 0) return void (await client.query(setSequences));
    const list = [...changed];
    await client.query(`begin; set local session_replication_role = replica; truncate ${list.map((index) => tables[index]).join(", ")};
      ${list.map((index) => {
        const columns = (found[index].columns as string[]).map(quote).join(", ");
        return `insert into ${tables[index]} (${columns}) overriding system value select ${columns} from drizzle_tla.t${index} order by drizzle_tla_order;`;
      }).join("\n")} commit; ${setSequences}`);
  };
  const text = fixedText + JSON.stringify(initial);
  return { tables, sequences, rows: initial, text, times: new Set((text.match(TIMESTAMP) ?? []).map(readTime)), reset, read };
};

const TIMESTAMP = /\d{4}-\d\d-\d\d[T ]\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d(?::?\d\d)?)?/g;
const readTime = (value: string) =>
  Date.parse(/(Z|[+-]\d\d(:?\d\d)?)$/.test(value.slice(10)) ? value.replace(" ", "T").replace(/([+-]\d\d)$/, "$1:00") : `${value.replace(" ", "T")}Z`);
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;

const permute = <Item>(items: Item[]): Item[][] =>
  items.length < 2 ? [items] : items.flatMap((item, index) => permute(items.toSpliced(index, 1)).map((rest) => [item, ...rest]));

/** The strings in each column and in each place of the results. */
const listValues = (results: string[], rows: string[][]) => {
  const places = new Map<string, string[]>();
  const visit = (place: string, value: unknown) => {
    if (typeof value === "object" && value !== null) {
      for (const [key, item] of Object.entries(value)) visit(Array.isArray(value) ? `${place}[]` : `${place}.${key}`, item);
    } else if (typeof value === "string" && value.length >= 6) {
      places.set(place, [...(places.get(place) ?? []), JSON.stringify(value).slice(1, -1)]);
    }
  };
  const parse = (text: string): unknown => {
    try { return JSON.parse(text); } catch { return undefined; }
  };
  for (const [index, result] of results.entries()) visit(`result ${index}`, parse(result));
  for (const [index, table] of rows.entries()) for (const row of table) visit(`table ${index}`, parse(row));
  return places;
};

/**
 * Finds the places whose strings differ between two runs of the same order. The app made them at random, in a way that
 * the search does not control, such as nanoid's pool of random bytes.
 */
export const findRandom = (first: { results: string[]; rows: string[][] }, second: { results: string[]; rows: string[][] }) => {
  const [left, right] = [listValues(first.results, first.rows), listValues(second.results, second.rows)];
  return [...left.keys()].filter((place) => [...left.get(place)!].sort().join("\n") !== [...(right.get(place) ?? [])].sort().join("\n"));
};

/**
 * Describes an outcome so that two are equal when only generated values differ: times, random ids and sequence numbers
 * depend on the run. Generated ids get names, and the names are tried in every order.
 */
export const describeOutcome = (snapshot: Snapshot, results: string[], rows: string[][], startedAt: number, random: ReadonlySet<string>) => {
  const names = new Map<string, string>();
  for (const [place, values] of listValues(results, rows)) {
    if (!random.has(place)) continue;
    for (const value of values) if (!snapshot.text.includes(value)) names.set(value, "random");
  }
  const last = (snapshot.sequences.length + 1) * SEQUENCE_STEP;
  const clean = (text: string) =>
    text
      .replace(TIMESTAMP, (value) => {
        const time = readTime(value);
        // The app reads a starting time back with fewer digits, or in another format.
        if (snapshot.times.has(time)) return `<time ${time}>`;
        return `<now+${Math.floor((time - startedAt + 5000) / 10_000)}0s>`;
      })
      .replace(UUID, (value) => {
        if (!snapshot.text.includes(value) && !value.startsWith("00000000-")) names.set(value, "uuid");
        return value;
      })
      .replace(/\b\d{7,10}\b/g, (value) => {
        const number = Number(value);
        if (number > SEQUENCE_STEP && number < last && number % SEQUENCE_STEP < 10_000 && !snapshot.text.includes(value)) {
          names.set(value, `s${Math.floor(number / SEQUENCE_STEP)}`);
        }
        return value;
      });
  const cleanResults = results.map(clean);
  const cleanRows = rows.map((table) => table.map(clean));
  // A value that appears once relates to nothing, so it needs no name of its own.
  const all = JSON.stringify([cleanResults, cleanRows]);
  const generated = [...names.keys()].filter((value) => all.split(value).length > 2);
  const single = [...names.keys()].filter((value) => !generated.includes(value));
  const write = (order: string[]) => {
    const hide = (text: string) => single.reduce((result, value) => result.replaceAll(value, `<${names.get(value)}>`), text);
    const replace = (text: string) => order.reduce((result, value, index) => result.replaceAll(value, `<${names.get(value)}#${index}>`), hide(text));
    return JSON.stringify([cleanResults.map(replace), cleanRows.map((table) => table.map(replace).sort())]);
  };
  // With more values, a wrong naming can only cause a false alarm, never a false pass.
  return generated.length > 5 ? write(generated) : permute(generated).map(write).sort()[0];
};
