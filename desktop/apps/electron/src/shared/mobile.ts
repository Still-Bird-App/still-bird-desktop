export const PHONE_SHARING_AVAILABLE = false;

export type MobileMode = "lan";
export type MobileStart = { mode: MobileMode; recentFolders?: string[]; port?: number;
  /** How long a paired phone keeps access, in milliseconds. Between one hour and 30 days. */
  sessionMs?: number };
/** The one phone holding access. Name and platform are what the phone reported when it paired. */
export type MobileDevice = {
  name: string | null;
  platform: string | null;
  /** The phone's address on the local network. */
  address: string | null;
  connectedAt: number;
  lastSeenAt: number;
  expiresAt: number;
};
export type MobileState = {
  running: boolean;
  mode: MobileMode;
  status: string;
  addresses: string[];
  code: string;
  expiresAt: number;
  paired: boolean;
  photoCount: number;
  scanning?: boolean;
  /** Access length a phone receives when it pairs. */
  sessionMs: number;
  device: MobileDevice | null;
};

export const HOUR_MS = 3600_000;
export const DAY_MS = 24 * HOUR_MS;
export const MIN_SESSION_MS = HOUR_MS;
export const MAX_SESSION_MS = 30 * DAY_MS;
export const DEFAULT_SESSION_MS = 8 * HOUR_MS;

export type SessionUnit = "hours" | "days";
export type SessionLength = { amount: number; unit: SessionUnit };
export const DEFAULT_SESSION_LENGTH: SessionLength = { amount: 8, unit: "hours" };

/** A whole number of hours or days, from one hour to 30 days; null otherwise. */
export function sessionMs(length: SessionLength): number | null {
  if (!Number.isInteger(length.amount) || length.amount < 1 || (length.unit !== "hours" && length.unit !== "days")) return null;
  const ms = length.amount * (length.unit === "days" ? DAY_MS : HOUR_MS);
  return ms >= MIN_SESSION_MS && ms <= MAX_SESSION_MS ? ms : null;
}

export function validSessionMs(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value % HOUR_MS === 0 && value >= MIN_SESSION_MS && value <= MAX_SESSION_MS;
}

/** Compatible with the original Swift invitation format. LAN endpoints are also supported. */
export function mobileInvitation(endpoint: string, state: MobileState): string | null {
  if (!state.running || !state.code || !state.addresses.includes(endpoint)) return null;
  const query = new URLSearchParams({ v: "1", endpoint, code: state.code, expires: String(Math.floor(state.expiresAt / 1000)) });
  return `still://pair?${query}`;
}
