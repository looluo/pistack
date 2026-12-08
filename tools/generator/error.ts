/** A build failure with the fix in the message; `cli.ts` prints it and exits 1. */
export class BuildError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "BuildError";
  }
}
