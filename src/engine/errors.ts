/** SQL, a type or a setting that the model does not cover. The check must stop, never skip it. */
export class UnsupportedError extends Error {
  constructor(what: string) {
    super(`drizzle-tla does not support ${what}`);
    this.name = "UnsupportedError";
  }
}

/** An error Postgres would return, with the fields that `pg` puts on it. */
export class PostgresError extends Error {
  code: string;
  constraint: string | undefined;
  constructor(code: string, message: string, constraint?: string) {
    super(message);
    this.name = "error";
    this.code = code;
    this.constraint = constraint;
  }
}
