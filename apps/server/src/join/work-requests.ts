import { findOnDevice, readOnDevice, type WorkWorld } from "../devices/work.js";
import { writeSecretFile } from "../devices/secret-file.js";
import { pullChunk, pullFileChunk, pushBytes, pushChunk } from "../devices/transfer.js";
import { FILES_PIECE_BYTES } from "@chaeyn/classify-protocol/connect";
import { MethodError } from "../protocol/errors.js";
import type { DeviceRequestHandlers } from "./requests.js";

export function deviceWorkHandlers(world: WorkWorld): DeviceRequestHandlers {
  return {
    "device.find": (params) => findOnDevice(params, world),
    "device.read": (params) => readOnDevice(params, world),
    "device.pull": async (params, context) => {
      if (params.binary !== true) return pullChunk(params, world);
      if (context.binary === undefined) throw new MethodError("unavailable", "this link cannot carry file pieces");
      const chunk = await pullFileChunk(params, world);
      for (let start = 0; start < chunk.bytes.length; start += FILES_PIECE_BYTES) {
        context.binary.send(chunk.bytes.subarray(start, start + FILES_PIECE_BYTES));
      }
      return { data: "", size: chunk.size };
    },
    "device.push": async (params, context) => {
      if (params.binary !== true) return pushChunk(params, world);
      if (params.end === "abort") return pushBytes(params, Buffer.alloc(0), world);
      if (context.binary === undefined) throw new MethodError("unavailable", "this link cannot carry file pieces");
      const data = await context.binary.read();
      return pushBytes(params, Buffer.from(data), world);
    },
    "device.secret": (params) => writeSecretFile(params, world),
  };
}
