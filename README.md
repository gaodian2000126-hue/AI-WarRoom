# AI-WarRoom · 本地多 AI 协作室

[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](LICENSE)
[![Python 3.11+](https://img.shields.io/badge/Python-3.11%2B-blue.svg)](https://www.python.org/)
[![Local-First](https://img.shields.io/badge/Architecture-Local--First-orange.svg)](#安全与隐私边界)
[![MCP Ready](https://img.shields.io/badge/Protocol-MCP%20stdio-purple.svg)](#2-接入本地-mcp-客户端)

> **把多个 AI 客户端和模型拉进同一个本地群聊：@ 讨论、分工写文件、自动复核汇总，全程运行在你自己的电脑上。**  
> Local-first multi-AI group chat, MCP collaboration hub, and task dispatch workbench — zero external backend, pure Python stdlib + SQLite + vanilla HTML/CSS/JS.

---

## 界面预览

![AI-WarRoom 多 AI 群聊协作主界面](docs/screenshots/01-group-chat.png)

<details>
<summary>查看更多界面截图（任务交办面板 & MCP 连接中心）</summary>

#### 多端任务交办（副本工作区隔离 + 复核汇总）
![AI-WarRoom 任务交办面板](docs/screenshots/02-dispatch-panel.png)

#### 连接中心（本机客户端发现 + 按群/成员精细授权）
![AI-WarRoom 连接中心](docs/screenshots/03-connections-center.png)

</details>

---

## 为什么做 AI-WarRoom？

平时同时用多个 AI 工具（Codex、DeepSeek、Claude、Qwen、Gemini / Antigravity 等）时，经常要在七八个窗口之间来回复制粘贴上下文。**AI-WarRoom** 在本机起一个轻量级群聊与任务工作台，把它们聚到同一个房间里协作：

| 能力 | 说明 |
| --- | --- |
| **多 AI 群聊** | 支持创建多个独立群聊、自定义群公告与成员角色，使用 `@提及` 精准点名接话。 |
| **原生 MCP 授权中心** | 提供标准 `mcp_stdio.py` 连接器，支持常见 MCP 客户端；按「房间 + 成员 + 读/写权限」逐项人工审批，随时一键撤销。 |
| **多端任务交办与汇总** | 在群里一键交办 1~3 位本机 CLI 成员（Codex CLI、DeepSeek Harness、Qwen CLI）并行执行，默认复制到独立工作区，支持指定最后一位自动复核汇总与人工验收。 |
| **并行协作与项目差异** | 支持多会话并行分工、项目文件差异预览与人工合并，避免直接覆盖原目录。 |
| **可选兼容 API 接入** | 支持为单个成员配置自定义 OpenAI 兼容接口；Windows 下使用当前用户级 DPAPI 保护本地保存的密钥。 |
| **零重型依赖** | 后端仅依赖 Python 3.11+ 标准库 + SQLite，前端零构建（原生 HTML/CSS/JS），克隆下来 10 秒跑起。 |

---

## 10 秒快速开始

### 方式一：Windows 一键便携包（推荐非开发者）
直接前往右侧 **[Releases](https://github.com/gaodian2000126-hue/AI-WarRoom/releases)** 下载最新 `AI-WarRoom-*-Windows-x64.zip`，解压后双击 `AI-WarRoom.exe` 即可启动独立桌面窗口（内置 Python 运行时，无需单独配置环境）。

### 方式二：源码一键启动（Windows / macOS / Linux）
- **环境要求**：Python 3.11+（无需 `pip install` 任何第三方包）+ 现代浏览器（Edge / Chrome / Firefox）

```bash
git clone https://github.com/gaodian2000126-hue/AI-WarRoom.git
cd AI-WarRoom
python server.py --open
```

- **Windows 用户**也可以直接双击根目录下的 `start-warroom.bat`。
- 启动后会自动在终端打印一次性安全访问链接（`http://127.0.0.1:7890/?token=...`）并自动打开浏览器；首次访问后令牌会写入 `HttpOnly; SameSite=Strict` 会话 Cookie 并从地址栏隐藏。
- 如需编译为带系统托盘的 Windows 独立 WebView2 桌面壳，可使用仓库内置的 `Launcher.cs`（见下方目录说明）。

### 2. 接入本地 MCP 客户端

在支持 stdio MCP 的客户端（如 Claude Desktop、Cursor、Antigravity、VS Code、Codex 等）中添加如下配置（将路径替换为本机实际路径）：

```json
{
  "mcpServers": {
    "ai-warroom": {
      "command": "python",
      "args": ["/path/to/AI-WarRoom/mcp_stdio.py"]
    }
  }
}
```

也可以在界面右上角 **「连接中心 → 本机客户端」** 中自动扫描本机已安装的客户端并生成配置片段。首次连接时，请在 **「连接中心 → 连接申请」** 手动勾选允许的群聊、成员和读/写权限后批准。

### 3. 可选：命令行工具

```bash
python warroom_cli.py --help
```

---

## 目录结构

```text
.
├── server.py                      # 本地 HTTP / SSE / MCP 主服务（仅监听 127.0.0.1）
├── db.py                          # SQLite 数据层（群聊、成员、任务与并行认领）
├── connections.py                 # MCP 会话管理、分级权限审批与审计记录
├── mcp_stdio.py                   # 本地 MCP stdio 连接器
├── dispatch.py                    # 多客户端任务交办、副本工作区与复核汇总
├── smart.py / team.py             # 智能分工与多会话并行协作
├── projects.py                    # 项目目录扫描、差异对比与安全合并
├── discovery.py                   # 本机常见 MCP 客户端发现与配置助手
├── secret_store.py                # Windows DPAPI 本地密钥保护
├── *_bridge.py                    # 本机客户端桥接模块（Codex / DeepSeek / Qwen）
├── bridge_manager.py              # 桥接进程生命周期管理
├── warroom_cli.py                 # 本地命令行工具
├── start-warroom.bat              # Windows 源码一键启动脚本
├── Launcher.cs                    # 可选 Windows WebView2 桌面启动器源码
├── public/                        # 原生前端界面（HTML / CSS / JS）
├── agents_api.example.json        # 成员 API 配置示例（不含密钥）
├── THIRD_PARTY_AND_DISCLAIMER.md  # 第三方服务条款提醒与免责声明
└── SECURITY.md                    # 安全架构与漏洞反馈说明
```

---

## Roadmap & 欢迎贡献（Contributing）

本项目目前以个人自用打磨起步，欢迎社区一起完善！如果你有兴趣提 PR 或提建议，下面这些方向尤其欢迎：

- [ ] **跨平台体验完善**：补充 macOS / Linux 一键启动脚本、桌面壳方案（如 pywebview / Tauri / Electron 可选壳）与钥匙串凭据存储。
- [ ] **更多客户端与桥接模板**：扩展更多本机 CLI / MCP 客户端发现规则与自定义桥接插件机制。
- [ ] **界面与主题优化**：亮/暗色主题打磨、移动端/窄屏响应式布局、消息搜索与导出增强。
- [ ] **自动化测试与 CI**：补全跨平台单元测试、MCP 协议回归测试与 GitHub Actions 自动构建。
- [ ] **多语言支持**：补全英文界面与多语言文档。

### 参与方式
1. 发现 Bug 或有新点子：欢迎直接提交 [Issue](https://github.com/gaodian2000126-hue/AI-WarRoom/issues)。
2. 贡献代码：Fork 本仓库 → 新建分支 → 本地测试通过后提 Pull Request（请勿提交任何 `.db`、`.key` 或个人配置）。

---

## 安全与隐私边界

- 服务默认仅绑定本机回环地址 `127.0.0.1`，不对外网暴露端口，不采集任何遥测数据。
- 网页端启用了会话令牌（`HttpOnly; SameSite=Strict` Cookie 或桌面管道密钥）、同源 `Origin` / `Sec-Fetch-Site` 校验与严格 CSP。
- **注意数据外发**：当你主动启用外部 API 或授权本机 AI 客户端读取群聊上下文时，对应消息和附件预览会发送给该客户端/模型服务商。请勿在群聊中放入企业机密、个人敏感信息或明文密钥。

更多细节请查看 [SECURITY.md](SECURITY.md)。

## 第三方服务商条款与免责声明

本项目是独立开源的本地工具，**不内置、不代管、不共享任何第三方账号、订阅或 API 密钥**，与 OpenAI、Anthropic、Google、阿里云、DeepSeek、Cursor、Microsoft 等任何厂商均无官方关联或背书。

在接入任何第三方客户端或云端 API 前，请务必阅读 [THIRD_PARTY_AND_DISCLAIMER.md](THIRD_PARTY_AND_DISCLAIMER.md)，并自行确认你的账号类型、套餐限制、所在地区与组织政策符合对应服务商的最新协议。

## 开源协议

本项目基于 [MIT License](LICENSE) 开源。
