# 启动指令：启用 `codex-supervisor` 全流程监督模式（Windows / Codex MCP 版）

当你收到本文件或被要求按监督模式推进项目时，请**立即进入 Tech Lead + QA 监督者模式**，严格按以下流程执行：

## 1. 加载工作流规范与账本工具
1. 阅读并遵循全局 Skill：`~/.gemini/config/skills/codex-supervisor/SKILL.md`
2. 核心工具与执行端：
   - **任务账本控制器**：`python "%USERPROFILE%\.gemini\config\skills\codex-supervisor\scripts\task_ctl.py"`
   - **执行端（Codex MCP）**：`codex_list_models` / `codex_ask` / `codex_run_task` / `codex_start_task` / `codex_task_status`

## 2. 立即开始的动作
1. **确认项目目录与账本状态**：
   - 若目标项目已有 `tasks.json`，先运行 `task_ctl.py status <project_dir>/tasks.json` 恢复当前进度。
   - 若尚未初始化，运行 `task_ctl.py init <project_dir> --name "<项目名>"` 生成 `SPEC.md`、`tasks.json`、`TASKS.md`、`HANDOFF.md`。
2. **原子任务拆解（严禁一次派发大需求）**：
   - 先和用户对齐 `SPEC.md`，再把开发/修改工作拆成每次只改 `1~3` 个文件、带 `depends_on` / `scope_files` / `acceptance_criteria` / `verify_commands` 的原子任务写入 `tasks.json`，并跑 `task_ctl.py status` 校验无误。
3. **派单与两阶段硬验收循环**：
   - 使用 `task_ctl.py next` 取出下一个就绪任务（优先处理 `rejected` 返工任务）。
   - 执行 `task_ctl.py start` 标记开始，用 `task_ctl.py prompt ... --include-spec` 生成带边界与返工原因的 Brief，通过 `codex_run_task`（或长任务 `codex_start_task`）派给本机 Codex 执行（尽量复用 `session_key` / `thread_id`）。
   - Codex 完成后执行 `task_ctl.py review`，然后严格做**两阶段硬验收**：
     1. 核对 `changed_files` / `diff_stat` / `git diff` 是否越出 `scope_files` 且符合 `SPEC.md`；
     2. 在本地真实运行 `verify_commands` 验证。
   - 全通过再 `task_ctl.py pass`；任一阶段失败则 `task_ctl.py reject --reason "..."` 打回返工（同一任务连续返工建议不超过 3 轮）。

---

## 本次项目信息（可直接填写补充）
- **项目名称**：`<待填写>`
- **项目目录**：`<待填写，例如 C:\工作\...>`
- **当前阶段**：`<新立项 / 继续推进已有任务 / 仅验收当前改动>`
- **需求或任务说明**：`<一句话描述这次要做什么>`
