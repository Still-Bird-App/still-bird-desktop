import { execFile } from "node:child_process";
import { existsSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

/** A parsed `smb://` address: server, share, and an optional folder inside the share. */
export type SmbAddress = {
  host: string;
  port: number | null;
  share: string;
  folder: string[];
  /** The address as typed, normalized to `smb://host/share/folder`. */
  url: string;
};

/**
 * Accepts `smb://server/share[/folder…]`, a bare `server/share`, or a Windows
 * `\\server\share` path. Credentials in the address are refused: the system asks for them.
 */
export function parseSmbAddress(input: string): SmbAddress | null {
  let text = input.trim();
  if (!text) return null;
  if (text.startsWith("\\\\")) text = `smb://${text.slice(2).replace(/\\/g, "/")}`;
  if (!/^[a-z][a-z0-9+.-]*:/i.test(text)) text = `smb://${text}`;
  // URL parsing would quietly resolve these; refuse them instead.
  if (text.split(/[/\\]/).some((part) => part === "." || part === ".." || /^%2e%2e?$/i.test(part) || /^\.%2e$|^%2e\.$/i.test(part))) return null;
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return null;
  }
  if (url.protocol !== "smb:" || url.username || url.password || url.search || url.hash) return null;
  const host = url.hostname;
  if (!host || /[\s/\\]/.test(host)) return null;
  let parts: string[];
  try {
    parts = url.pathname.split("/").filter(Boolean).map((part) => decodeURIComponent(part));
  } catch {
    return null;
  }
  if (parts.length === 0 || parts.some((part) => part === "." || part === ".." || /[\\\0]/.test(part))) return null;
  const [share, ...folder] = parts;
  const port = url.port ? Number(url.port) : null;
  const encoded = parts.map((part) => encodeURIComponent(part)).join("/");
  return { host, port, share, folder, url: `smb://${host}${port ? `:${port}` : ""}/${encoded}` };
}

/** The UNC path Windows opens for an address. */
export function uncPath(address: SmbAddress): string {
  const host = address.port ? `${address.host}@${address.port}` : address.host;
  return `\\\\${[host, address.share, ...address.folder].join("\\")}`;
}

function run(file: string, args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    execFile(file, args, (error) => (error ? reject(error) : resolve()));
  });
}

/** The mounted share in /Volumes, which macOS names after the share (or "share-1" when taken). */
function macMount(address: SmbAddress): string | null {
  let names: string[] = [];
  try {
    names = readdirSync("/Volumes");
  } catch {
    return null;
  }
  const share = address.share.toLowerCase();
  const matches = names.filter((name) => name.toLowerCase() === share || new RegExp(`^${escape(share)}-\\d+$`).test(name.toLowerCase()));
  for (const name of matches) {
    const path = join("/Volumes", name, ...address.folder);
    if (existsSync(path) && statSync(path).isDirectory()) return path;
  }
  return null;
}

function escape(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Connect to the share and return the folder to start the folder picker in.
 * macOS mounts through Finder, which asks for credentials and uses the Keychain.
 * Windows opens the UNC path through Explorer's credential prompt.
 */
export async function connectToShare(address: SmbAddress, platform: NodeJS.Platform, timeoutMs = 120_000): Promise<string> {
  if (platform === "darwin") {
    const mounted = macMount(address);
    if (mounted) return mounted;
    await run("open", [address.url]);
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      await sleep(500);
      const path = macMount(address);
      if (path) return path;
    }
    throw new Error("The server didn't finish connecting. Check the address and your sign-in, then try again.");
  }
  if (platform === "win32") {
    const path = uncPath(address);
    if (existsSync(path)) return path;
    // Explorer asks for credentials and remembers them for this sign-in session.
    await run("explorer.exe", [path]).catch(() => undefined);
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      await sleep(1000);
      if (existsSync(path)) return path;
    }
    throw new Error("The server didn't finish connecting. Check the address and your sign-in, then try again.");
  }
  throw new Error("Connect to the server with your file manager, then open the folder.");
}
