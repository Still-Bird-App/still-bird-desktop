// Stands in for still-engine in tests: echoes requests, fails on request, or exits.
const readline = require("node:readline");
const lines = readline.createInterface({ input: process.stdin });
lines.on("line", (line) => {
  const request = JSON.parse(line);
  if (request.cmd === "crash") process.exit(3);
  if (request.cmd === "slow") {
    for (const done of [1, 2]) {
      process.stdout.write(`${JSON.stringify({ id: request.id, event: "scan_progress", data: { phase: "reading", done, total: 2 } })}\n`);
    }
  }
  const reply =
    request.cmd === "fail"
      ? { id: request.id, error: "The folder could not be opened" }
      : { id: request.id, ok: { cmd: request.cmd, args: request.args, pid: process.pid } };
  process.stdout.write(`${JSON.stringify(reply)}\n`);
});
