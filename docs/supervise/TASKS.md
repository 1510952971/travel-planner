# 任务进度看板（旅途 · Fluid Travel (多端协同 + AI 路书 + 摄影机位平台)）

- **更新时间**：`2026-12-16 13:51:08`
- **统计**：共 `17` 项 | ✅ passed `17` | 🚧 in_progress `0` | 🔍 review `0` | 🔁 rejected `0` | ⏳ pending `0` | ⛔ blocked `0`

| ID | 阶段 | 标题 | 状态 | 次数 | 依赖 | 允许改动范围 (`scope_files`) | 备注/驳回原因 |
| :--- | :--- | :--- | :--- | :---: | :--- | :--- | :--- |
| `T1` | `impl` | 恢复免Key默认地图与坐标纠偏及导航深链 | ✅ passed | 2 | - | `index.html`, `js/geo-utils.js`, `js/map.js` | gpt-6.2-sol 两轮只读审查意见已全部修复，node --check 与坐标系/多边形测试全部通过 |
| `T2` | `impl` | 修复SW缓存策略与攻略导入及KML/GPX解析 | ✅ passed | 1 | T1 | `sw.js`, `js/guide-import.js`, `js/export.js` | gpt-6.2-sol 复核问题已全部修清，node --check 与 GPX/KML/JSON 实测全部通过 |
| `T3` | `impl` | 清理离线瓦片弹窗并修复JSON全量备份与导航交互 | ✅ passed | 1 | T2 | `js/app.js`, `css/styles.css` | 已修复手动坐标同步、拖拽readActFromRow保留完整字段、gearList恢复合并及stay-popover裁切，node --check通过 |
| `T4` | `test` | Phase1 基线静态资源与坐标/解析逻辑自测 | ✅ passed | 1 | T3 | `tests/test_baseline.py`, `js/offline-map.js` | tests/test_baseline.py 3 passed，已清理废弃 js/offline-map.js |
| `T5` | `impl` | FastAPI后端配置与SQLite/PG多端数据库模型 | ✅ passed | 1 | T4 | `requirements.txt`, `backend/__init__.py`, `backend/config.py`, `backend/db.py` | requirements.txt 与 backend/config.py、backend/db.py 完成并验证建表通过 |
| `T6` | `impl` | FastAPI主入口与账号JWT鉴权接口 | ✅ passed | 1 | T5 | `backend/auth.py`, `backend/main.py` | FastAPI入口、StaticFiles、PBKDF2+JWT注册登录与/api/health通过TestClient实测 |
| `T7` | `impl` | 主流大模型统一AI网关与攻略抓取代理解析 | ✅ passed | 1 | T6 | `backend/ai_gateway.py`, `backend/guide_proxy.py`, `backend/main.py` | 6大主流AI协议适配(含多模态识图)、SSRF内网拦截与路书JSON清洗实测通过 |
| `T8` | `impl` | Docker与Docker Compose多端一键部署配置 | ✅ passed | 1 | T7 | `Dockerfile`, `docker-compose.yml`, `.dockerignore` | Dockerfile、docker-compose.yml、.dockerignore 配置完成并通过 docker compose config -q |
| `T9` | `impl` | 行程云端CRUD、乐观锁冲突合并与操作历史回溯 | ✅ passed | 1 | T6 | `backend/sync_merge.py`, `backend/trips_router.py`, `backend/main.py` | 3方自动合并、409同节点冲突返回、历史版本与一键回滚通过TestClient实测 |
| `T10` | `impl` | 旅伴权限管理、邀请链接与WebSocket实时协同 | ✅ passed | 1 | T9 | `backend/collab_router.py`, `backend/ws_hub.py`, `backend/main.py` | 邀请链接、角色权限与WebSocket实时状态广播通过TestClient实测 |
| `T11` | `impl` | 可复用城市攻略情报库API（含核实状态） | ✅ passed | 1 | T6 | `backend/intel_router.py`, `backend/main.py` | 可复用城市攻略情报库API与路由挂载完成 |
| `T12` | `test` | 后端认证、协同合并、WebSocket、AI与情报库全套测试 | ✅ passed | 1 | T7, T10, T11 | `tests/test_auth_trips.py`, `tests/test_collab_ws.py`, `tests/test_ai_intel.py` | Phase2/3后端全套pytest 6 passed，同时修复Clash Fake-IP对官方AI域名DNS误拦问题 |
| `T13` | `impl` | SunCalc太阳/月亮方位角引擎与火烧云/星空评估升级 | ✅ passed | 1 | T4 | `js/astro.js`, `js/photo-extra.js` | SunCalc 太阳/月亮方位角高度角、顺逆光判断与火烧云/星空评分通过 Node 实测 |
| `T14` | `impl` | 日程内嵌摄影机位卡片与地图SunCalc光影方位射线 | ✅ passed | 1 | T13 | `js/modules/photo-spot.js`, `js/map.js`, `css/styles.css` | 日程内嵌摄影机位面板与地图SunCalc光影射线、悬停高亮/点击定位通过Node校验 |
| `T15` | `impl` | 前端协同同步客户端、多模型AI设置与城市攻略库UI | ✅ passed | 1 | T12, T14 | `js/modules/sync-client.js`, `js/modules/intel-ui.js`, `js/app.js` | sync-client.js、intel-ui.js 与 app.js 协同/情报库/摄影联动接线通过 node --check |
| `T16` | `impl` | 天青柔光玻璃UI升级、Bento小组件、双端布局与单文件离线路书 | ✅ passed | 1 | T15 | `index.html`, `css/styles.css`, `js/export.js` | 天青柔光玻璃UI、Bento小组件、双栏/手机纯底部Tab布局与单文件离线路书通过实测 |
| `T17` | `release` | 全链路端到端验证与文档及GitHub同步准备 | ✅ passed | 1 | T16 | `tests/test_e2e_smoke.py`, `README.md`, `docs/需求实现对照表.md` | gpt-6.2-sol终审建议的4项问题已全部修清，python -m pytest -q 全量11项测试100%通过 |
