import { request } from "tla-ts:io";

/** Leaves a statement open. The command line tool can load labels-numbered.ts in this file's place. */
export const send = <Value>(text: string, effect: () => Value | Promise<Value>): Promise<Value> => request(text, effect);
