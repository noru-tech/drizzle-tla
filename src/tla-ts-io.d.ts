declare module "tla-ts:io" {
  /** Leaves a request open. tla-ts runs its effect in every order it can with the other open requests. */
  export const request: <Result>(label: string, effect: () => Result | Promise<Result>) => Promise<Result>;
}
