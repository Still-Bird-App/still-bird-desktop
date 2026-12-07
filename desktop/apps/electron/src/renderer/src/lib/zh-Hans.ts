import native from "./zh-Hans.native.json";
import { electronText } from "./zh-Hans.electron";

/**
 * Simplified Chinese interface text, keyed by the English text: the Mac app's
 * translations (scripts/import-native-strings.mjs), then the window's own.
 */
export const zhHans: Record<string, string> = { ...(native as Record<string, string>), ...electronText };
