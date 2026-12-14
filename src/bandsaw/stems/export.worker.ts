/** Web Worker: encodes PCM stems as FLAC and checksums files for the stem zip (see stem-export.ts). */
import { crc32 } from './crc32.ts';
import { encodeFlac } from './flac.ts';

export type ExportRequest =
  | { kind: 'flac'; pcm: ArrayBuffer; channels: 1 | 2; sampleRate: number }
  | { kind: 'crc'; file: Blob };

export type ExportResponse = { kind: 'flac'; flac: Uint8Array; crc: number } | { kind: 'crc'; crc: number } | { kind: 'error'; message: string };

const CHUNK = 8 << 20;

addEventListener('message', async (e: MessageEvent<ExportRequest>) => {
  const req = e.data;
  try {
    if (req.kind === 'flac') {
      const flac = encodeFlac(new Int16Array(req.pcm), req.channels, req.sampleRate);
      postMessage({ kind: 'flac', flac, crc: crc32(flac) } satisfies ExportResponse, { transfer: [flac.buffer] });
    } else {
      let crc = 0;
      for (let at = 0; at < req.file.size; at += CHUNK) {
        crc = crc32(new Uint8Array(await req.file.slice(at, at + CHUNK).arrayBuffer()), crc);
      }
      postMessage({ kind: 'crc', crc } satisfies ExportResponse);
    }
  } catch (error) {
    // e.g. an allocation failure: without a reply the caller would wait forever
    postMessage({ kind: 'error', message: error instanceof Error ? error.message : String(error) } satisfies ExportResponse);
  }
});
