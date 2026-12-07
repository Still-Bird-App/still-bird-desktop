// @vitest-environment node
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { Engine } from "./engine";

const fake = join(__dirname, "__fixtures__", "fake-engine.cjs");
const engines: Engine[] = [];

function start() {
  const engine = new Engine(process.execPath, { ...process.env, ELECTRON_RUN_AS_NODE: "1" }, () => {}, [fake]);
  engines.push(engine);
  return engine;
}

afterEach(() => {
  for (const engine of engines.splice(0)) engine.stop();
});

describe("engine bridge", () => {
  it("matches concurrent replies to their requests", async () => {
    const engine = start();
    const [scan, thumb] = await Promise.all([
      engine.call<{ cmd: string; args: unknown }>("scan_folder", { path: "/birds" }),
      engine.call<{ cmd: string; args: unknown }>("photo_thumbnail", { path: "/birds/a.jpg" }),
    ]);
    expect(scan).toMatchObject({ cmd: "scan_folder", args: { path: "/birds" } });
    expect(thumb).toMatchObject({ cmd: "photo_thumbnail", args: { path: "/birds/a.jpg" } });
  });

  it("passes progress events to the call that is waiting, then its answer", async () => {
    const events: Array<[string, unknown]> = [];
    const answer = await start().call<{ cmd: string }>("slow", {}, (event, data) => events.push([event, data]));
    expect(events).toEqual([
      ["scan_progress", { phase: "reading", done: 1, total: 2 }],
      ["scan_progress", { phase: "reading", done: 2, total: 2 }],
    ]);
    expect(answer).toMatchObject({ cmd: "slow" });
    // A call that isn't listening still gets its answer.
    expect(await start().call<{ cmd: string }>("slow")).toMatchObject({ cmd: "slow" });
  });

  it("rejects with the engine's own message", async () => {
    await expect(start().call("fail")).rejects.toThrow("The folder could not be opened");
  });

  it("fails calls in flight when the engine stops, then starts a new one", async () => {
    const engine = start();
    const first = await engine.call<{ pid: number }>("ping");
    await expect(engine.call("crash")).rejects.toThrow("The Still Bird engine stopped");
    const second = await engine.call<{ pid: number }>("ping");
    expect(second.pid).not.toBe(first.pid);
  });

  it("survives requests written while the engine is exiting", async () => {
    const engine = start();
    await engine.call("ping");
    const calls = [engine.call("crash"), ...Array.from({ length: 20 }, () => engine.call("ping"))];
    const results = await Promise.allSettled(calls);
    expect(results[0].status).toBe("rejected");
    expect(await engine.call<{ cmd: string }>("ping")).toMatchObject({ cmd: "ping" });
  });

  it("explains when the engine binary is missing", async () => {
    const engine = new Engine(join(__dirname, "missing-engine"), process.env);
    engines.push(engine);
    await expect(engine.call("ping")).rejects.toThrow("could not start");
  });
});
