import { signUp as signUpUser } from "../../src/signup";

export const signUp = async (email: "a@example.com") => signUpUser(email);
