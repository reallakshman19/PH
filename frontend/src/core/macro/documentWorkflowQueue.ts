/** A workflow queue belongs to one open document session, not to the whole
 * application. Independent sessions can compute concurrently; the shared
 * worker scheduler regulates their expensive engine calls. */
export class DocumentWorkflowQueue {
  private readonly tails = new Map<string, Promise<unknown>>();

  run<T>(sessionKey: string, operation: () => Promise<T>): Promise<T> {
    const previous = this.tails.get(sessionKey) ?? Promise.resolve();
    const result = previous.then(operation);
    const tail = result.catch(() => undefined);
    this.tails.set(sessionKey, tail);
    void tail.then(() => {
      if (this.tails.get(sessionKey) === tail) this.tails.delete(sessionKey);
    });
    return result;
  }
}
