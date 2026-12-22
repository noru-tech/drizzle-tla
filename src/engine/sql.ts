import { UnsupportedError } from "./errors.ts";

export type Value = string | number | boolean | null;

export type Expression =
  | { kind: "literal"; value: Value }
  | { kind: "param"; index: number }
  | { kind: "column"; table: string | undefined; name: string }
  | { kind: "and" | "or"; items: Expression[] }
  | { kind: "not"; item: Expression }
  | { kind: "isNull"; item: Expression; negated: boolean }
  | { kind: "in"; item: Expression; list: Expression[]; negated: boolean }
  | { kind: "compare"; operator: string; left: Expression; right: Expression }
  | { kind: "arithmetic"; operator: string; left: Expression; right: Expression }
  | { kind: "coalesce"; items: Expression[] }
  | { kind: "now" }
  | { kind: "count"; item: Expression | undefined }
  | { kind: "default" };

export type LockMode = "key share" | "share" | "no key update" | "update";

export interface Output {
  name: string;
  expression: Expression;
}

export interface Assignment {
  column: string;
  expression: Expression;
}

export interface Conflict {
  columns: string[] | undefined;
  /** The predicate of a partial index in the conflict target. */
  targetWhere: Expression | undefined;
  set: Assignment[] | undefined;
  where: Expression | undefined;
}

export type Statement =
  | {
      kind: "select";
      table: string;
      outputs: Output[];
      where: Expression | undefined;
      orderBy: { expression: Expression; descending: boolean }[];
      limit: Expression | undefined;
      offset: Expression | undefined;
      lock: { mode: LockMode; wait: "block" | "nowait" | "skip locked" } | undefined;
    }
  | {
      kind: "insert";
      table: string;
      columns: string[];
      rows: Expression[][];
      conflict: Conflict | undefined;
      returning: Output[];
    }
  | { kind: "update"; table: string; set: Assignment[]; where: Expression | undefined; returning: Output[] }
  | { kind: "delete"; table: string; where: Expression | undefined; returning: Output[] };

interface Token {
  kind: "name" | "word" | "number" | "string" | "param" | "symbol" | "end";
  text: string;
}

// A shared RegExp with the g or y flag would keep its lastIndex, and make the state depend on the last statement.
const TOKEN =
  /^\s*(?:"((?:[^"]|"")*)"|([A-Za-z_][A-Za-z0-9_]*)|(\d+)(?![\d.])|'((?:[^']|'')*)'|\$(\d+)|(<>|!=|<=|>=|::|[(),.*=<>+-]))/;

const tokenize = (text: string): Token[] => {
  const tokens: Token[] = [];
  let rest = text.trimEnd();
  while (rest !== "") {
    const match = TOKEN.exec(rest);
    if (match === null) throw new UnsupportedError(`the SQL at "${rest.slice(0, 30)}" in: ${text}`);
    rest = rest.slice(match[0].length);
    if (match[1] !== undefined) tokens.push({ kind: "name", text: match[1].replaceAll('""', '"') });
    else if (match[2] !== undefined) tokens.push({ kind: "word", text: match[2].toLowerCase() });
    else if (match[3] !== undefined) tokens.push({ kind: "number", text: match[3] });
    else if (match[4] !== undefined) tokens.push({ kind: "string", text: match[4].replaceAll("''", "'") });
    else if (match[5] !== undefined) tokens.push({ kind: "param", text: match[5] });
    else tokens.push({ kind: "symbol", text: match[6] });
  }
  tokens.push({ kind: "end", text: "" });
  return tokens;
};

const COMPARISONS = new Set(["=", "<>", "!=", "<", "<=", ">", ">="]);
const RESERVED = new Set([
  "from", "where", "order", "limit", "offset", "for", "on", "returning", "and", "or", "not", "is", "in", "between",
  "as", "asc", "desc", "nulls", "set", "values", "group", "having", "union", "join", "inner", "left", "right", "full",
  "cross", "like", "ilike", "similar", "exists", "any", "all", "select", "with", "using", "case", "distinct",
]);

class Parser {
  text: string;
  tokens: Token[];
  at = 0;

  constructor(text: string) {
    this.text = text;
    this.tokens = tokenize(text);
  }

  fail(): never {
    const next = this.tokens[this.at];
    throw new UnsupportedError(`${next.kind === "end" ? "the end" : `"${next.text}"`} in: ${this.text}`);
  }
  is(text: string, offset = 0) {
    const token = this.tokens[this.at + offset];
    return token !== undefined && (token.kind === "word" || token.kind === "symbol") && token.text === text;
  }
  take(...words: string[]) {
    if (!words.every((word, offset) => this.is(word, offset))) return false;
    this.at += words.length;
    return true;
  }
  expect(...words: string[]) {
    if (!this.take(...words)) this.fail();
  }
  name(): string {
    const token = this.tokens[this.at];
    if (token.kind === "name" || (token.kind === "word" && !RESERVED.has(token.text))) {
      this.at += 1;
      return token.text;
    }
    return this.fail();
  }
  list<Item>(read: () => Item): Item[] {
    const items = [read()];
    while (this.take(",")) items.push(read());
    return items;
  }
  names(): string[] {
    this.expect("(");
    const names = this.list(() => this.name());
    this.expect(")");
    return names;
  }
  table(): string {
    const first = this.name();
    return this.take(".") ? `${first}.${this.name()}` : first;
  }

  expression(): Expression {
    const items = [this.conjunction()];
    while (this.take("or")) items.push(this.conjunction());
    return items.length === 1 ? items[0] : { kind: "or", items };
  }
  conjunction(): Expression {
    const items = [this.negation()];
    while (this.take("and")) items.push(this.negation());
    return items.length === 1 ? items[0] : { kind: "and", items };
  }
  negation(): Expression {
    return this.take("not") ? { kind: "not", item: this.negation() } : this.comparison();
  }
  comparison(): Expression {
    const left = this.sum();
    const token = this.tokens[this.at];
    if (token.kind === "symbol" && COMPARISONS.has(token.text)) {
      this.at += 1;
      return { kind: "compare", operator: token.text === "!=" ? "<>" : token.text, left, right: this.sum() };
    }
    if (this.take("is", "not", "null")) return { kind: "isNull", item: left, negated: true };
    if (this.take("is", "null")) return { kind: "isNull", item: left, negated: false };
    const negated = this.is("not") && (this.is("in", 1) || this.is("between", 1));
    if (negated) this.at += 1;
    if (this.take("in")) {
      this.expect("(");
      const list = this.list(() => this.expression());
      this.expect(")");
      return { kind: "in", item: left, list, negated };
    }
    if (this.take("between")) {
      const low = this.sum();
      this.expect("and");
      const between: Expression = {
        kind: "and",
        items: [
          { kind: "compare", operator: ">=", left, right: low },
          { kind: "compare", operator: "<=", left, right: this.sum() },
        ],
      };
      return negated ? { kind: "not", item: between } : between;
    }
    return left;
  }
  sum(): Expression {
    let left = this.product();
    while (this.is("+") || this.is("-")) {
      const operator = this.tokens[this.at++].text;
      left = { kind: "arithmetic", operator, left, right: this.product() };
    }
    return left;
  }
  product(): Expression {
    let left = this.primary();
    while (this.take("*")) left = { kind: "arithmetic", operator: "*", left, right: this.primary() };
    return left;
  }
  primary(): Expression {
    const token = this.tokens[this.at];
    if (token.kind === "number") {
      this.at += 1;
      return { kind: "literal", value: Number(token.text) };
    }
    if (token.kind === "string") {
      this.at += 1;
      return { kind: "literal", value: token.text };
    }
    if (token.kind === "param") {
      this.at += 1;
      return { kind: "param", index: Number(token.text) - 1 };
    }
    if (this.take("-")) {
      return { kind: "arithmetic", operator: "-", left: { kind: "literal", value: 0 }, right: this.primary() };
    }
    if (this.take("(")) {
      const inner = this.expression();
      this.expect(")");
      return inner;
    }
    if (this.take("true")) return { kind: "literal", value: true };
    if (this.take("false")) return { kind: "literal", value: false };
    if (this.take("null")) return { kind: "literal", value: null };
    if (this.take("default")) return { kind: "default" };
    if (this.take("now", "(", ")")) return { kind: "now" };
    if (this.take("count", "(", "*", ")")) return { kind: "count", item: undefined };
    if (this.is("count") && this.is("(", 1)) {
      this.at += 2;
      if (this.is("distinct")) this.fail();
      const item = this.expression();
      this.expect(")");
      return { kind: "count", item };
    }
    if (this.is("coalesce") && this.is("(", 1)) {
      this.at += 2;
      const items = this.list(() => this.expression());
      this.expect(")");
      return { kind: "coalesce", items };
    }
    if (this.is("(", 1)) this.fail();
    const parts = [this.name()];
    while (this.take(".")) parts.push(this.name());
    return { kind: "column", table: parts.length > 1 ? parts.slice(0, -1).join(".") : undefined, name: parts[parts.length - 1] };
  }

  outputs(): Output[] {
    return this.list(() => {
      const expression = this.expression();
      const name = this.take("as") ? this.name() : expression.kind === "column" ? expression.name : expression.kind;
      return { name, expression };
    });
  }
  where() {
    return this.take("where") ? this.expression() : undefined;
  }
  returning(): Output[] {
    return this.take("returning") ? this.outputs() : [];
  }
  assignments(): Assignment[] {
    return this.list(() => {
      const column = this.name();
      this.expect("=");
      return { column, expression: this.expression() };
    });
  }

  select(): Statement {
    const outputs = this.outputs();
    this.expect("from");
    const table = this.table();
    const where = this.where();
    const orderBy = this.take("order", "by")
      ? this.list(() => {
          const expression = this.expression();
          const descending = this.take("desc");
          if (!descending) this.take("asc");
          return { expression, descending };
        })
      : [];
    const limit = this.take("limit") ? this.primary() : undefined;
    const offset = this.take("offset") ? this.primary() : undefined;
    if (!this.take("for")) return { kind: "select", table, outputs, where, orderBy, limit, offset, lock: undefined };
    const mode: LockMode = this.take("no", "key", "update")
      ? "no key update"
      : this.take("key", "share")
        ? "key share"
        : this.take("share")
          ? "share"
          : this.take("update")
            ? "update"
            : this.fail();
    const wait = this.take("skip", "locked") ? "skip locked" : this.take("nowait") || this.take("no", "wait") ? "nowait" : "block";
    return { kind: "select", table, outputs, where, orderBy, limit, offset, lock: { mode, wait } };
  }

  insert(): Statement {
    this.expect("into");
    const table = this.table();
    const columns = this.names();
    this.expect("values");
    const rows = this.list(() => {
      this.expect("(");
      const row = this.list(() => this.expression());
      this.expect(")");
      return row;
    });
    return { kind: "insert", table, columns, rows, conflict: this.conflict(), returning: this.returning() };
  }

  conflict(): Conflict | undefined {
    if (!this.take("on", "conflict")) return undefined;
    const columns = this.is("(") ? this.names() : undefined;
    const targetWhere = this.where();
    this.expect("do");
    if (this.take("nothing")) return { columns, targetWhere, set: undefined, where: undefined };
    this.expect("update", "set");
    return { columns, targetWhere, set: this.assignments(), where: this.where() };
  }

  statement(): Statement {
    let statement: Statement;
    if (this.take("select")) statement = this.select();
    else if (this.take("insert")) statement = this.insert();
    else if (this.take("update")) {
      const table = this.table();
      this.expect("set");
      statement = { kind: "update", table, set: this.assignments(), where: this.where(), returning: this.returning() };
    } else if (this.take("delete", "from")) {
      statement = { kind: "delete", table: this.table(), where: this.where(), returning: this.returning() };
    } else return this.fail();
    this.finish();
    return statement;
  }
  finish() {
    if (this.tokens[this.at].kind !== "end") this.fail();
  }
}

export const parseStatement = (text: string): Statement => new Parser(text).statement();

export const parseExpression = (text: string): Expression => {
  const parser = new Parser(text);
  const expression = parser.expression();
  parser.finish();
  return expression;
};
