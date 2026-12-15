import { array, boolean, integer, object, oneOf, string } from "./schema.js";
import { id } from "./model.js";

export const DEVICE_TEXT_MAX = 60_000;
export const DEVICE_READ_MAX_BYTES = 262_144;
export const DEVICE_FIND_MAX = 500;
export const DEVICE_WAIT_MAX_SECONDS = 600;
export const DEVICE_CHUNK_BYTES = 524_288;
export const DEVICE_COPY_MAX_BYTES = 1_073_741_824;
export const DEVICE_PUSH_ENDS = ["more", "last", "abort"] as const;
export const DEVICE_FILES_FEATURE = "device.files.binary";

const path = string({ min: 1, max: 4096 });
const chunk = string({ max: 699_052, pattern: /^[A-Za-z0-9+/]*={0,2}$/, message: "must be base64" });
const offset = integer({ min: 0, max: DEVICE_COPY_MAX_BYTES });

const findFields = { glob: string({ min: 1, max: 1024 }) };
const findOptions = { limit: integer({ min: 1, max: DEVICE_FIND_MAX }) };
const readFields = { path };
const readOptions = { maxBytes: integer({ min: 1, max: DEVICE_READ_MAX_BYTES }) };
const pullFields = { path, offset };
const pushFields = { transfer: id, path, offset, data: chunk, end: oneOf(DEVICE_PUSH_ENDS) };
const waitOptions = { waitSeconds: integer({ min: 1, max: DEVICE_WAIT_MAX_SECONDS }) };

export const deviceFindResult = object({ paths: array(path, { max: DEVICE_FIND_MAX }), truncated: boolean });
export const deviceReadResult = object({ text: string({ max: DEVICE_TEXT_MAX }), bytes: integer({ min: 0 }), truncated: boolean });
export const devicePullResult = object({ data: chunk, size: integer({ min: 0, max: DEVICE_COPY_MAX_BYTES }) });
export const devicePushResult = object({ bytes: integer({ min: 0, max: DEVICE_COPY_MAX_BYTES }) });

export const DEVICE_WORK_REQUESTS = {
  "device.find": { params: object(findFields, findOptions), part: object({}), result: deviceFindResult },
  "device.read": { params: object(readFields, readOptions), part: object({}), result: deviceReadResult },
  "device.pull": { params: object(pullFields, { binary: boolean }), part: object({}), result: devicePullResult },
  "device.push": { params: object(pushFields, { binary: boolean }), part: object({}), result: devicePushResult },
} as const;

export const DEVICE_WORK_METHODS = {
  "device.find": { params: object({ device: id, ...findFields }, { ...findOptions, ...waitOptions }), result: deviceFindResult },
  "device.read": { params: object({ device: id, ...readFields }, { ...readOptions, ...waitOptions }), result: deviceReadResult },
  "device.pull": { params: object({ device: id, ...pullFields }, waitOptions), result: devicePullResult },
  "device.push": { params: object({ device: id, ...pushFields }, waitOptions), result: devicePushResult },
} as const;
