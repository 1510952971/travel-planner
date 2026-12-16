# 项目架构与接口契约（SPEC）

- **项目名称**：`旅途 · Fluid Travel (多端协同 + AI 路书 + 摄影机位平台)`
- **项目目录**：`C:\project\travel-planner`
- **创建时间**：`2026-12-16`
- **协作规范**：Antigravity 作为 Tech Lead + QA 监督，通过 `codex-supervisor` 账本将任务拆分为 1–3 文件原子任务，串行委派本机 Codex（统一模型 `gpt-6.2-sol`，推理等级 `low`）执行，并严格执行「范围核对 + 本地实测」两阶段硬验收。

---

## 1. 目标与范围

将 `travel-planner` 从纯本地单机静态原型升级为**可离线优先、多端云端同步、多人实时协同、接入主流大模型、具备可复用城市攻略库与专业摄影机位规划能力**的完整平台，同时支持本地免配置直接运行与 Docker 一键部署。

### 核心功能范围
1. **基线修复与地图/导航融合（Scheme 1 + 3）**：
   - 默认恢复 **Leaflet + 开源底图**（免 Key 开箱即用），高德 JS API v2.0 作为国内高精度 POI 搜索可选增强；
   - 显式区分并转换 `WGS-84` 与 `GCJ-02` 坐标系；查不到精确地点时禁止写入城市中心伪坐标（标为 `unresolved` 待确认）；
   - 移除脆弱的瓦片批量抓取器（`offline-map.js`），保留轻量路线概览 + 一键跳转高德/百度/Google Maps 导航深链；
   - 修复全量 JSON 备份漏 `gearList`、重复导入 ID 冲突与 `sw.js` 离线缓存边界问题。
2. **账号与完整多人实时协同体系**：
   - 账号注册/登录（JWT + 安全密码哈希）与多端数据云端同步（含前端离线编辑队列断网暂存、联网自动回传，保留游客离线模式）；
   - 旅伴权限管理（`owner` / `editor` / `viewer`）与邀请链接机制；
   - WebSocket 实时协作状态（在线编辑成员、按行程/按日实时变更广播）；
   - 乐观锁版本控制、冲突检测合并与操作历史（`trip_revisions`）回溯恢复。
3. **主流大模型统一接入与可复用城市攻略库**：
   - 后端统一 AI 网关（`/api/ai/*`）：支持 **OpenAI/ChatGPT、Anthropic Claude、Google Gemini、DeepSeek、xAI Grok 及自定义 OpenAI 兼容 Base URL**；
   - 后端攻略网页抓取代理（`/api/guide/fetch-url`）与多源解析（链接/文本/表格/PDF/图片），提取日程、美食情报、门票预约、预算与避坑/雨天备选；
   - 支持 **KML / GPX 轨迹与收藏点互导**，以及免 Key 复制 Prompt 给网页版 ChatGPT 回填标准 JSON 的闭环；
   - **可复用城市攻略情报库**（按城市分类沉淀景点/美食/住宿/门票/避坑/雨备卡片），标注 `verified` / `unverified` 核实状态，支持跨行程复用。
4. **融入日程卡片的专业摄影点位（机位）系统**：
   - **不单独拆出独立机位库**，完全融入日程活动节点（勾选 `isPhotoSpot: true` 后展开完整机位扩展面板）；
   - 集成 **SunCalc 天文方位算法**：在地图上为机位绘制日出/日落/选定时刻的太阳与月亮方位角射线与顺逆光判断，结合月相/银河窗与 Open-Meteo 高中低云量/能见度评估火烧云与星空出片概率；
   - 支持机位站立坐标、拍摄朝向、推荐焦段/滤镜/三脚架、最佳季节、注意事项、参考图外链/附件，以及旅伴对机位的讨论、投票与「已拍/备选」标记。
5. **多端适配、天青柔光玻璃 UI 与全功能保留**：
   - **视觉系统（参考「柔光玻璃材质」图）**：全面升级为**天青柔光玻璃风（Soft-Light Glass）**——浅色采用晴空流光渐变底 + 透白磨砂玻璃卡片（`backdrop-filter` + 1px 高光描边 + 柔散投影），暗色采用深海夜幕流光底 + 曜石透光玻璃，移除刺眼霓虹洋红；
   - **Bento 仪表盘小组件**：大字号当前日/倒计时 Hero 卡（含下一站摘要条）、圆形 **SunCalc 光影表盘**（直观展示日出/日落/黄金/蓝调与太阳方位）、悬浮胶囊万能搜索条、分节柔光进度条（预算/行李）；
   - **空间布局（桌面 vs 手机）**：桌面端采用**经典双栏主从分屏**（左/中日程与功能主栏 + 右侧固定全高交互地图，顶部悬浮胶囊搜索条）；手机端（`<768px`）采用**纯底部 Tab 独立分页切换**（日程 / 地图 / 情报 / 预算装备各占全屏，稳定不重叠）；
   - **地图↔卡片联动**：悬停卡片仅高亮对应图钉（不跳动地图），点击卡片/定位按钮飞跃并弹窗，点击图钉滚动高亮卡片，切日自动 `fitBounds`，一键开关摄影机位与 SunCalc 光影射线图层；
   - 一键导出**单文件离线 HTML 路书**（断网可用，含行程、真实坐标、导航深链、预算 AA、清单、城市避坑/雨备、摄影光影与天气快照）；
   - 完整保留并云端同步多币种预算 AA、行前清单、摄影器材库/电池 Wh 合规、ICS 日历、Markdown、摄影志与 JSON 备份。

---

## 2. 技术栈与目录结构

- **后端**：Python 3.12+ / **FastAPI** + **SQLite (WAL)**（默认零配置，支持通过 `DATABASE_URL` 切换 PostgreSQL）+ WebSocket + `httpx`
- **部署**：`Dockerfile` + `docker-compose.yml`（后端托管前端静态资源 + `/data` 持久化卷）
- **前端**：零构建模块化 HTML5 / CSS3 / Vanilla JS（`js/modules/*` 渐进拆分 `app.js`）+ Leaflet + SunCalc + Service Worker PWA

```text
travel-planner/
├── index.html                  # 主入口与响应式工作台壳
├── sw.js                       # PWA 离线静态壳缓存
├── Dockerfile / docker-compose.yml
├── requirements.txt
├── backend/                    # FastAPI 服务
│   ├── main.py                 # 应用入口、静态托管与路由挂载
│   ├── config.py               # 环境变量与模型配置
│   ├── db.py                   # SQLite(WAL)/PG 数据模型与初始化
│   ├── auth.py                 # 注册/登录/JWT 鉴权
│   ├── trips_router.py         # 行程 CRUD、版本控制与操作历史
│   ├── sync_merge.py           # 乐观锁冲突检测与合并逻辑
│   ├── collab_router.py        # 邀请链接与旅伴权限管理
│   ├── ws_hub.py               # WebSocket 在线状态与实时广播
│   ├── ai_gateway.py           # 主流大模型统一适配（OpenAI/Claude/Gemini/DeepSeek/xAI/Custom）
│   ├── guide_proxy.py          # 攻略链接抓取代理与结构化校验
│   └── intel_router.py         # 可复用城市攻略情报库 CRUD
├── css/styles.css              # 桌面 + 移动端响应式样式
├── js/
│   ├── app.js                  # 主控调度（逐步瘦身）
│   ├── map.js / geo-utils.js   # Leaflet 默认底图 + 可选高德 + WGS84/GCJ02 转换 + 光影射线
│   ├── astro.js / photo-extra.js / gear.js
│   ├── guide-import.js         # 本地规则 + AI 网关 + KML/GPX 解析
│   ├── export.js               # 单文件离线 HTML 路书 / ICS / MD / JSON / 摄影志
│   └── modules/                # 新增前端领域模块
│       ├── sync-client.js      # 账号登录、离线 Outbox、WS 协同与冲突解决弹窗
│       ├── intel-ui.js         # 城市攻略情报库、AI 多模型设置与 Prompt 复制闭环
│       └── photo-spot.js       # 日程内嵌机位卡片、SunCalc 方位面板与旅伴投票/评论
└── tests/                      # pytest 后端与集成测试
```

---

## 3. 核心数据结构与接口契约

1. **Trip 核心扩展字段**：
   - `version: number`（递增版本号，用于乐观锁同步）
   - `days[].activities[]` 保持兼容原有 `{ id, time, place, note, lat, lng, isPhoto }`，新增：
     - `coordSystem?: "wgs84" | "gcj02"`、`coordStatus?: "verified" | "manual" | "unresolved"`
     - `isPhotoSpot?: boolean`（为 `true` 时使用 `photoSpot` 对象）
     - `photoSpot?: { bearingDeg, focalMm, tripod, filter, bestSeason, pitfall, refUrl, status: "planned"|"shot"|"backup", votes: string[], comments: Array<{user, text, at}> }`
     - `intelMeta?: { category, ticketInfo, costEst, avoidTip, rainBackup, verified }`
2. **REST & WebSocket 契约**：
   - `POST /api/auth/register` · `POST /api/auth/login` · `GET /api/auth/me`
   - `GET/POST /api/trips` · `GET/PUT/DELETE /api/trips/{id}`（校验 `If-Match` / `version`，冲突返回 `409` 含服务端快照与差异）
   - `GET /api/trips/{id}/revisions` · `POST /api/trips/{id}/revisions/{rev_id}/restore`
   - `POST /api/trips/{id}/invites` · `POST /api/invites/{token}/accept` · `GET/PATCH/DELETE /api/trips/{id}/members`
   - `WS /ws/trips/{trip_id}?token=<jwt>`：广播 `presence`、`trip_patched`、`spot_voted`、`revision_created`
   - `GET/POST/PATCH/DELETE /api/intel`（按 `city` / `category` / `verified` 过滤）
   - `POST /api/ai/parse-guide` · `POST /api/ai/generate-roadbook` · `POST /api/guide/fetch-url`

---

## 4. 红线约束与禁止事项

1. **严格串行与白名单**：每个原子任务只允许修改 `tasks.json` 中 `scope_files` 列出的文件，严禁顺手改无关文件。
2. **真实坐标底线**：高德/OSM 地理编码未命中时严禁写入城市中心伪坐标到缓存或活动；必须保留 `coordStatus: "unresolved"` 提示用户点选。
3. **安全与隐私**：禁止在仓库内硬编码或提交真实高德 Key / AI Key / JWT Secret；网页抓取代理必须校验 URL 协议并拒绝内网 SSRF 地址（`127.0.0.1`、`10.*`、`169.254.*`、`192.168.*` 等）。
4. **实测交付**：严禁以“口头声称正常”代替真实命令输出；所有前端 JS 改完必须通过语法检查，后端改完必须通过 `pytest` 实测。

---

## 5. 默认验收基线

- 前端语法与结构校验：`node --check <changed_js_files>`
- 后端单元测试与接口集成：`python -m pytest -q`
- 容器与服务启动冒烟：FastAPI `/api/health` 返回 `200`，Docker 镜像构建可启动（如本机 Docker Daemon 处于运行态）
