# 旅途 · Fluid Travel

> **项目代号 / 仓库名：`travel-planner`**  
> **本机路径：`C:\project\travel-planner`**  
> 多端协同旅行规划、AI 路书与摄影机位平台。请勿与同目录下其它项目混用仓库或推送脚本。

多城环线 · 双栏分屏 / 手机底栏 · 免 Key 开源地图 + 可选高德增强 · 多人实时协同 · 主流大模型路书 · SunCalc 摄影机位。

---

## 开发与日常使用目录一览

| 场景 | 该用哪个文件 / 目录 | 说明 |
|---|---|---|
| **直接用 PC 版（秒开）** | `release/` 或 **`start.bat`** | `FluidTravel_2.0.0_x64-setup.exe`（安装版）/ `fluid-travel.exe`（免安装单文件） |
| **改前端界面与功能** | `index.html`、`css/`、`js/` | **唯一前端源码**，PC/Web/Android 三端共用 |
| **日常本地调试（热预览）** | **`scripts\start-web.bat`** 或 `npm run tauri:dev` | 浏览器调试用 `start-web.bat`；原生窗口调试用 `tauri:dev` |
| **重编 PC 安装包** | **`scripts\build-pc.bat`**（或 `npm run tauri:build`） | 编译 Tauri 并自动将安装包复制到 `release/` |
| **改后端 / 同步接口** | `backend/` | FastAPI + SQLite/PostgreSQL + WebSocket |
| **同步手机端 Android** | **`scripts\sync-mobile.bat`** → `android/` | 自动把 `index.html`/`css/`/`js/` 打包进 `www/` 并同步 Capacitor |
| **NAS / 服务器部署** | `docker-compose.nas.yml` / **`scripts\start-docker.bat`** | Docker 一键起后端与多端同步主节点 |

---

## 快速启动（PC 桌面软件 / 网页 / Docker）

### 1. Windows PC 桌面端软件（Tauri 2.x 原生版）

- **成品统一位置 `release/`**（已从旧版 Python PyInstaller 升级为原生 Rust + WebView2）：
  - **`release\FluidTravel_2.0.0_x64-setup.exe`**（2.19 MB，标准 Windows 安装向导，安装后带桌面/开始菜单快捷方式）
  - **`release\FluidTravel_2.0.0_x64_en-US.msi`**（3.11 MB，MSI 安装包）
  - **`release\fluid-travel.exe`**（8.65 MB，免安装单文件版）
- **重新编译 PC 安装包**：双击 **`scripts\build-pc.bat`**（会自动编译 Tauri 并汇总到 `release\`；若直接运行 `npm run tauri:build`，产物位于 `src-tauri\target\release\`）。
- **轻量 Python 开发备选**：`desktop/app_desktop.py` 保留作无 Rust 环境下的快速开发预览。

### 2. 网页端 / PWA 手机桌面安装版（iOS & Android 通用）

- 双击 **`scripts\start-web.bat`**（或 `start.bat --web`），会自动启动 FastAPI 服务并显示**本机地址**与**局域网手机访问地址**。
- 已完整配置 `manifest.webmanifest`、自适应图标与 `sw.js` 离线缓存：手机 Chrome/Safari 打开即可点击顶栏 **「安装」** 或 **「添加到主屏幕」**，全屏独立运行、断网可看。
- 支持**离线优先 + 一键切换连接后端**：点击 **「☁️ 离线/同步」** 可随时在「纯离线单机」与「连接后端服务（自定义 IP/域名）」之间切换并测速。

### 3. 手机端 Android APK（Capacitor 原生壳 + 云端自动打包）

- 项目已集成 `capacitor.config.json` 与 `android/` 原生工程（配置有局域网 HTTP 白名单与定位权限）。
- **免本机装 Android Studio 自动出 APK**：
  - 由于 GitHub 默认 OAuth Token 未带 `workflow` 权限，工作流模板已放在 **[docs/ci/android-apk.yml](docs/ci/android-apk.yml)**。
  - **激活方式（二选一）**：
    1. 在本机执行 `gh auth refresh -h github.com -s workflow` 授权后，将 `docs/ci/android-apk.yml` 移回 `.github/workflows/android-apk.yml` 并 `git push`；
    2. 或直接在 GitHub 仓库网页端点击 **Add file → Create new file**，路径填 `.github/workflows/android-apk.yml` 并粘贴模板内容提交。
  - 启用后，在仓库 **Actions → `Build Android APK` → Run workflow** 点击运行，即可在 Artifacts 直接下载 **`FluidTravel-android-debug.apk`**（如配置了 `ANDROID_KEYSTORE_BASE64` 等 Secrets 还会生成正式签名版 `FluidTravel-android-release.apk`）。
- 若本机已安装 JDK 21 与 Android SDK，也可执行 `scripts\sync-mobile.bat` 同步静态包后进入 `android/` 编译。

### 4. Docker 部署（服务器长期运行）

双击 **`scripts\start-docker.bat`** 或执行：

```bash
docker compose up -d --build
```

访问 **http://127.0.0.1:8765**（数据持久化在 `travel_data` 卷 `/app/data`；如需 PostgreSQL 可附加 `--profile postgres` 并配置 `DATABASE_URL`）。

---

## 核心能力与架构

| 模块 | 说明 |
|---|---|
| **天青柔光玻璃 UI** | 晴空流光 / 深海夜幕双主题，Bento 日历/SunCalc 表盘/滑块小组件，桌面左日程右地图分屏，手机端（`<768px`）纯底部 Tab 分页 |
| **地图与坐标纠偏** | 默认 **Leaflet + OSM/Carto/GeoQ** 免 Key 可用，可选配置高德 Key 增强国内 POI；内置 `WGS-84 ↔ GCJ-02` 转换，拒绝伪坐标兜底；支持高德/百度/Google 一键导航深链与 **GPX/KML** 互导 |
| **多端协同与版本** | FastAPI + SQLite (WAL) / PostgreSQL、JWT 鉴权、邀请码与 `owner`/`editor`/`viewer` 权限、WebSocket 实时状态、3 方冲突合并与 `trip_revisions` 回滚 |
| **主流大模型与攻略库** | 后端统一网关支持 OpenAI/ChatGPT、Anthropic Claude、Google Gemini、DeepSeek、xAI Grok 与自定义中转；支持免 Key 复制 Prompt 给网页版 ChatGPT 回填；可复用城市攻略情报库（`verified`/`unverified`） |
| **摄影点位（融入日程）** | 日程卡片一键切换为摄影点：地图绘制日出/日落/选定时刻太阳与拍摄朝向射线，卡片内展示太阳/月亮方位、月相、Open-Meteo 云量火烧云/星空评分、焦段/脚架/滤镜、旅伴投票评论 |
| **多格式导出** | **单文件离线 HTML 路书**（手机断网可查并带导航深链与勾选持久化）、JSON 全量备份（含器材库）、Markdown、摄影志、ICS 系统日历、GPX、KML |

---

## 测试与验证（需 Python 3.12+ 与 Node.js 18+）

```bash
python -m pytest -q
```

浏览器回归测试覆盖 360 至 1440 像素的 11 种视口，检查行程解析、站点编辑、地图分页和记账。未安装 Playwright 时会跳过此项。运行方式如下。

```bash
python -m pip install playwright
python -m playwright install chromium
python -m pytest -q tests/test_workspace_ui.py
```

Windows 已安装 Edge 时可省略 Chromium 安装步骤，在 PowerShell 设置 `$env:TRAVEL_BROWSER_CHANNEL="msedge"` 后运行测试。

---

## 项目边界与文档索引

- [旅途多端界面审查与优化建议（Word）](docs/旅途多端界面审查与优化建议.docx)

- **[docs/项目身份与GitHub换机说明.md](docs/项目身份与GitHub换机说明.md)**：路径隔离与 GitHub 推送规范
- **[docs/supervise/SPEC.md](docs/supervise/SPEC.md)**：系统架构、接口契约与红线约束
- **[docs/supervise/TASKS.md](docs/supervise/TASKS.md)**：监督任务看板与验收记录
- **[docs/UI设计系统-Fluid-Minimalism.md](docs/UI设计系统-Fluid-Minimalism.md)**：天青柔光玻璃视觉规范
- **[docs/需求实现对照表.md](docs/需求实现对照表.md)**：功能落地状态核对
