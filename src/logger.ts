/** Minimal logging surface, so the deploy logic never depends on the Actions runtime. */
export interface Logger {
  info(message: string): void;
  warning(message: string): void;
  debug(message: string): void;
}

export const silentLogger: Logger = {
  info() {},
  warning() {},
  debug() {},
};
