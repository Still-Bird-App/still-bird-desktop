// Checks a packaged release build before it is offered for download: the settings a
// distributor passes at build time must have reached the app, and the bird models must not.
//
//   STILL_UPDATE_FEED=… TELEMETRYDECK_APP_ID=… node scripts/check-release-app.mjs <resources directory>
import { readdirSync, readFileSync, statSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { load } from "js-yaml";

/** Returns what is wrong with the app whose resources directory is given. */
export function checkReleaseApp(resources, { feed, analyticsId }) {
  const problems = [];
  if (!feed || !analyticsId) return ["Set STILL_UPDATE_FEED and TELEMETRYDECK_APP_ID to the values the build used."];

  // The models are downloaded on first use; only the Chinese bird names ship.
  const birdId = join(resources, "BirdID");
  if (!statSync(join(birdId, "names.zh-Hans.json"), { throwIfNoEntry: false })?.size) problems.push("The bird names are missing.");
  if (readdirSync(birdId, { recursive: true }).some((name) => String(name).includes(".onnx"))) problems.push("The app carries bird models.");

  // electron-updater keeps its download cache settings here, so the file has to exist and agree with the app.
  let update;
  try {
    update = load(readFileSync(join(resources, "app-update.yml"), "utf8"));
  } catch {
    problems.push("app-update.yml is missing: pass the update feed to electron-builder as its publish setting.");
  }
  if (update) {
    if (update.provider !== "generic" || update.url !== feed) problems.push("app-update.yml points at another update feed.");
    if (update.useMultipleRangeRequest !== false) problems.push("app-update.yml allows multipart range requests.");
    // A publisher name makes the Windows updater refuse unsigned installers.
    if (update.publisherName !== undefined) problems.push("app-update.yml names a publisher.");
  }

  // The archive stores files as they are, so text compiled into the main process can be found in it.
  const archive = readFileSync(join(resources, "app.asar"));
  if (!archive.includes(feed)) problems.push("The app was built without the update feed.");
  if (!archive.includes(analyticsId)) problems.push("The app was built without the usage statistics app ID.");
  return problems;
}

if (basename(process.argv[1] ?? "") === "check-release-app.mjs") {
  const problems = checkReleaseApp(resolve(process.argv[2] ?? ""), {
    feed: process.env.STILL_UPDATE_FEED,
    analyticsId: process.env.TELEMETRYDECK_APP_ID,
  });
  for (const problem of problems) console.error(problem);
  if (problems.length) process.exitCode = 1;
  else console.log("The packaged app carries the release settings and no bird models.");
}
