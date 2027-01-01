const PREFIX = '[gpusophila]';

/**
 * Stops at the line of a coding mistake, with how to fix it. \
 * The explicit type lets TypeScript know that the code after a call is not reached.
 */
const fail: (message: string) => never = (message) => {
  throw new Error(`${PREFIX} ${message}`);
};

/** Reports a failure that the caller's code could not have prevented */
const warn = (message: string): void => {
  console.warn(`${PREFIX} ${message}`);
};

export {fail, warn};
