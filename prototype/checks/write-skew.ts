import { goOffCall, goOffCallLocked } from "../../examples/write-skew/src/on-call";

export const setup = `
  create table doctors (id int primary key, is_on_call boolean not null);
  insert into doctors values (1, true), (2, true);
`;
export const calls = {
  "goOffCall(1)": () => goOffCall(1),
  "goOffCall(2)": () => goOffCall(2),
  "goOffCallLocked(1)": () => goOffCallLocked(1),
  "goOffCallLocked(2)": () => goOffCallLocked(2),
};
