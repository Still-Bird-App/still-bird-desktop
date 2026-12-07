import { useSyncExternalStore } from "react";
import { zhHans } from "./zh-Hans";

/**
 * English and Simplified Chinese, like the Mac app. Strings are written in
 * English and looked up in the Chinese table; anything missing stays English.
 * `{name}` placeholders are filled from `values`.
 */

export type Language = "en" | "zh-Hans";

const STORAGE_KEY = "still.language";
const listeners = new Set<() => void>();

function readStored(): Language | null {
  try {
    const value = globalThis.localStorage?.getItem(STORAGE_KEY);
    return value === "en" || value === "zh-Hans" ? value : null;
  } catch {
    return null;
  }
}

/** The system language when nothing is chosen: Chinese for any zh locale. */
export function systemLanguage(): Language {
  const locales = typeof navigator === "undefined" ? [] : (navigator.languages ?? [navigator.language]);
  return locales.some((locale) => /^zh\b/i.test(locale ?? "")) ? "zh-Hans" : "en";
}

let current: Language = readStored() ?? systemLanguage();

export function language(): Language {
  return current;
}

/** BCP 47 locale for dates and numbers. */
export function locale(): string {
  return current === "zh-Hans" ? "zh-CN" : "en-US";
}

/** `null` follows the system language. */
export function setLanguage(next: Language | null) {
  try {
    if (next) globalThis.localStorage?.setItem(STORAGE_KEY, next);
    else globalThis.localStorage?.removeItem(STORAGE_KEY);
  } catch {
    // Private windows keep the choice for this session only.
  }
  const resolved = next ?? systemLanguage();
  if (resolved === current) return;
  current = resolved;
  if (typeof window !== "undefined") window.still?.setLanguage(resolved);
  if (typeof document !== "undefined") document.documentElement.lang = resolved === "zh-Hans" ? "zh-Hans" : "en";
  for (const listener of listeners) listener();
}

export function chosenLanguage(): Language | null {
  return readStored();
}

/** Re-render when the language changes. */
export function useLanguage(): Language {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => current,
    () => current,
  );
}

export function t(text: string, values?: Record<string, string | number>): string {
  const template = current === "zh-Hans" ? (zhHans[text] ?? text) : text;
  if (!values) return template;
  return template.replace(/\{(\w+)\}/g, (match, key: string) => {
    const value = values[key];
    if (value === undefined) return match;
    return typeof value === "number" ? value.toLocaleString(locale()) : value;
  });
}

/** "1 photo" / "3 photos". Chinese has one form, so both keys map to the same text. */
export function plural(count: number, one: string, other: string, values?: Record<string, string | number>): string {
  return t(count === 1 ? one : other, { count, ...values });
}
