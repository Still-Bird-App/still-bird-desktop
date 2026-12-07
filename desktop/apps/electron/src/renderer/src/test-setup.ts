import "@testing-library/jest-dom/vitest";
import { cleanup } from "@testing-library/react";
import { afterEach, beforeEach } from "vitest";
import { setLanguage } from "./lib/i18n";
import { resetSettings, updateSettings } from "./lib/settings";

// Each test starts in English with defaults, past the first-launch quick start.
beforeEach(() => {
  resetSettings();
  updateSettings({ didOfferTour: true });
  setLanguage("en");
});

afterEach(() => {
  cleanup();
});

// Radix menus and selects call pointer-capture and scrolling APIs that jsdom lacks.
if (typeof Element !== "undefined" && !Element.prototype.hasPointerCapture) {
  Element.prototype.hasPointerCapture = () => false;
  Element.prototype.setPointerCapture = () => {};
  Element.prototype.releasePointerCapture = () => {};
}
if (typeof Element !== "undefined" && !Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = () => {};
// Radix tooltips size their arrow with ResizeObserver, which jsdom lacks. Without it, a tooltip that
// opens while a test hovers its button throws and unmounts the window. Tests that resize stub their own.
if (typeof window !== "undefined" && !("ResizeObserver" in globalThis)) {
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}
if (typeof window !== "undefined" && !window.matchMedia) {
  window.matchMedia = (query: string) =>
    ({
      matches: false,
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    }) as MediaQueryList;
}
