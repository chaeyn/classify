import { randomBytes, verify } from "node:crypto";
import type { Server as HttpServer } from "node:http";
import {
  helloSignedText,
  parseJson,
  parseRequestFrame,
  PROTOCOL_VERSION,
  type MovedTo,
} from "@chaeyn/classify-protocol";
import { WebSocketServer } from "ws";
import { parsePublicKey } from "../devices/devices.js";
import type { MoveRecord } from "../primary/record.js";

const CLOSE_NORMAL = 1000;
const CLOSE_REFUSED = 4401;
const ANSWER_MS = 10_000;

export function movedTo(record: MoveRecord): MovedTo | null {
  if (record.phase !== "handed-over" || record.handedOverAt === null)
    return null;
  return {
    name: record.target.name,
    address:
      record.reach.kind === "address" ? record.reach.url : (record.apps ?? null),
    at: record.handedOverAt,
  };
}

export function answerMoved(
  server: HttpServer,
  record: MoveRecord,
  moved: MovedTo,
): void {
  const keys = new Map(
    record.devices.map((device) => [device.id, device.publicKey]),
  );
  const sockets = new WebSocketServer({
    noServer: true,
    maxPayload: 64_000,
    perMessageDeflate: false,
  });
  server.on("upgrade", (request, socket, head) => {
    sockets.handleUpgrade(request, socket, head, (upgraded) => {
      const nonce = randomBytes(32).toString("base64url");
      const timer = setTimeout(() => {
        upgraded.terminate();
      }, ANSWER_MS);
      upgraded.on("close", () => {
        clearTimeout(timer);
      });
      upgraded.on("error", () => undefined);
      upgraded.send(
        JSON.stringify({
          event: "challenge",
          seq: 0,
          data: { nonce, protocol: PROTOCOL_VERSION },
        }),
      );
      let answered = false;
      upgraded.on("message", (data) => {
        if (answered) return;
        answered = true;
        const json = parseJson(
          Buffer.isBuffer(data) ? data.toString("utf8") : "",
        );
        const frame = json.ok ? parseRequestFrame(json.value) : null;
        const hello =
          frame?.ok === true && frame.value.method === "hello"
            ? frame.value
            : null;
        const id = hello?.id ?? 0;
        if (hello === null || !signedByPaired(keys, hello.params, nonce)) {
          upgraded.send(
            JSON.stringify({
              id,
              ok: false,
              error: {
                code: "unauthorized",
                message: "unknown device or bad signature",
              },
            }),
          );
          upgraded.close(CLOSE_REFUSED, "unauthorized");
          return;
        }
        upgraded.send(
          JSON.stringify({
            id,
            ok: false,
            error: {
              code: "moved",
              message: `Classify moved to ${moved.name}.`,
              moved,
            },
          }),
        );
        upgraded.close(CLOSE_NORMAL, "moved");
      });
    });
  });
}

function signedByPaired(
  keys: ReadonlyMap<string, string>,
  params: { readonly device: string; readonly signature: string },
  nonce: string,
): boolean {
  const publicKey = keys.get(params.device);
  if (publicKey === undefined) return false;
  try {
    return verify(
      null,
      Buffer.from(helloSignedText(nonce), "utf8"),
      parsePublicKey(publicKey),
      Buffer.from(params.signature, "base64url"),
    );
  } catch {
    return false;
  }
}
