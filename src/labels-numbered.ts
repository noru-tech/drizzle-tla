import { request } from "tla-ts:io";

const open: string[] = [];

/**
 * Gives a statement a number while an equal one is open, so a trace shows which of them ran. The labels are part of the
 * states that tla-ts searches and this makes more of them, so it only serves to explain a violation already found.
 */
export const send = <Value>(text: string, effect: () => Value | Promise<Value>): Promise<Value> => {
  let label = text;
  for (let copy = 2; open.includes(label); copy++) label = `${text} [#${copy}]`;
  open.push(label);
  return request(label, () => {
    open.splice(open.indexOf(label), 1);
    return effect();
  });
};
