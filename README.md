# AI-WarRoom（本地多 AI 协作室）

> Local-first multi-AI group chat, MCP collaboration hub, and task dispatch workbench.  
> 纯本地运行的多 AI 群聊、MCP 协作中心与任务交办工作台。

## 核心特性

- **纯本地优先**：后端基于 Python 标准库 + SQLite（仅监听 `127.0.0.1`），前端为原生 HTML/CSS/JS，零云端中转服务器。
- **精细化 MCP 授权**：通过 `mcp_stdio.py` 接入支持 MCP 的本机 AI 客户端，按「房间 + 成员 + 读/写权限」逐项人工审批，支持随时撤销。
- **多端协作与交办**：支持群聊讨论、成员管理、任务工作台、并行协作认领，以及面向本机已安装 CLI 客户端（Codex CLI、DeepSeek Harness、Qwen CLI 等）的副本隔离交办与复核汇总。
- **可选 API 兼容接入**：支持为单个成员配置自定义 OpenAI 兼容端点；Windows 环境下使用当前用户级 DPAPI 加密本地保存的密钥。
- **可选 Windows 桌面壳**：提供 `Launcher.cs`（基于系统 WebView2）与系统托盘入口，也可直接通过浏览器访问。

## 快速开始（源码运行）

### 环境要求
- Python 3.11+（仅依赖标准库）
- 可选：Windows 10/11 + Edge WebView2（如需编译独立桌面壳 `Launcher.cs`）

### 1. 启动本地桌面端（推荐）

出于安全设计，`server.py` 默认要求由桌面壳 `Launcher.cs` 通过管道传入一次性会话密钥（`WARROOM_LAUNCH_PIPE=1` + `X-WarRoom-Desktop`），拒绝未授权的外部网页或跨站脚本访问本机界面。

在 Windows 上可使用 .NET Framework 自带 `csc.exe` 配合 Microsoft.Web.WebView2 DLL 编译 `Launcher.cs` 为 `AI-WarRoom.exe` 后启动；若用于本地开发调试，也可在启动 `server.py` 时设置 `WARROOM_LAUNCH_PIPE=1` 并通过标准输入传入 64 位十六进制会话密钥。

> 如需使用示例 API 配置模板，请参考 `agents_api.example.json`（实际配置会在连接中心或群成员设置中本地保存，切勿将含密钥的文件提交到 Git）。

### 2. 接入本地 MCP 客户端

在支持 stdio MCP 的客户端中配置如下条目（将路径替换为本机实际路径）：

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

首次连接时，请在 AI-WarRoom 界面的「连接中心 → 连接申请」中手动勾选允许访问的群聊、成员与权限后批准。

### 3. 可选：命令行工具

```bash
python warroom_cli.py --help
```

## 目录结构

```text
.
├── server.py                 # 本地 HTTP/SSE/MCP 主服务
├── db.py                     # SQLite 存储与任务/消息模型
├── connections.py            # MCP 会话管理、权限审批与安全审计
├── mcp_stdio.py              # 本地 MCP stdio 连接器
├── dispatch.py               # 任务交办与副本工作区调度
├── smart.py / team.py        # 智能分工与多会话并行协作
├── projects.py               # 项目文件扫描、差异与安全合并
├── discovery.py              # 本机常见 MCP 客户端发现与配置助手
├── secret_store.py           # Windows DPAPI 本地密钥保护
├── *_bridge.py               # 本机客户端桥接模块（Codex / DeepSeek / Qwen）
├── bridge_manager.py         # 桥接生命周期管理
├── warroom_cli.py            # 本地 CLI 工具
├── Launcher.cs               # 可选 Windows WebView2 桌面启动器源码
├── public/                   # 原生前端界面（HTML / CSS / JS）
├── agents_api.example.json   # 成员 API 配置示例（不含密钥）
├── THIRD_PARTY_AND_DISCLAIMER.md  # 第三方服务条款提醒与免责声明
└── SECURITY.md               # 安全架构与漏洞反馈说明
```

## 安全与隐私边界

- 服务仅绑定本机回环地址 `127.0.0.1`，不对外网暴露端口。
- 所有聊天记录、任务与本地配置仅保存在用户本机，项目本身不采集任何遥测或对话内容。
- **注意数据外发**：当你主动启用某个外部 API 或允许本机 AI 客户端读取群聊上下文时，对应群消息和附件预览会发送给该客户端/模型服务商。请勿在测试群中放入企业机密、个人敏感信息或 API 密钥。

更多安全细节请阅读 [SECURITY.md](SECURITY.md)。

## 第三方服务商条款与免责声明

本项目是独立开源的本地工具，**不内置、不代管、不共享任何第三方账号、订阅或 API 密钥**，与 OpenAI、Anthropic、Google、阿里云、DeepSeek、Cursor、Microsoft 等任何厂商均无官方关联或背书。

在接入任何第三方客户端或云端 API 前，请务必阅读 [THIRD_PARTY_AND_DISCLAIMER.md](THIRD_PARTY_AND_DISCLAIMER.md)，并自行确认你的账号类型、套餐限制、所在地区与组织政策符合对应服务商的最新协议。

## 开源协议

本项目基于 [MIT License](LICENSE) 开源。
