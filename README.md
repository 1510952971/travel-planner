# 旅途 · Fluid Travel

> **项目代号 / 仓库名：`travel-planner`**  
> **本机路径：`C:\project\travel-planner`**  
> 多端协同旅行规划、AI 路书与摄影机位平台。请勿与同目录下其它项目混用仓库或推送脚本。

多城环线 · 双栏分屏 / 手机底栏 · 免 Key 开源地图 + 可选高德增强 · 多人实时协同 · 主流大模型路书 · SunCalc 摄影机位。

---

## 快速启动

### 1. Docker 一键部署（推荐多端协同）

```bash
docker compose up -d --build
```

访问 **http://127.0.0.1:8765**（数据持久化在 `travel_data` 卷 `/app/data`；如需 PostgreSQL 可附加 `--profile postgres` 并配置 `DATABASE_URL`）。

### 2. 本地直接运行（Python 3.12+ / FastAPI）

```bash
pip install -r requirements.txt
uvicorn backend.main:app --host 0.0.0.0 --port 8765
```

- **纯静态游客模式**：直接双击 **`start.bat`**（或静态托管）即可使用本地行程、在线开源地图与导出功能（断网查看可使用导出的**单文件离线 HTML 路书**；Service Worker 仅缓存本地应用壳，在线底图瓦片仍需联网）；
- **云端多端协同**：启动 FastAPI 后在界面右上角点 **「☁️ 协同/同步」** 注册账号，支持离线编辑队列回传、WebSocket 实时协作与历史版本回滚。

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

---

## 项目边界与文档索引

- **[docs/项目身份与GitHub换机说明.md](docs/项目身份与GitHub换机说明.md)**：路径隔离与 GitHub 推送规范
- **[SPEC.md](SPEC.md)**：系统架构、接口契约与红线约束
- **[docs/UI设计系统-Fluid-Minimalism.md](docs/UI设计系统-Fluid-Minimalism.md)**：天青柔光玻璃视觉规范
- **[docs/需求实现对照表.md](docs/需求实现对照表.md)**：功能落地状态核对
