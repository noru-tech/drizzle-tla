// Patches the app's copy of pg, so that every statement waits until the search lets it go.
import { AsyncLocalStorage, AsyncResource } from "node:async_hooks";

export interface Statement {
  /** The call and the position among its statements, the same in every run. */
  key: string;
  call: number;
  text: string;
  params: readonly unknown[];
  pid: number;
  send: () => void;
  outcome: string | undefined;
}

export interface CallState {
  /** Connects and statements such as `begin` that take no step of their own. */
  busy: number;
  held: Statement[];
  sent: Statement[];
  isSettled: boolean;
  count: number;
}

export const currentCall = new AsyncLocalStorage<number>();
export let calls: CallState[] = [];
/** A reason that this check can't cover the code. It is kept, so that the app can't catch it. */
export const problems: string[] = [];
/** The text that opened each connection's transaction. */
export const openings = new Map<number, string>();

export const startCalls = (count: number) => {
  calls = Array.from({ length: count }, () => ({ busy: 0, held: [], sent: [], isSettled: false, count: 0 }));
};

// A snapshot starts with the first statement after these, not with them, so their order can't matter.
const TAKES_NO_STEP = /^\s*(begin|start\s+transaction|set\s+transaction)\b/i;
const OWNER = Symbol("call");

let connecting = 0;
/** Whether a connection comes from a copy of pg that holds its statements. Another one would escape the search. */
export const isKnownClient = () => connecting > 0;

export const holdStatements = (pg: any) => {
  const { connect: open } = pg.Client.prototype;
  pg.Client.prototype.connect = function (...values: any[]) {
    connecting++;
    try {
      return open.apply(this, values);
    } finally {
      connecting--;
    }
  };

  const { connect } = pg.Pool.prototype;
  pg.Pool.prototype.connect = function (callback?: (...values: any[]) => void) {
    const call = currentCall.getStore();
    if (call === undefined) return connect.call(this, callback);
    const state = calls[call];
    state.busy++;
    const own = (client: any) => {
      state.busy--;
      if (client) client[OWNER] = call;
    };
    if (callback !== undefined) {
      const bound = AsyncResource.bind(callback);
      return connect.call(this, (error: unknown, client: any, release: unknown) => {
        own(client);
        bound(error, client, release);
      });
    }
    return connect.call(this).then(
      (client: any) => (own(client), client),
      (error: unknown) => {
        own(undefined);
        throw error;
      },
    );
  };

  const { query } = pg.Client.prototype;
  pg.Client.prototype.query = function (config: any, values?: any, callback?: any) {
    const call = currentCall.getStore() ?? this[OWNER];
    if (call === undefined) return query.call(this, config, values, callback);
    const state = calls[call];
    if (typeof config?.submit === "function") {
      problems.push("a cursor or a query stream");
      throw new Error("drizzle-tla: cursors are not supported");
    }
    if (typeof values === "function") [values, callback] = [undefined, values];
    callback ??= config?.callback;
    const text: string = typeof config === "string" ? config : config.text;
    const run = (done: (error: any, result?: any) => void) => {
      if (TAKES_NO_STEP.test(text)) {
        state.busy++;
        openings.set(this.processID, `${/^\s*set/i.test(text) ? openings.get(this.processID) : ""} ${text}`);
        query.call(this, config, values, (error: any, result: any) => {
          state.busy--;
          done(error, result);
        });
        return;
      }
      const statement: Statement = {
        key: `${call}:${state.count++}`, call, text, params: values ?? config.values ?? [], pid: this.processID, outcome: undefined,
        send: () => {
          state.held.splice(state.held.indexOf(statement), 1);
          state.sent.push(statement);
          query.call(this, config, values, (error: any, result: any) => {
            state.sent.splice(state.sent.indexOf(statement), 1);
            statement.outcome = error ? `fails: ${error.message}` : /^\s*(select|with)|\breturning\b/i.test(text) ? `${result.rows?.length} row(s)` : "";
            done(error, result);
          });
        },
      };
      state.held.push(statement);
    };
    if (callback) return run(AsyncResource.bind(callback));
    return new Promise((resolve, reject) => run((error, result) => (error ? reject(error) : resolve(result))));
  };
};
