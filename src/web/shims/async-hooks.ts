/**
 * `node:async_hooks` for the page bundle. The page imports modules that also
 * hold server code (Compare's comparison pulls in matching, which reads under
 * a read context); it never runs that code, but the bundle must resolve the
 * import. With no context, every read is the default one.
 */
export class AsyncLocalStorage<T> {
  getStore(): T | undefined {
    return undefined;
  }

  run<R>(_store: T, fn: () => R): R {
    return fn();
  }
}
