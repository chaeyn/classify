import { t } from '../i18n';
import {
  PROTOCOL_VERSION,
  helloSignedText,
  parseJson,
  parseServerFrame,
  type EventFrame,
  type MethodName,
  type MovedTo,
  type Params,
  type ProtocolError,
  type Result,
} from '../protocol';
import type { Identity, Pairing } from './identity';

export type ConnectionState =
  | { kind: 'connecting' }
  | { kind: 'connected' }
  | { kind: 'offline'; reason: string; retryInMs: number }
  | { kind: 'refused'; code: string; message: string; moved: MovedTo | null };

export class RequestError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
  }
}

type Pending = {
  method: MethodName;
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
};

const PASSING = new Set(['challenge', 'message.delta', 'account.signIn', 'import', 'usage']);
const REFUSING = new Set(['version_mismatch', 'unauthorized', 'revoked', 'moved']);

export type ClientHandlers = {
  onState: (state: ConnectionState) => void;

  onConnected: (info: { eventSeq: number; resumed: boolean; dataId?: string }) => void;
  onEvent: (frame: EventFrame) => void;

  onReset: () => void;
};

export class ClassifyClient {
  private socket: WebSocket | null = null;
  private nextId = 1;
  private pending = new Map<number, Pending>();
  private helloId: number | null = null;
  private ready = false;
  private stopped = true;
  private attempt = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private probing = false;
  lastSeq: number | null = null;

  constructor(
    private readonly pairing: Pairing,
    private readonly identity: Identity,
    private readonly handlers: ClientHandlers,
  ) {}

  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    this.open();
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.socket?.close(1000);
    this.socket = null;
    this.failPending('offline', t('client.disconnected'));
  }

  // A socket that iOS or Android suspended in the background can look open
  // after the server already dropped it. Probe it once on foreground and
  // reconnect when nothing answers.
  kick(): void {
    if (this.stopped) return;
    if (this.ready) {
      this.probe();
      return;
    }
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.attempt = 0;
    this.socket?.close();
    this.socket = null;
    this.open();
  }

  private probe(): void {
    const socket = this.socket;
    if (!socket || this.probing) return;
    this.probing = true;
    let settled = false;
    const done = (alive: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      this.probing = false;
      if (alive || this.socket !== socket) return;
      this.socket = null;
      this.ready = false;
      socket.close();
      this.failPending('offline', t('client.disconnected'));
      this.attempt = 0;
      this.open();
    };
    const timer = setTimeout(() => done(false), PROBE_MS);
    this.send('prefs.get', {}).then(
      () => done(true),
      (error: unknown) => done(error instanceof RequestError && error.code !== 'offline'),
    );
  }

  get connected(): boolean {
    return this.ready;
  }

  request<M extends MethodName>(method: M, params: Params<M>): Promise<Result<M>> {
    if (!this.ready || !this.socket) {
      return Promise.reject(new RequestError('offline', t('client.notConnected')));
    }
    return this.send(method, params) as Promise<Result<M>>;
  }

  private send(method: MethodName, params: object): Promise<unknown> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { method, resolve, reject });
      this.socket?.send(JSON.stringify({ id, method, params }));
    });
  }

  private open(): void {
    this.handlers.onState({ kind: 'connecting' });
    this.ready = false;

    const Socket = WebSocket as unknown as new (
      url: string,
      protocols?: string | string[],
      options?: { headers?: Record<string, string> },
    ) => WebSocket;
    const socket = new Socket(this.pairing.url, undefined, { headers: this.pairing.headers });
    this.socket = socket;
    socket.onmessage = (message) => {
      if (this.socket !== socket) return;
      if (typeof message.data === 'string') this.onFrame(message.data);
    };
    socket.onclose = (event) => {
      if (this.socket !== socket) return;
      this.socket = null;
      this.ready = false;
      this.failPending('offline', t('client.disconnected'));
      if (event.code === 4401 || event.code === 4403) {

        this.stopped = true;
        return;
      }
      this.scheduleReconnect(event.reason || t('client.closed', { code: event.code }));
    };
    socket.onerror = () => {};
  }

  private scheduleReconnect(reason: string): void {
    if (this.stopped) return;
    const delay = Math.min(30_000, 1000 * 2 ** this.attempt) + Math.floor(Math.random() * 500);
    this.attempt += 1;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.open();
    }, delay);
    this.handlers.onState({ kind: 'offline', reason, retryInMs: delay });
  }

  private refuse(error: ProtocolError): void {
    this.stopped = true;
    this.handlers.onState({ kind: 'refused', code: error.code, message: error.message, moved: error.moved ?? null });
    this.socket?.close(1000);
    this.socket = null;
  }

  private onFrame(text: string): void {
    const json = parseJson(text);
    if (!json.ok) return;
    const parsed = parseServerFrame(json.value, (id) => this.pending.get(id)?.method, 'open');
    if (!parsed.ok) {

      const id = (json.value as { id?: unknown })?.id;
      if (typeof id === 'number') this.settle(id, new RequestError('bad_frame', t('client.badFrame')));
      if (__DEV__) console.warn('classify: unreadable frame', parsed.issues.slice(0, 3));
      return;
    }
    const frame = parsed.value;
    if (frame.kind === 'unknown event') return;

    if (frame.kind === 'response') {
      const { id } = frame.frame;
      if (id === this.helloId) {
        this.helloId = null;
        this.pending.delete(id);
        if (!frame.frame.ok) {
          if (REFUSING.has(frame.frame.error.code)) this.refuse(frame.frame.error);
          else this.socket?.close();
          return;
        }
        const result = frame.frame.result as Result<'hello'>;
        const resumed = this.lastSeq !== null;
        if (this.lastSeq === null) this.lastSeq = result.eventSeq;
        this.ready = true;
        this.attempt = 0;
        this.handlers.onState({ kind: 'connected' });
        this.handlers.onConnected({
          eventSeq: result.eventSeq,
          resumed,
          ...(typeof result.dataId === 'string' ? { dataId: result.dataId } : {}),
        });
        return;
      }
      this.settle(id, frame.frame.ok ? undefined : new RequestError(frame.frame.error.code, frame.frame.error.message), frame.frame.ok ? frame.frame.result : undefined);
      return;
    }

    const event = frame.frame;
    if (event.event === 'challenge') {
      const id = this.nextId++;
      this.helloId = id;
      this.pending.set(id, { method: 'hello', resolve: () => {}, reject: () => {} });
      this.socket?.send(
        JSON.stringify({
          id,
          method: 'hello',
          params: {
            protocol: PROTOCOL_VERSION,
            device: this.pairing.device,
            signature: this.identity.sign(helloSignedText(event.data.nonce)),
            lastSeq: this.lastSeq,
          },
        }),
      );
      return;
    }
    if (event.event === 'reset') {
      this.lastSeq = event.seq;
      this.handlers.onReset();
      return;
    }
    if (!PASSING.has(event.event) && (this.lastSeq === null || event.seq > this.lastSeq)) {
      this.lastSeq = event.seq;
    }
    this.handlers.onEvent(event);
  }

  private settle(id: number, error: Error | undefined, result?: unknown): void {
    const entry = this.pending.get(id);
    if (!entry) return;
    this.pending.delete(id);
    if (error) entry.reject(error);
    else entry.resolve(result);
  }

  private failPending(code: string, message: string): void {
    this.helloId = null;
    const entries = [...this.pending.values()];
    this.pending.clear();
    for (const entry of entries) entry.reject(new RequestError(code, message));
  }
}

const CHECK_MS = 15_000;
const PROBE_MS = 4_000;

export function checkAddress(pairing: Pairing, identity: Identity): Promise<string | null> {
  return new Promise((resolve) => {
    const finish = (failure: string | null) => {
      clearTimeout(timer);
      probe.stop();
      resolve(failure);
    };
    const probe = new ClassifyClient(pairing, identity, {
      onState: (state) => {
        if (state.kind === 'connected') finish(null);
        else if (state.kind === 'refused') finish(state.message);
        else if (state.kind === 'offline') finish(state.reason);
      },
      onConnected: () => {},
      onEvent: () => {},
      onReset: () => {},
    });
    const timer = setTimeout(() => finish(t('client.disconnected')), CHECK_MS);
    probe.start();
  });
}
