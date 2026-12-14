# Agent-host

把电脑上的编码 Agent 接到手机上的桌面端程序。手机扫码配对后，通过 Relay 与本机通信；电脑不需要公网地址，程序也不额外监听公网端口。

> 状态：早期开发版。

## 功能

- 手机扫码配对，凭据只保存在本机；桌面端有托盘、设备列表和设置面板，也可以用命令行。
- 两种连接并存：sealed 隧道（兼容旧的 DSH 扫码流程）和 Relay 协议（当前 3.10，组密钥加密、电脑离线时手机可读最后一次快照）；手机升级后优先走 Relay。
- 发现本机 Agent 并映射成协议任务：新建、续聊、审批与提问、中断、读取对话。
- 内置支持：Codex、Claude Code、DeepSeek Harness、Hermes、Pi、OpenClaw、OpenCode；其他 ACP Agent 可以通过注册表或清单接入。装了专属连接器后，同源的 ACP 适配器不再重复出现。
- 产物：本地产物按需经 Relay 提供给手机；手机上传的文件在需要时回拉到本机。
- 把隧道里的其他请求转发给本机 DSH web（默认 `127.0.0.1:3080`）。
- 断线自动重连，配对码过期后自动重新注册。
- 日志按天滚动并默认脱敏，可导出诊断包。

## 环境要求

- Windows 10/11（首期；macOS / Linux 后续支持）
- Node.js 22.5+（使用内置 `node:sqlite`）
- 手机安装 AgentBus App
- 本机 Relay（手机和电脑同一 WiFi）
- 可选：本机 DSH 在 `3080` 运行（需要 DSH 完整视图时）

## 快速开始

### 安装

```bash
npm install
npm run build
```

### 配对并启动

```bash
npm start -- up
```

第一次运行会在终端打印二维码，并停在等待扫码。

1. 手机 App 打开「连接设置」→「扫码连接」→「扫描电脑二维码」。
2. 不要用浏览器打开二维码里的链接。
3. 终端出现 `Paired as ... at ...` 并保持运行，表示配对成功。

之后再启动只需要 `npm start -- up`，不用重新扫码。想要托盘和设置面板，用 `npm run desktop`（同样先 `npm run build`）；桌面端和命令行共用同一份配置。

### 停止和撤销

- `Ctrl+C` 停止。
- `npm start -- unpair` 撤销这台电脑的配对；手机在一次重连内回到未配对。

## 本机 Relay（手机和电脑同一 WiFi）

Relay 是手机和电脑之间的中转，属于另一个仓库（`dsh-scan-remote/relay`）。程序不内置公网 Relay 默认值：未配置 `AGENT_HOST_RELAY` / `PUBLIC_RELAY_URL` 时，`pair` / `up` 会直接退出并提示配置方法。

同一 WiFi 自测时：

1. 在 `dsh-scan-remote/relay` 启动 Relay：

```bash
cd dsh-scan-remote/relay
npm run build
HOST=0.0.0.0 PORT=8787 DATABASE_PATH=./data/relay.sqlite npm start
```

2. 在 Agent-host 里指定两个地址：

```powershell
$env:AGENT_HOST_RELAY = "http://127.0.0.1:8787"
$env:PUBLIC_RELAY_URL = "http://<这台电脑的局域网 IP>:8787"
npm start -- up
```

- `AGENT_HOST_RELAY`：电脑连 Relay 的地址。
- `PUBLIC_RELAY_URL`：写进二维码、手机访问的地址。
- 两者可以不同；手机必须能访问 `PUBLIC_RELAY_URL`。先在手机浏览器打开 `http://<局域网 IP>:8787/health` 确认。
- Windows 防火墙放行 8787。

## 配置

| 环境变量 | 默认值 | 说明 |
|---|---|---|
| `AGENT_HOST_RELAY` | 无（必填） | 电脑连 Relay 的地址，例如 `http://127.0.0.1:8787` |
| `PUBLIC_RELAY_URL` | 无（必填） | 二维码里给手机的地址，必须是手机可达的局域网地址 |
| `AGENT_HOST_CONFIG` | `%APPDATA%\agent-host\config.json` | 配置和凭据文件 |
| `DSH_PORT` | `3080` | 本机 DSH web 端口 |
| `DSH_DEVICE_NAME` | `<用户名>'s Computer` | 配对时显示的电脑名 |

凭据文件权限为 `0600`。Relay 协议用的组密钥会经系统安全存储（Electron `safeStorage`）保存；命令行环境没有安全存储时退回本机文件的 base64，只应在这类自测环境使用。二维码包含主密钥，不要截图分享。

## 日志与诊断

```bash
npm start -- logs export --out .\diagnostics.tar.gz
```

- 日志在数据目录的 `logs/` 下，按天滚动，保留 7 天且总量不超过 50 MiB。
- 日志字段默认脱敏，不写对话正文、路径与 token；仅在本机排查时可临时设 `AGENT_HOST_LOG_PRIVATE=1`。
- `logs export` 打包日志、去掉凭据的配置和连接器设置，由用户自己发送。

## 常见问题

| 现象 | 检查 |
|---|---|
| 二维码过期 | 会自动重新注册；终端没有刷新时重新运行 `npm start -- up` |
| 启动时报“缺少 Relay 配置” | 设置 `AGENT_HOST_RELAY` 和 `PUBLIC_RELAY_URL`；本地 Relay 先启动并通过 `/health` |
| `Pairing failed (401)` | Relay 版本与 Agent-host 不一致；使用 `dsh-scan-remote/relay` 的最新构建 |
| 手机连不上 | 同一网络、防火墙、Relay 是否 `HOST=0.0.0.0`、`PUBLIC_RELAY_URL` 是否手机可达 |
| 终端 `Paired as` 但手机没反应 | App 版本是否支持 Agent-host；协议版本是否一致 |
| DSH 页面离线 | 先启动本机 DSH；`/bus` 接口仍然可用，手机显示「DSH 未连接」 |
| 撤销后手机还连着 | 等一次重连；必要时重启 App |

## 开发

```bash
npm test
npx tsx src/cli.ts up
```

目录：

| 目录 | 内容 |
|---|---|
| `src/host` | 启动、配对、协议连接与产物钩子的装配 |
| `src/bus` | 协议对象、快照、命令、产物、设置与隧道升级 |
| `src/connectors` | ACP 与一档连接器（Codex、Claude、DSH、Hermes、Pi、OpenClaw、OpenCode） |
| `src/tunnel` | sealed 隧道与旧版 Relay 客户端 |
| `src/desktop` | Electron 托盘、面板与设置窗口 |
| `src/platform`、`src/update` | 本机平台能力、更新检查 |

- 协议 schema：本仓库副本在 `test/contract/`（源自 `botbus-protocol`，Apache-2.0）；同步方法见 `test/contract/README.md`。
- 契约校验：`npx tsc -p test/tsconfig.json`（类型对齐）+ `npm test`（用官方 fixtures 跑输出）。
- 一档连接器的格式契约样本在 `test/fixtures/upstream/`，按厂商版本锁死。
- 端到端：`npm run e2e:smoke`（配对、快照、新建、续聊、审批）和 `npm run e2e:artifacts`（产物双向）；两者都需要 Relay 的 `dist` 构建。
- 上游来源：见 [NOTICE](NOTICE)。

`npm test` 和 `npm run build` 只依赖本仓库。测试脚本需要一个 Relay 服务（另一个仓库）：

1. 默认找同级目录 `..\dsh-scan-remote\relay\dist\server.js`，找不到会报错并给出出路；
2. `AGENT_HOST_RELAY_DIR` 指向任意一份 relay 源码 checkout（必须有 `dist/server.js`）；
3. `AGENT_HOST_RELAY_URL` 指向一个已经在跑的 Relay，完全不碰本地源码。

## 已知限制

- 发布包尚未代码签名；只提供 Windows 便携 ZIP。
- 推送只做到替身层：没有接入厂商推送通道。
- 手机端的完整链路 E2E 目前靠真机手动跑，未进 CI。
