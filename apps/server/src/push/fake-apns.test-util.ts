import { verify, type KeyObject } from "node:crypto";
import { createServer, type IncomingHttpHeaders, type ServerHttp2Stream } from "node:http2";
import type { AddressInfo } from "node:net";

export interface RecordedPush {
  readonly path: string;
  readonly token: string;
  readonly headers: IncomingHttpHeaders;
  readonly body: unknown;
  readonly jwt: { readonly header: unknown; readonly claims: unknown; readonly verified: boolean };
}

export interface ApnsAnswer {
  readonly status: number;
  readonly reason?: string;
}

export interface FakeApns {
  origin: string;
  readonly requests: RecordedPush[];
  respond: (push: RecordedPush) => ApnsAnswer;
  close(): Promise<void>;
}

export const ZERO_TOKEN = "0".repeat(64);

function defaultAnswer(push: RecordedPush): ApnsAnswer {
  return push.token === ZERO_TOKEN ? { status: 400, reason: "BadDeviceToken" } : { status: 200 };
}

export async function startFakeApns(publicKey: () => KeyObject): Promise<FakeApns> {
  const sessions = new Set<{ destroy(): void }>();
  const server = createServer();
  const fake: FakeApns = {
    origin: "",
    requests: [],
    respond: defaultAnswer,
    close: () =>
      new Promise<void>((resolve) => {
        for (const session of sessions) session.destroy();
        server.close(() => {
          resolve();
        });
      }),
  };
  server.on("session", (session) => {
    sessions.add(session);
    session.on("close", () => sessions.delete(session));
  });
  server.on("stream", (stream: ServerHttp2Stream, headers: IncomingHttpHeaders) => {
    const chunks: Buffer[] = [];
    stream.on("data", (chunk: Buffer) => chunks.push(chunk));
    stream.on("end", () => {
      const path = headers[":path"] ?? "";
      const push: RecordedPush = {
        path,
        token: path.replace(/^\/3\/device\//, ""),
        headers,
        body: JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown,
        jwt: readJwt(headers["authorization"] ?? "", publicKey()),
      };
      fake.requests.push(push);
      const answer = fake.respond(push);
      stream.respond({ ":status": answer.status, "content-type": "application/json" });
      stream.end(answer.reason === undefined ? "" : JSON.stringify({ reason: answer.reason }));
    });
  });
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  const { port } = server.address() as AddressInfo;
  fake.origin = `http://127.0.0.1:${String(port)}`;
  return fake;
}

function readJwt(authorization: string, publicKey: KeyObject): RecordedPush["jwt"] {
  const jwt = authorization.replace(/^bearer /, "");
  const [header = "", claims = "", signature = ""] = jwt.split(".");
  const decode = (part: string): unknown => {
    try {
      return JSON.parse(Buffer.from(part, "base64url").toString("utf8")) as unknown;
    } catch {
      return null;
    }
  };
  const verified = verify(
    "sha256",
    Buffer.from(`${header}.${claims}`),
    { key: publicKey, dsaEncoding: "ieee-p1363" },
    Buffer.from(signature, "base64url"),
  );
  return { header: decode(header), claims: decode(claims), verified };
}
