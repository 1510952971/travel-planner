# Antigravity Codex MCP 插件跨设备安装指南

本说明用于在**新电脑（Windows / macOS / Linux）**上安装并配置 `antigravity-codex-mcp` 插件，以获得与当前环境一致的：
- **Codex Monitor** 左侧全局监控大盘（任务耗时、Token 统计、模型路由、OpenAI 官方 5 小时 / 周额度）
- **Codex Status** 右侧实时监控边栏（7 态粒子球、执行步骤时间线）
- **Antigravity + Codex 协同编排规则**（自动调用本地 Codex 进行代码审查与开发）

开源仓库地址：<https://github.com/poliucode/antigravity-codex-mcp>

---

## 一、前置条件

1. **Python 3.11+**（推荐 Python 3.12 / 3.13 / 3.14；插件**零第三方依赖**，无需 `pip install`）。
2. **OpenAI 官方 Codex**：在本机安装并登录 Codex（桌面版或 CLI 均可），在终端确认以下命令可用：
   ```powershell
   codex --version
   codex login status
   ```
3. **Google Antigravity**：已安装并登录。

---

## 二、克隆插件仓库并自检

推荐将仓库克隆到用户目录的 `.gemini/antigravity-codex-mcp`：

### Windows（PowerShell）
```powershell
git clone https://github.com/poliucode/antigravity-codex-mcp.git "$env:USERPROFILE\.gemini\antigravity-codex-mcp"
cd "$env:USERPROFILE\.gemini\antigravity-codex-mcp"
python run_server.py --doctor
```

### macOS / Linux
```bash
git clone https://github.com/poliucode/antigravity-codex-mcp.git ~/.gemini/antigravity-codex-mcp
cd ~/.gemini/antigravity-codex-mcp
python3 run_server.py --doctor
```

> 当 `--doctor` 输出全绿通过时，表示 Python 与官方 `codex app-server --stdio` 协议接口均已就绪。

---

## 三、配置 Antigravity MCP 服务

打开或新建全局 MCP 配置文件：
- **Windows**：`%USERPROFILE%\.gemini\config\mcp_config.json`
- **macOS / Linux**：`~/.gemini/config/mcp_config.json`

在 `"mcpServers"` 中加入 `"codex"`（将 `command` 和 `args` 里的路径替换为新设备上的实际路径）：

```json
{
  "mcpServers": {
    "codex": {
      "command": "python",
      "args": [
        "C:/Users/你的用户名/.gemini/antigravity-codex-mcp/run_server.py"
      ],
      "enabled": true,
      "tools": {
        "codex_list_models": { "approval_mode": "approve" },
        "codex_ask": { "approval_mode": "approve" },
        "codex_run_task": { "approval_mode": "approve" },
        "codex_start_task": { "approval_mode": "approve" },
        "codex_task_status": { "approval_mode": "approve" },
        "codex_cancel_task": { "approval_mode": "approve" },
        "codex_manage_threads": { "approval_mode": "approve" },
        "codex_open_monitor": { "approval_mode": "approve" },
        "codex_open_status": { "approval_mode": "approve" },
        "codex_get_telemetry": { "approval_mode": "approve" },
        "codex_clear_telemetry": { "approval_mode": "approve" },
        "codex_app_health": { "approval_mode": "approve" },
        "codex_app_quota": { "approval_mode": "approve" },
        "codex_app_providers": { "approval_mode": "approve" },
        "codex_app_settings": { "approval_mode": "approve" },
        "codex_app_models": { "approval_mode": "approve" },
        "codex_app_threads": { "approval_mode": "approve" }
      }
    }
  }
}
```

> **Windows 提示**：建议将 `"command"` 填为 `python.exe` 的完整路径（可在 PowerShell 运行 `where.exe python` 获取），避免 GUI 启动时环境变量未命中。

---

## 四、安装编排 Rule 与 Skill（推荐）

将仓库 `examples/` 中的规则与 Skill 模板复制到 Antigravity 全局配置目录 `~/.gemini/config/`：

### Windows 一键复制（PowerShell）
```powershell
$src = "$env:USERPROFILE\.gemini\antigravity-codex-mcp\examples"
$dst = "$env:USERPROFILE\.gemini\config"
New-Item -ItemType Directory -Force -Path "$dst\rules", "$dst\skills\codex-orchestration", "$dst\skills\codex-supervisor" | Out-Null
Copy-Item "$src\rules\codex-orchestrator.md" "$dst\rules\codex-orchestrator.md" -Force
Copy-Item "$src\skills\codex-orchestration\SKILL.md" "$dst\skills\codex-orchestration\SKILL.md" -Force
if (Test-Path "$src\skills\codex-supervisor\SKILL.md") {
  Copy-Item "$src\skills\codex-supervisor\SKILL.md" "$dst\skills\codex-supervisor\SKILL.md" -Force
}
```

### macOS / Linux 一键复制
```bash
SRC="$HOME/.gemini/antigravity-codex-mcp/examples"
DST="$HOME/.gemini/config"
mkdir -p "$DST/rules" "$DST/skills/codex-orchestration" "$DST/skills/codex-supervisor"
cp "$SRC/rules/codex-orchestrator.md" "$DST/rules/codex-orchestrator.md"
cp "$SRC/skills/codex-orchestration/SKILL.md" "$DST/skills/codex-orchestration/SKILL.md"
[ -f "$SRC/skills/codex-supervisor/SKILL.md" ] && cp "$SRC/skills/codex-supervisor/SKILL.md" "$DST/skills/codex-supervisor/SKILL.md"
```

---

## 五、生效与验证

1. 完全重启 **Google Antigravity**（或在 Plugins / MCP 设置中刷新 MCP Servers）。
2. 在 Antigravity 左侧栏点击 **`Codex Monitor`**，确认能看到本机模型列表与官方额度卡片。
3. 在对话中提出需求（例如「使用 Codex 审查代码」），右侧会自动弹出 **`Codex Status`** 监控面板。

---

## 六、常见问题

- **提示 `tool codex_* is not enabled for server codex`**：检查 `mcp_config.json` 中 `"enabled": true` 以及 `"tools"` 列表是否完整，保存后重启 Antigravity。
- **提示找不到 `codex` 可执行文件**：先在系统终端执行 `codex --version` 确认官方 Codex 已安装并加入 `PATH`，随后重新运行 `python run_server.py --doctor` 排查。
- **插件后续更新**：进入 `~/.gemini/antigravity-codex-mcp` 执行 `git pull`，重启 Antigravity 即可。
