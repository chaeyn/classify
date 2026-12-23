import type { DatabaseSync } from "node:sqlite";
import { MEDIA_URL_TTL_SECONDS } from "@chaeyn/classify-protocol";
import {
  discardMediaTemp,
  finishMediaTemp,
  openMediaTemp,
  writeMediaTemp,
  type MediaTemp,
  type StoredMedia,
} from "./store.js";

const SWEEP_MS = 60_000;

export interface MediaUpload {
  readonly id: string;
  readonly device: string;
  readonly temp: MediaTemp;
  readonly total: number;
  readonly name: string;
  readonly type: string;
  nextPart: number;
  touched: number;
  stopPart: (() => void) | null;
}

export type PartResult =
  | { readonly kind: "received"; readonly received: number }
  | { readonly kind: "stored"; readonly media: StoredMedia }
  | { readonly kind: "out-of-order" }
  | { readonly kind: "cancelled" };

export interface MediaUploads {
  begin(input: {
    readonly id: string;
    readonly device: string;
    readonly total: number;
    readonly name: string;
    readonly type: string;
  }): Promise<MediaUpload | null>;
  find(id: string, device: string): MediaUpload | null;
  receive(input: {
    readonly upload: MediaUpload;
    readonly part: number;
    readonly body: AsyncIterable<Uint8Array | string>;
    readonly stop: () => void;
  }): Promise<PartResult>;
  drop(upload: MediaUpload): Promise<void>;
  sweep(): Promise<void>;
  close(): void;
}

export function createMediaUploads(input: {
  readonly db: DatabaseSync;
  readonly dataDir: string;
  readonly now: () => Date;
}): MediaUploads {
  const live = new Map<string, MediaUpload>();
  const drop = async (upload: MediaUpload): Promise<void> => {
    if (live.get(upload.id) === upload) live.delete(upload.id);
    upload.stopPart?.();
    await discardMediaTemp(upload.temp);
  };
  const sweep = async (): Promise<void> => {
    const oldest = input.now().getTime() - MEDIA_URL_TTL_SECONDS * 1000;
    for (const upload of [...live.values()]) {
      if (upload.stopPart === null && upload.touched < oldest) await drop(upload);
    }
  };
  const timer = setInterval(() => {
    void sweep().catch(() => undefined);
  }, SWEEP_MS);
  timer.unref();
  return {
    async begin(start) {
      await sweep();
      const temp = await openMediaTemp(input.dataDir);
      const existing = live.get(start.id);
      if (existing !== undefined) {
        await discardMediaTemp(temp);
        if (existing.device === start.device) await drop(existing);
        return null;
      }
      const upload: MediaUpload = {
        ...start,
        temp,
        nextPart: 0,
        touched: input.now().getTime(),
        stopPart: null,
      };
      live.set(upload.id, upload);
      return upload;
    },
    find(id, device) {
      const upload = live.get(id);
      return upload !== undefined && upload.device === device ? upload : null;
    },
    async receive({ upload, part, body, stop }) {
      if (live.get(upload.id) !== upload) return { kind: "cancelled" };
      if (upload.stopPart !== null || part !== upload.nextPart) {
        await drop(upload);
        return { kind: "out-of-order" };
      }
      upload.stopPart = stop;
      try {
        await writeMediaTemp(upload.temp, body, upload.total);
      } catch (error) {
        upload.stopPart = null;
        await drop(upload);
        throw error;
      }
      upload.stopPart = null;
      if (live.get(upload.id) !== upload) return { kind: "cancelled" };
      upload.nextPart += 1;
      upload.touched = input.now().getTime();
      if (upload.temp.size < upload.total) return { kind: "received", received: upload.temp.size };
      live.delete(upload.id);
      try {
        const media = await finishMediaTemp({
          db: input.db,
          dataDir: input.dataDir,
          temp: upload.temp,
          name: upload.name,
          type: upload.type,
          now: input.now().toISOString(),
        });
        return { kind: "stored", media };
      } catch (error) {
        await discardMediaTemp(upload.temp);
        throw error;
      }
    },
    drop,
    sweep,
    close() {
      clearInterval(timer);
      for (const upload of [...live.values()]) void drop(upload).catch(() => undefined);
    },
  };
}
