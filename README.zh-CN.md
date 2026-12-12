# Still Bird 桌面端

[English](README.md)

Still Bird 为 macOS 和 Windows 上的观鸟摄影师提供连拍筛选、照片评分和鸟种图鉴。Rust 引擎在本机处理照片。浏览和评分可以直接使用，识鸟需要另行下载 ONNX 模型，并为照片文件夹选择地区。

## 本地运行

安装 Node.js 24、npm 和稳定版 Rust。macOS 13 及以上还需要 Xcode 命令行工具来编译「照片」助手。Windows 需要 MSVC 版 Rust、Visual Studio C++ 构建工具和 Windows SDK。

~~~sh
cd desktop/apps/electron
npm ci
npm run dev
~~~

开发命令会编译原生引擎和「照片」助手，再启动 Electron。可在设置中安装识鸟模型，或用环境变量 `STILL_BIRD_MODELS` 指定已有模型目录。

## 验证

在仓库根目录按顺序运行以下命令，Python 需要 3.10 或更高版本。

~~~sh
cargo test --locked --workspace --manifest-path desktop/Cargo.toml
python3 desktop/tools/bird-id/test_ranking.py
cd desktop/apps/electron
npm test
npm run build
~~~

官方安装包由 `main` 上的 [Desktop release candidate](.github/workflows/desktop-candidate.yml) 工作流构建。它为 `desktop/apps/electron/package.json` 中的版本生成 GitHub Release 草稿，由维护者检查后发布。
[Promote desktop release](.github/workflows/desktop-promotion.yml) 校验已发布的安装包和更新文件，再通过 R2 同步到 stillbird.app。[配置、重试与回退](desktop/tools/release/README.md)

自编译版本默认关闭使用统计。地区名录的来源、生成方法和校验方式见[地区包工具说明](desktop/tools/bird-id/README.md)。

项目原创代码采用 GPL-3.0-only。Still Bird 名称和品牌图形保留权利。第三方代码、模型和数据各自沿用原许可。[许可证](LICENSE) · [品牌说明](TRADEMARKS.md) · [第三方声明](THIRD_PARTY_NOTICES.md)
