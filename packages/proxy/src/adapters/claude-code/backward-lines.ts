import { open } from "node:fs/promises";

const CHUNK_BYTES = 1024 * 1024;
const LINE_FEED = 0x0a;

/**
 * Yields the lines of a file from the last one to the first, a batch at a
 * time. Transcripts can have hundreds of megabytes, and what Porta looks for
 * is nearly always at the end.
 */
export async function* linesBackwards(path: string): AsyncGenerator<Buffer[]> {
  const file = await open(path);
  try {
    let position = (await file.stat()).size;
    /** The line whose beginning was not read yet, in parts. */
    let rest: Buffer[] = [];
    while (position > 0) {
      const length = Math.min(CHUNK_BYTES, position);
      position -= length;
      const { bytesRead, buffer } = await file.read(
        Buffer.allocUnsafe(length),
        0,
        length,
        position,
      );
      const chunk = buffer.subarray(0, bytesRead);

      const lines: Buffer[] = [];
      let end = chunk.length;
      while (end > 0) {
        const lineFeed = chunk.lastIndexOf(LINE_FEED, end - 1);
        if (lineFeed < 0) break;
        lines.push(join([chunk.subarray(lineFeed + 1, end), ...rest]));
        rest = [];
        end = lineFeed;
      }
      rest.unshift(chunk.subarray(0, end));
      yield lines;
    }
    yield [join(rest)];
  } finally {
    await file.close();
  }
}

const join = (parts: Buffer[]): Buffer =>
  parts.length === 1 ? parts[0] : Buffer.concat(parts);
