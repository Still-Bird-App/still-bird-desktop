import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, resolve, join } from "node:path";
import { fileURLToPath } from "node:url";

if (process.platform !== "darwin") process.exit(0);
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function run(command, args) {
  const result = spawnSync(command, args, { stdio: "inherit" });
  if (result.status !== 0) process.exit(result.status ?? 1);
}

/** A helper app holding one universal executable, for both macOS release architectures. */
function build(bundle, sources, executable, plist) {
  const contents = join(root, "resources/photos", bundle, "Contents");
  mkdirSync(join(contents, "MacOS"), { recursive: true });
  writeFileSync(join(contents, "Info.plist"), `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleExecutable</key><string>${executable}</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>LSMinimumSystemVersion</key><string>13.0</string>
<key>LSUIElement</key><true/>
${plist}
</dict></plist>`);
  for (const arch of ["arm64", "x86_64"]) {
    run("xcrun", ["swiftc", "-swift-version", "5", "-O", "-target", `${arch}-apple-macosx13.0`,
      ...sources.map((source) => join(root, "native", source)), "-o", join(contents, `${executable}-${arch}`)]);
  }
  run("xcrun", ["lipo", "-create", join(contents, `${executable}-arm64`), join(contents, `${executable}-x86_64`),
    "-output", join(contents, "MacOS", executable)]);
  for (const arch of ["arm64", "x86_64"]) unlinkSync(join(contents, `${executable}-${arch}`));
  return contents;
}

// The picker imports copies from Photos and draws Apple Maps.
// Version 2 adds --map-snapshot; the app asks only version 2 and later for maps.
const picker = build("Still Bird Photos.app", ["PhotosPicker.swift"], "photos-picker", `<key>CFBundleIdentifier</key><string>local.still.photo-sorter.photos</string>
<key>CFBundleName</key><string>Still Bird Photos</string>
<key>CFBundleVersion</key><string>2</string>`);
// An earlier build kept the library helper beside the picker.
rmSync(join(picker, "MacOS", "photos-library"), { force: true });

// The library helper browses the Photos library in place. It asks macOS for access as itself,
// not as whatever started the app (see becomeOwnPrivacyClient in PhotosLibrary.swift), so this
// bundle is what the permission prompt and System Settings show: the name, the icon, and why.
const USAGE = {
  en: "Still Bird shows the albums you open from your Photos library, and changes favorites, albums, and deletions there only when you ask.",
  "zh-Hans": "Still Bird 会显示你从系统相册打开的相簿，并且只在你操作时更改其中的收藏、相簿和删除照片。",
};
// Saving a Live Photo into Photos asks only for leave to add, with its own reason.
const ADD_USAGE = {
  en: "Still Bird adds the Live Photos you choose to save to your Photos library.",
  "zh-Hans": "Still Bird 会把你选择存入的实况照片添加到系统相册。",
};
const library = build("Still Bird Photos Library.app", ["PhotosLibrary.swift", "PhotosAssetOrder.swift"], "photos-library", `<key>CFBundleIdentifier</key><string>local.still.photo-sorter.photos-library</string>
<key>CFBundleName</key><string>Still Bird</string>
<key>CFBundleDisplayName</key><string>Still Bird</string>
<key>CFBundleVersion</key><string>1</string>
<key>CFBundleShortVersionString</key><string>1.0</string>
<key>CFBundleDevelopmentRegion</key><string>en</string>
<key>CFBundleIconFile</key><string>icon</string>
<key>NSPhotoLibraryUsageDescription</key><string>${USAGE.en}</string>
<key>NSPhotoLibraryAddUsageDescription</key><string>${ADD_USAGE.en}</string>`);
mkdirSync(join(library, "Resources"), { recursive: true });
copyFileSync(join(root, "resources/icon/icon.icns"), join(library, "Resources", "icon.icns"));
for (const [language, text] of Object.entries(USAGE)) {
  mkdirSync(join(library, "Resources", `${language}.lproj`), { recursive: true });
  writeFileSync(join(library, "Resources", `${language}.lproj`, "InfoPlist.strings"),
    `"CFBundleDisplayName" = "Still Bird";\n"NSPhotoLibraryUsageDescription" = "${text}";\n"NSPhotoLibraryAddUsageDescription" = "${ADD_USAGE[language]}";\n`);
}
// macOS keeps the access decision against the bundle's signature. Distribution signs it with
// the app; a development build gets an ad-hoc signature that names the bundle.
run("codesign", ["--force", "--sign", "-", "--identifier", "local.still.photo-sorter.photos-library", dirname(library)]);
