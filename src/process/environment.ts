let ready: Promise<void> = Promise.resolve();

/**
 * Holds every CLI and agent start until `loading` settles. The desktop app opens its window while
 * the user's login shell is still telling it the PATH and the API key variables.
 */
export function holdUntilLoaded(loading: Promise<unknown>): void {
  ready = loading.then(
    () => {},
    () => {},
  );
}

/** Wait for this before reading process.env for a child process, not only before spawning it. */
export const environmentReady = (): Promise<void> => ready;
