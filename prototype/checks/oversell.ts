import { bookSeat, bookSeatLocked } from "../../examples/oversell/src/booking";

export const setup = `
  create table events (id int primary key, seats_left int not null);
  insert into events values (1, 1);
`;
export const calls = {
  "bookSeat(1)": () => bookSeat(1),
  "bookSeatLocked(1)": () => bookSeatLocked(1),
};
