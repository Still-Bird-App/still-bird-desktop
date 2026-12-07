import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { createInterface } from "node:readline";

/** Progress a long request reports before it answers, such as `scan_progress`. */
export type EngineEventListener = (event: string, data: unknown) => void;

type Pending = {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  onEvent?: EngineEventListener;
};

type Reply = { id: number; ok?: unknown; error?: string; event?: string; data?: unknown };

/** What a caller is told when the process can't be reached. */
export type ProcessTexts = { silent: string; failedToStart: string; stopped: string };

const ENGINE_TEXTS: ProcessTexts = {
  silent: "The Still Bird engine is not responding.",
  failedToStart: "The Still Bird engine could not start. Reinstall the app and try again.",
  stopped: "The Still Bird engine stopped. Open the folder again to continue.",
};

/**
 * The Rust engine (`crates/still-engine`) as a child process. Requests are JSON
 * lines on stdin; each reply carries the request id, and so do the progress
 * events a long request writes first. If the engine exits, the calls in flight
 * fail and the next call starts a fresh engine.
 */
export class Engine {
  private child: ChildProcessWithoutNullStreams | null = null;
  private pending = new Map<number, Pending>();
  private nextId = 1;

  constructor(
    private readonly binary: string,
    private readonly env: NodeJS.ProcessEnv,
    private readonly log: (line: string) => void = () => {},
    private readonly args: string[] = [],
    /** The Photos helper speaks the same protocol under its own name. */
    private readonly texts: ProcessTexts = ENGINE_TEXTS,
  ) {}

  call<T = unknown>(cmd: string, args: Record<string, unknown> = {}, onEvent?: EngineEventListener): Promise<T> {
    const child = this.ensure();
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (value: unknown) => void, reject, onEvent });
      const line = `${JSON.stringify({ id, cmd, args })}\n`;
      child.stdin.write(line, (error) => {
        if (!error) return;
        this.pending.delete(id);
        reject(new Error(this.texts.silent));
      });
    });
  }

  stop(): void {
    const child = this.child;
    this.child = null;
    if (!child) return;
    child.stdin.end();
    setTimeout(() => {
      if (child.exitCode === null) child.kill();
    }, 1500).unref();
  }

  private ensure(): ChildProcessWithoutNullStreams {
    if (this.child) return this.child;
    const child = spawn(this.binary, this.args, {
      env: this.env,
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });
    this.child = child;
    // A write after the engine exits fails with EPIPE; the exit handler reports it.
    child.stdin.on("error", (error) => this.log(`engine input closed: ${error.message}`));
    createInterface({ input: child.stdout }).on("line", (line) => this.receive(line));
    createInterface({ input: child.stderr }).on("line", (line) => this.log(line));
    const fail = (message: string) => {
      if (this.child === child) this.child = null;
      const error = new Error(message);
      for (const pending of this.pending.values()) pending.reject(error);
      this.pending.clear();
    };
    child.on("error", (error) => {
      this.log(`engine failed to start: ${error.message}`);
      fail(this.texts.failedToStart);
    });
    child.on("exit", (code, signal) => {
      this.log(`engine exited (code ${code ?? "none"}, signal ${signal ?? "none"})`);
      fail(this.texts.stopped);
    });
    return child;
  }

  private receive(line: string): void {
    let reply: Reply;
    try {
      reply = JSON.parse(line) as Reply;
    } catch {
      this.log(`engine wrote a line that is not JSON: ${line.slice(0, 200)}`);
      return;
    }
    const pending = this.pending.get(reply.id);
    if (!pending) return;
    if (typeof reply.event === "string") {
      pending.onEvent?.(reply.event, reply.data);
      return;
    }
    this.pending.delete(reply.id);
    if (typeof reply.error === "string") pending.reject(new Error(reply.error));
    else pending.resolve(reply.ok ?? null);
  }
}
