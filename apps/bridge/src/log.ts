/** Terminal output. Commands are described without values; see `describeCommand`. */
export type Logger = {
  info(message: string): void;
  warn(message: string): void;
  error(message: string): void;
};

const time = () => new Date().toLocaleTimeString();

export const consoleLogger: Logger = {
  info: (m) => console.log(`${time()}  ${m}`),
  warn: (m) => console.warn(`${time()}  ! ${m}`),
  error: (m) => console.error(`${time()}  ✗ ${m}`),
};

export const silentLogger: Logger = { info() {}, warn() {}, error() {} };
