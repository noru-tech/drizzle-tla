import { signUp, signUpOnce } from "../../examples/signup/src/signup";

export const setup = `create table users (id serial primary key, email text not null unique);`;
export const calls = {
  signUp: () => signUp("a@example.com"),
  signUpOnce: () => signUpOnce("a@example.com"),
};
