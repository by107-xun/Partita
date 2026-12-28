declare module "node-7z" {
  import type { EventEmitter } from "node:events";

  interface SevenZipOptions {
    $bin?: string;
    $progress?: boolean;
  }

  interface SevenZipStream extends EventEmitter {
    on(event: "progress", listener: (progress: { percent?: number }) => void): this;
    on(event: "end", listener: () => void): this;
    on(event: "error", listener: (error: unknown) => void): this;
  }

  const Seven: {
    extractFull(archive: string, destination: string, options?: SevenZipOptions): SevenZipStream;
  };

  export default Seven;
}
