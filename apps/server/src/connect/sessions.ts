import {
  acceptSessionPath,
  type ConnectPathOptions,
  type ConnectSession,
  type ConnectStream,
} from "@chaeyn/classify-protocol/connect";

export class ConnectSessionRegistry {
  readonly #sessions = new Map<string, ConnectSession>();

  add(session: ConnectSession): void {
    const id = session.id;
    if (id === null) return;
    this.#sessions.set(id, session);
    session.addCloseListener(() => {
      if (this.#sessions.get(id) === session) this.#sessions.delete(id);
    });
  }

  get(id: string): ConnectSession | undefined {
    return this.#sessions.get(id);
  }

  get size(): number {
    return this.#sessions.size;
  }

  accept(
    stream: ConnectStream,
    options: ConnectPathOptions = {},
  ): Promise<ConnectSession | null> {
    return acceptSessionPath(stream, this.#sessions, options);
  }
}