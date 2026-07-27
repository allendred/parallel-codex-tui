import type { ParallelCodexDesktopApi } from "../../preload/index.js";

declare global {
  interface Window {
    parallelCodex: ParallelCodexDesktopApi;
  }
}

export {};
