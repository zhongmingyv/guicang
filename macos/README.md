# 归仓 Mac 内测版

目标为 Apple Silicon（arm64）和 macOS 13 或更新系统。当前阶段提供 SwiftUI 源码、后台资源、测试和 DMG 构建流程。Windows 上的语法解析不包含 Apple SDK 类型检查。首次在 Mac 或 GitHub Actions 上完成编译后，再做真机验收。

## 从 Windows 源码包开始

将整份源码包解压到 Mac。保留目录结构，根目录应能同时看到 `macos/`、`package-lock.json`、`desktop-platform.mjs` 和各平台扩展。不要复制 Windows 版的 `state`、机器人账号文件、浏览器配置或 `node_modules`。开发环境需要 Xcode、Swift 5.9 或更高版本，以及官方 arm64 Node.js 22.x（至少 22.13）。使用其他来源的 Node 时，先确认二进制没有依赖本机额外安装的动态库。

在项目根目录运行下列命令。安装依赖需联网，测试使用临时数据。

```bash
npm ci --ignore-scripts --no-audit --no-fund
export TMPDIR="$(cd "${TMPDIR:-/tmp}" && pwd -P)"
node --test tests/*.test.mjs macos/checks/*.test.mjs
swift test --package-path macos
bash macos/scripts/build.sh
```

成功后得到 `dist/guicang-mac-版本号.dmg`，版本号取自 `Updater.cs`。应用包中含 Node.js、生产依赖、各平台扩展和 Vision OCR 助手。构建会在临时目录启动打包后的后台进程，并验证应用签名和磁盘映像。单独执行 `swift run` 缺少应用包资源，不能完成端到端测试。

## GitHub Actions

工作流在 `.github/workflows/macos.yml`。将工作流、`macos/` 和相同版本的共用后台源码、依赖清单、图片、帮助页、扩展及测试一起纳入仓库。推送到 main 或 master 时，匹配指定路径的变更会触发构建。也可在默认分支进入 Actions → macOS 内测构建 → Run workflow 手动执行。

工作流在 macos-15 上构建 arm64 版，成功后在该次运行的 Artifacts 中提供 `guicang-mac`，保存 7 天。工作流只读仓库，不自动发布到官网。正式发布走 `.github/workflows/release.yml`，见主 README 的发布说明。构建使用本地临时签名，没有 Developer ID 签名和 Apple 公证。仅供开发验证，下载后 macOS 可能阻止打开。

## 数据和功能

- Mac 版用 SwiftUI 提供单个主窗口、菜单栏、设置、笔记库选择、归档定位和机器人绑定。关闭主窗口后从菜单栏重新打开，退出归仓才会停止后台服务。
- 用户数据放在 `~/Library/Application Support/Guicang/state`。浏览器和扩展用可写副本，程序包内的原始资源保持只读。不要在 Windows 和 Mac 同时绑定同一个正式机器人进行测试，以免两个客户端争用消息。
- 飞书、钉钉、QQ、企业微信的凭据和待处理队列密钥由钥匙串保存。ClawBot 沿用共用后台的 `state/clawbot/account.json`，位于当前用户的私有目录中。对话记录与账号文件均不应归入版本库或发给他人。
- 浏览器从 /Applications 或 ~/Applications 定位。优先使用 Google Chrome for Testing，需单独安装。Edge、Firefox 和 QQ 浏览器入口需要分别验证 Mac 版内核及扩展兼容性。书签按钮读取当前用户 Chrome 和 Edge 的常规配置，写到所选库的「浏览器书签」中。分离音视频合并需另行提供 ffmpeg。
- 搜索继续使用现有关键词检索。绑定前先在设置中添加要保护的文件夹。只有已配对的账号可以通过私聊查询。自动采集、自动 OCR 默认关闭，历史补识别另行确认。
- macOS 登录项由系统管理。OCR 通过 `Contents/Helpers/ocr-macos` 调用 Vision。助手使用标准流接收图片，不接收笔记库路径，不上传图片。归档和补识别仍调用共用的 `ocr.mjs`。
- 自动更新：启动 20 秒后和每 24 小时检查官网的 `update-mac.json`，用内置公钥验证 `.sig` 签名，下载 DMG、校验 SHA-256 后替换应用并重新打开（见 `Updater.swift`）。应用所在目录不可写时改为打开下载地址。菜单「检查更新…」可手动检查。
- 目前未做 Intel 构建，也没有 Developer ID 签名和公证：第一次从浏览器下载的 DMG 需要在「系统设置 → 隐私与安全性」点「仍要打开」，之后的自动更新不受影响。

## 真机验收顺序

1. 在新的测试账户或空测试库中启动，确认首次启动没有打开采集，也没有改动 Windows 数据。
2. 用测试图片验证保存、访达定位、OCR、补识别去重和关键词搜索。再保护测试文件夹，确认机器人无法查阅。
3. 分别验证平台登录、扩展装载、下载与去重、Chrome 和 Edge 书签。核对启用启动采集前后的区别。
4. 逐个使用测试机器人配对，验证私聊身份、非绑定账号拦截、收图、查询、续读、队列恢复和解除绑定。用测试账号检查二维码及验证码交互。
5. 验证关闭窗口、菜单栏恢复、登录项、睡眠唤醒、网络中断和完全退出。核对控制台和构建产物没有凭据或笔记数据。

参考 [Apple Vision](https://developer.apple.com/documentation/vision/vnrecognizetextrequest)、[登录项管理](https://developer.apple.com/documentation/servicemanagement/smappservice)、[应用包中的辅助程序](https://developer.apple.com/documentation/xcode/embedding-a-helper-tool-in-a-sandboxed-app) 和 [GitHub 托管构建环境](https://docs.github.com/en/actions/reference/runners/github-hosted-runners)。
