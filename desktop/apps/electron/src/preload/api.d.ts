import type { StillBridge } from "../shared/ipc";

declare global {
  interface Window {
    /** Present inside the Electron window; absent in tests and plain browsers. */
    still?: StillBridge;
  }
}

export {};
