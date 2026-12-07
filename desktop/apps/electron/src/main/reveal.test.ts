// @vitest-environment node
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { electronText } from "../renderer/src/lib/zh-Hans.electron";
import { REVEAL_ERRORS, revealFile } from "./reveal";

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) {
    await chmod(root, 0o755).catch(() => undefined);
    await rm(root, { recursive: true, force: true });
  }
});

async function folder() {
  const path = await mkdtemp(join(tmpdir(), "still-reveal-test-"));
  roots.push(path);
  return path;
}

function failing(code: string) {
  return Object.assign(new Error(code), { code });
}

describe("revealing a photo", () => {
  it("shows a photo that is still in its folder", async () => {
    const root = await folder();
    const photo = join(root, "kingfisher.jpg");
    await writeFile(photo, "jpeg");
    const show = vi.fn();
    await revealFile(photo, { show });
    expect(show).toHaveBeenCalledWith(photo);
  });

  it("says the photo has moved when its folder is still there", async () => {
    const show = vi.fn();
    await expect(revealFile(join(await folder(), "gone.jpg"), { show })).rejects.toThrow(REVEAL_ERRORS.missing);
    expect(show).not.toHaveBeenCalled();
  });

  it("says the folder is unavailable when the folder is gone too", async () => {
    const root = await folder();
    const show = vi.fn();
    await expect(revealFile(join(root, "unplugged", "heron.jpg"), { show })).rejects.toThrow(REVEAL_ERRORS.unavailable);
    expect(show).not.toHaveBeenCalled();
  });

  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)("says so when the folder can't be read", async () => {
    const root = await folder();
    const locked = join(root, "locked");
    await mkdir(locked);
    await writeFile(join(locked, "egret.jpg"), "jpeg");
    await chmod(locked, 0o000);
    const show = vi.fn();
    try {
      await expect(revealFile(join(locked, "egret.jpg"), { show })).rejects.toThrow(REVEAL_ERRORS.denied);
    } finally {
      await chmod(locked, 0o755);
    }
    expect(show).not.toHaveBeenCalled();
  });

  it.each([
    ["EACCES", REVEAL_ERRORS.denied],
    ["EPERM", REVEAL_ERRORS.denied],
    ["EIO", REVEAL_ERRORS.unavailable],
    ["ETIMEDOUT", REVEAL_ERRORS.unavailable],
    ["EHOSTDOWN", REVEAL_ERRORS.unavailable],
    ["ESTALE", REVEAL_ERRORS.unavailable],
    ["EMFILE", REVEAL_ERRORS.failed],
  ])("explains %s", async (code, message) => {
    const show = vi.fn();
    await expect(revealFile("/Volumes/Birds/owl.jpg", { show, check: () => Promise.reject(failing(code)) })).rejects.toThrow(message);
    expect(show).not.toHaveBeenCalled();
  });

  it("stops waiting for a server that doesn't answer", async () => {
    vi.useFakeTimers();
    try {
      const show = vi.fn();
      const reveal = revealFile("/Volumes/NAS/owl.jpg", { show, check: () => new Promise(() => {}), timeoutMs: 5000 });
      const settled = expect(reveal).rejects.toThrow(REVEAL_ERRORS.unavailable);
      await vi.advanceTimersByTimeAsync(5000);
      await settled;
      expect(show).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("checks the folder when the file is gone, and reports a locked folder as denied", async () => {
    const check = vi.fn((path: string) => Promise.reject(failing(path.endsWith(".jpg") ? "ENOENT" : "EACCES")));
    await expect(revealFile("/Users/me/Birds/owl.jpg", { show: vi.fn(), check })).rejects.toThrow(REVEAL_ERRORS.denied);
    expect(check).toHaveBeenNthCalledWith(2, "/Users/me/Birds");
  });

  it.each([undefined, 42, "", "  ", "relative/owl.jpg"])("refuses %j", async (path) => {
    const show = vi.fn();
    const check = vi.fn(() => Promise.resolve());
    await expect(revealFile(path, { show, check })).rejects.toThrow(REVEAL_ERRORS.missing);
    expect(check).not.toHaveBeenCalled();
    expect(show).not.toHaveBeenCalled();
  });

  it("reports a shell failure instead of its raw message", async () => {
    const show = vi.fn(() => { throw new Error("NSWorkspace exploded"); });
    await expect(revealFile("/Birds/owl.jpg", { show, check: () => Promise.resolve() })).rejects.toThrow(REVEAL_ERRORS.failed);
  });
});

it("has Chinese for every explanation the window shows", () => {
  for (const message of Object.values(REVEAL_ERRORS)) expect(electronText[message], message).toMatch(/[\u4e00-\u9fff]/);
});
