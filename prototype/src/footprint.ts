// Works out which tables a statement can touch, so that the search needn't swap statements that can't affect each other.
import type pg from "pg";

type Access = "read" | "key" | "write";
/** The tables that a statement touches, or undefined when it may touch anything. */
export type Footprint = Map<string, Access> | undefined;

interface Link {
  child: string;
  parent: string;
  /** Whether deleting or updating the parent changes the child. */
  cascades: boolean;
}

export interface Catalog {
  tables: Map<string, string[]>;
  links: Link[];
  /** Whether the text can do more than its tables show, through a view, a trigger or a function with side effects. */
  isOpaque: RegExp | undefined;
}

const HARMLESS = ["random", "gen_random_uuid", "uuid_generate_v4", "clock_timestamp", "timeofday", "statement_timestamp"];

export const readCatalog = async (client: pg.Client): Promise<Catalog> => {
  const { rows: tables } = await client.query(`
    select n.nspname as schema, c.relname as name from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where c.relkind in ('r', 'p') and n.nspname not in ('pg_catalog', 'information_schema', 'drizzle_tla')`);
  const { rows: links } = await client.query(`
    select cn.nspname || '.' || cc.relname as child, parent_schema.nspname || '.' || pc.relname as parent,
      c.confdeltype not in ('a', 'r') or c.confupdtype not in ('a', 'r') as cascades
    from pg_constraint c join pg_class cc on cc.oid = c.conrelid join pg_namespace cn on cn.oid = cc.relnamespace
    join pg_class pc on pc.oid = c.confrelid join pg_namespace parent_schema on parent_schema.oid = pc.relnamespace where c.contype = 'f'`);
  const { rows: names } = await client.query(`
    select c.relname as name from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where c.relkind in ('v', 'm', 'f', 'S') and n.nspname not in ('pg_catalog', 'information_schema')
        and not exists (select 1 from pg_extension e join pg_depend d on d.refobjid = e.oid where d.objid = c.oid)
    union select c.relname from pg_trigger t join pg_class c on c.oid = t.tgrelid where not t.tgisinternal
    union select c.relname from pg_rewrite r join pg_class c on c.oid = r.ev_class join pg_namespace n on n.oid = c.relnamespace
      where c.relkind = 'r' and n.nspname not in ('pg_catalog', 'information_schema')
    union select c.relname from pg_class c join pg_inherits i on c.oid in (i.inhrelid, i.inhparent)
    union select proname from pg_proc p where provolatile = 'v' and proname <> all($1) and pronamespace <> 'pg_toast'::regnamespace`, [HARMLESS]);
  const byName = new Map<string, string[]>();
  for (const { schema, name } of tables) byName.set(name, [...(byName.get(name) ?? []), `${schema}.${name}`]);
  const words = names.map((row) => (row.name as string).replaceAll(/[^\w]/g, "\\$&"));
  return { tables: byName, links, isOpaque: words.length === 0 ? undefined : new RegExp(`(?<![\\w])(${words.join("|")})(?![\\w])`, "i") };
};

const STRONGER: Record<Access, number> = { read: 0, key: 1, write: 2 };

export const getFootprint = (catalog: Catalog, text: string): Footprint => {
  const bare = text.replaceAll(/'(?:[^']|'')*'/g, "''");
  // Quoted names of tables with a trigger, a view and so on, or a call of a function that may do anything.
  const opaque = catalog.isOpaque?.exec(bare);
  if (opaque) return undefined;
  if (/^\s*(savepoint|release)\b/i.test(bare)) return new Map();
  if (!/^\s*(select|insert|update|delete|with)\b/i.test(bare)) return undefined;
  const found: Footprint = new Map();
  const add = (table: string, access: Access) => {
    if (STRONGER[access] >= STRONGER[found.get(table) ?? "read"]) found.set(table, access);
  };
  const isWrite = /\b(insert\s+into|update|delete\s+from|merge)\b/i.test(bare) || /\bfor\s+(update|no\s+key|share|key)/i.test(bare);
  const changed: string[] = [];
  for (const word of new Set(bare.match(/[A-Za-z_][\w$]*|"[^"]+"/g) ?? [])) {
    for (const table of catalog.tables.get(word.replaceAll('"', "")) ?? catalog.tables.get(word.toLowerCase()) ?? []) {
      // Being named in a write is enough to count as written: finding the real target would need a parser.
      add(table, isWrite ? "write" : "read");
      if (isWrite) changed.push(table);
    }
  }
  for (let table = changed.pop(); table !== undefined; table = changed.pop()) {
    for (const link of catalog.links) {
      if (link.child === table) add(link.parent, "key");
      if (link.parent !== table || (/^\s*insert\b/i.test(bare) && !/\bdo\s+update\b/i.test(bare))) continue;
      if (link.cascades && found.get(link.child) !== "write") {
        changed.push(link.child);
        add(link.child, "write");
      } else add(link.child, "read");
    }
  }
  // A cascade may reach a table with a trigger.
  if ([...found.keys()].some((table) => catalog.isOpaque?.test(table))) return undefined;
  return found;
};

export const merge = (left: Footprint, right: Footprint): Footprint => {
  if (left === undefined || right === undefined) return undefined;
  const merged = new Map(left);
  for (const [table, access] of right) if (STRONGER[access] >= STRONGER[merged.get(table) ?? "read"]) merged.set(table, access);
  return merged;
};

/** Whether swapping two statements could change anything. */
export const canAffect = (left: Footprint, right: Footprint) => {
  if (left === undefined || right === undefined) return true;
  for (const [table, access] of left) {
    const other = right.get(table);
    if (other !== undefined && (access === "write" || other === "write")) return true;
  }
  return false;
};
