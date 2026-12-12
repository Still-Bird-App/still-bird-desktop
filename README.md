# Still Bird Desktop

[简体中文](README.zh-CN.md)

Still Bird is a local photo workspace for bird photographers on macOS and Windows. Review bursts, rate frames and organize a field guide. The Rust engine reads photos on your computer. Recognition uses downloadable ONNX models and regional species lists. Browsing and rating work before the models are installed.

## Run from source

Install Node.js 24, npm and stable Rust. macOS 13 or newer also needs Xcode Command Line Tools for the Swift Photos helpers. On Windows use the MSVC Rust toolchain, Visual Studio C++ build tools and Windows SDK.

~~~sh
cd desktop/apps/electron
npm ci
npm run dev
~~~

The development command builds the native engine and Photos helpers, then opens Electron. To use recognition, install models through Settings. The development default is `desktop/Resources/BirdID/`. Set `STILL_BIRD_MODELS` to use another directory. Choose a region for the folder before identifying photos.

## Verify changes

From the repository root, run each line in its own shell or use these commands in order.

~~~sh
cargo test --locked --workspace --manifest-path desktop/Cargo.toml
python3 desktop/tools/bird-id/test_ranking.py
cd desktop/apps/electron
npm test
npm run build
~~~

The Python ranking check needs Python 3.10 or newer. See the region tools for how to regenerate lists and embeddings. [Region pack tools](desktop/tools/bird-id/README.md)

## Distribution

Self-built copies start with usage statistics off. A distributor can set `TELEMETRYDECK_APP_ID` at build time for its own opt-in statistics. Setting `STILL_UPDATE_FEED` at build time selects a distributor's generic update feed. Both settings default to empty.

Official installers are built from `main` by the [Desktop release candidate](.github/workflows/desktop-candidate.yml) workflow. It drafts a GitHub release for the version in `desktop/apps/electron/package.json`, and a maintainer reviews and publishes the draft.
[Promote desktop release](.github/workflows/desktop-promotion.yml) verifies that release and serves the same installers and update files from stillbird.app. [Release setup, retries and rollback](desktop/tools/release/README.md)

Original application code uses GPL-3.0-only. Still Bird's name and identity artwork are reserved. Data and third-party components carry their own terms. [License](LICENSE) · [Brand](TRADEMARKS.md) · [Third-party notices](THIRD_PARTY_NOTICES.md)
