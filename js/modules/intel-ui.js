/**
 * 城市攻略情报库 + 主流大模型设置 + 免 Key ChatGPT Prompt 闭环
 */
(function (global) {
  "use strict";

  const LOCAL_INTEL_KEY = "travel_city_intel_local_v1";
  const CAT_LABELS = {
    spot: "📍 景点/机位",
    food: "🍜 美食情报",
    stay: "🏨 住宿",
    ticket: "🎫 门票预约",
    avoid: "⚠️ 避坑指南",
    rain_backup: "🌧️ 雨天备选",
  };

  function loadLocalCards() {
    try {
      const k = (global.TravelLocalStore && global.TravelLocalStore.getActiveIntelKey()) || LOCAL_INTEL_KEY;
      return JSON.parse(localStorage.getItem(k) || "[]");
    } catch (_) {
      return [];
    }
  }

  function saveLocalCards(cards) {
    try {
      const k = (global.TravelLocalStore && global.TravelLocalStore.getActiveIntelKey()) || LOCAL_INTEL_KEY;
      localStorage.setItem(k, JSON.stringify(cards || []));
    } catch (_) {}
  }

  async function fetchCards(filters) {
    filters = filters || {};
    const sync = global.TravelSyncClient;
    if (sync && sync.isLoggedIn && sync.isLoggedIn() && navigator.onLine) {
      const qs = new URLSearchParams();
      if (filters.city) qs.set("city", filters.city);
      if (filters.category) qs.set("category", filters.category);
      if (filters.verification_status) qs.set("verification_status", filters.verification_status);
      if (filters.q) qs.set("q", filters.q);
      const res = await sync.apiFetch("/api/intel?" + qs.toString(), { method: "GET" });
      if (res.ok && res.data && Array.isArray(res.data.cards)) {
        return res.data.cards;
      }
    }
    return loadLocalCards().filter((c) => {
      if (filters.city && !(c.city || "").toLowerCase().includes(filters.city.toLowerCase())) return false;
      if (filters.category && c.category !== filters.category) return false;
      if (filters.verification_status && c.verification_status !== filters.verification_status) return false;
      if (filters.q) {
        const hay = `${c.title || ""} ${JSON.stringify(c.content || {})}`.toLowerCase();
        if (!hay.includes(filters.q.toLowerCase())) return false;
      }
      return true;
    });
  }

  async function createCard(payload) {
    const sync = global.TravelSyncClient;
    if (sync && sync.isLoggedIn && sync.isLoggedIn() && navigator.onLine) {
      let res = await sync.apiFetch("/api/intel", {
        method: "POST",
        body: JSON.stringify(payload),
      });
      // If source_trip_id is local-only (not yet uploaded), save as user's own cloud intel card
      if (!res.ok && (res.status === 403 || res.status === 404) && payload.source_trip_id) {
        res = await sync.apiFetch("/api/intel", {
          method: "POST",
          body: JSON.stringify(Object.assign({}, payload, { source_trip_id: null })),
        });
      }
      if (res.ok && res.data && res.data.card) return res.data.card;
      if (!res.ok) throw new Error((res.data && res.data.detail) || "保存云端情报失败");
    }
    const list = loadLocalCards();
    const card = Object.assign(
      {
        id: "ic_local_" + Date.now().toString(36),
        verification_status: "unverified",
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      },
      payload
    );
    list.unshift(card);
    saveLocalCards(list);
    return card;
  }

  async function toggleVerified(card) {
    const nextStatus = card.verification_status === "verified" ? "unverified" : "verified";
    const sync = global.TravelSyncClient;
    if (sync && sync.isLoggedIn && sync.isLoggedIn() && navigator.onLine && !String(card.id).startsWith("ic_local_")) {
      const res = await sync.apiFetch(`/api/intel/${encodeURIComponent(card.id)}`, {
        method: "PATCH",
        body: JSON.stringify({ verification_status: nextStatus }),
      });
      if (res.ok && res.data && res.data.card) return res.data.card;
    }
    const list = loadLocalCards();
    const hit = list.find((x) => x.id === card.id);
    if (hit) {
      hit.verification_status = nextStatus;
      hit.updated_at = new Date().toISOString();
      saveLocalCards(list);
    }
    card.verification_status = nextStatus;
    return card;
  }

  function ensureModal(id, titleText) {
    let mask = document.getElementById(id);
    if (!mask) {
      mask = document.createElement("div");
      mask.id = id;
      mask.className = "modal-mask hidden";
      mask.innerHTML = `<div class="modal modal-wide" role="dialog"><div class="modal-head-row"><h2>${titleText}</h2><button type="button" class="btn btn-ghost btn-sm modal-x">关闭</button></div><div class="modal-body-slot"></div></div>`;
      document.body.appendChild(mask);
      mask.querySelector(".modal-x").addEventListener("click", () => mask.classList.add("hidden"));
      mask.addEventListener("click", (e) => {
        if (e.target === mask) mask.classList.add("hidden");
      });
    }
    return mask;
  }

  async function openIntelPanel(trip, hooks) {
    hooks = hooks || {};
    const mask = ensureModal("city-intel-mask", "可复用城市攻略情报库");
    const slot = mask.querySelector(".modal-body-slot");
    const defaultCity =
      (trip && trip.destinations && trip.destinations[0]) ||
      (trip && trip.destination) ||
      "";
    slot.innerHTML =
      `<div class="intel-toolbar">` +
      `<input id="intel-filter-city" placeholder="城市筛选（如 杭州 / 京都）" value="${defaultCity.replace(/"/g, "&quot;")}" />` +
      `<select id="intel-filter-cat"><option value="">全部分类</option>${Object.keys(CAT_LABELS)
        .map((k) => `<option value="${k}">${CAT_LABELS[k]}</option>`)
        .join("")}</select>` +
      `<select id="intel-filter-ver"><option value="">全部核实态</option><option value="verified">✅ 已核实</option><option value="unverified">⏳ 待确认</option></select>` +
      `<button type="button" class="btn btn-ghost btn-sm" id="intel-refresh">查询</button>` +
      `</div>` +
      `<div class="intel-add-row">` +
      `<input id="intel-new-city" placeholder="城市" value="${defaultCity.replace(/"/g, "&quot;")}" />` +
      `<select id="intel-new-cat">${Object.keys(CAT_LABELS)
        .map((k) => `<option value="${k}">${CAT_LABELS[k]}</option>`)
        .join("")}</select>` +
      `<input id="intel-new-title" placeholder="标题（如 某店/门票预约/雨天备选）" />` +
      `<input id="intel-new-tip" placeholder="避坑/预约/人均详情" />` +
      `<button type="button" class="btn btn-primary btn-sm" id="intel-add-btn">＋ 沉淀入库</button>` +
      `<button type="button" class="btn btn-ghost btn-sm" id="intel-promote-trip-btn">📌 一键沉淀当前行程景点</button>` +
      `</div>` +
      `<div id="intel-cards-list" class="intel-cards-list">加载中…</div>`;
    mask.classList.remove("hidden");

    const renderList = async () => {
      const cards = await fetchCards({
        city: slot.querySelector("#intel-filter-city").value.trim(),
        category: slot.querySelector("#intel-filter-cat").value,
        verification_status: slot.querySelector("#intel-filter-ver").value,
      });
      const box = slot.querySelector("#intel-cards-list");
      if (!cards.length) {
        box.innerHTML = "<p class='hint-text'>暂无匹配情报卡，可在上方新建或从日程活动一键沉淀。</p>";
        return;
      }
      box.innerHTML = "";
      cards.forEach((c) => {
        const el = document.createElement("div");
        el.className = "intel-card";
        const content = c.content || {};
        const metaTxt = [content.ticketInfo, content.costEst, content.avoidTip, content.rainBackup, content.note]
          .filter(Boolean)
          .join(" · ");
        el.innerHTML =
          `<div class="intel-card-head">` +
          `<span class="badge">${CAT_LABELS[c.category] || c.category}</span>` +
          `<strong>${c.city} · ${c.title}</strong>` +
          `<button type="button" class="btn btn-ghost btn-sm intel-ver-btn">${c.verification_status === "verified" ? "✅ 已核实" : "⏳ 待确认"}</button>` +
          `<button type="button" class="btn btn-primary btn-sm intel-insert-btn">插入当日</button>` +
          `</div>` +
          (metaTxt ? `<p class="intel-card-meta">${metaTxt}</p>` : "");
        el.querySelector(".intel-ver-btn").onclick = async () => {
          await toggleVerified(c);
          renderList();
        };
        el.querySelector(".intel-insert-btn").onclick = () => {
          if (hooks.onInsertToTrip) hooks.onInsertToTrip(c);
          mask.classList.add("hidden");
        };
        box.appendChild(el);
      });
    };

    slot.querySelector("#intel-refresh").onclick = renderList;
    slot.querySelector("#intel-add-btn").onclick = async () => {
      const city = slot.querySelector("#intel-new-city").value.trim();
      const category = slot.querySelector("#intel-new-cat").value;
      const title = slot.querySelector("#intel-new-title").value.trim();
      const tip = slot.querySelector("#intel-new-tip").value.trim();
      if (!city || !title) {
        hooks.toast && hooks.toast("请填写城市和情报标题");
        return;
      }
      try {
        await createCard({
          city,
          category,
          title,
          content: { avoidTip: tip, note: tip },
          verification_status: "unverified",
          source_trip_id: trip && trip.id ? trip.id : null,
        });
        slot.querySelector("#intel-new-title").value = "";
        slot.querySelector("#intel-new-tip").value = "";
        renderList();
        hooks.toast && hooks.toast("已沉淀到城市情报库");
      } catch (err) {
        hooks.toast && hooks.toast((err && err.message) || "沉淀失败");
      }
    };
    slot.querySelector("#intel-promote-trip-btn").onclick = async () => {
      if (!trip || !trip.days || !trip.days.length) {
        hooks.toast && hooks.toast("当前没有可沉淀的行程活动");
        return;
      }
      let added = 0;
      for (const d of trip.days) {
        const city = (d.city || defaultCity || "通用").trim();
        for (const a of d.activities || []) {
          if (!a || !a.place) continue;
          const im = a.intelMeta || {};
          await createCard({
            city,
            category: im.category || (a.isPhotoSpot ? "spot" : "spot"),
            title: a.place,
            content: {
              note: a.note || "",
              ticketInfo: im.ticketInfo || "",
              costEst: im.costEst || "",
              avoidTip: im.avoidTip || "",
              rainBackup: im.rainBackup || "",
              lat: a.lat,
              lng: a.lng,
              coordSystem: a.coordSystem || "wgs84",
            },
            verification_status: a.coordStatus === "verified" || im.verified ? "verified" : "unverified",
            source_trip_id: trip.id || null,
          });
          added++;
        }
      }
      renderList();
      hooks.toast && hooks.toast(`已从当前行程沉淀 ${added} 条情报`);
    };
    renderList();
  }

  function openAppSettingsModal(hooks, initialTab) {
    hooks = hooks || {};
    let activeTab = initialTab || "appearance";
    const GI = global.TravelGuideImport;
    const TM = global.TravelMap;
    const SC = global.TravelSyncClient;
    const mask = ensureModal("app-settings-mask", "⚙️ 应用设置与偏好");
    const slot = mask.querySelector(".modal-body-slot");

    const renderBody = () => {
      const curTheme = document.documentElement.getAttribute("data-theme") || "light";
      const curPhoto = document.documentElement.classList.contains("photo-mode");
      const autoCollapse = (() => {
        try {
          return localStorage.getItem("travel_auto_collapse_config_v1") !== "0";
        } catch (_) {
          return true;
        }
      })();
      const cfg =
        GI && GI.getAiConfig
          ? GI.getAiConfig()
          : { provider: "openai", baseUrl: "https://api.openai.com/v1", model: "gpt-4o-mini", apiKey: "" };
      const amapKey = TM && TM.getAmapKey ? TM.getAmapKey() : "";
      const amapSec = TM && TM.getSecurityCode ? TM.getSecurityCode() : "";
      const syncCfg = SC && SC.getBackendConfig ? SC.getBackendConfig() : { enabled: false };

      let paneHtml = "";
      if (activeTab === "appearance") {
        paneHtml =
          `<div class="settings-card">` +
          `<h4>视觉主题</h4>` +
          `<p class="hint-text">切换天青柔光浅色、深海夜幕深色，或进入低干扰暗房摄影模式。</p>` +
          `<div class="settings-form-grid">` +
          `<label>界面主题<select id="set-theme"><option value="light">☀️ 晴空流光（浅色玻璃）</option><option value="dark">🌙 深海夜幕（深色护眼）</option></select></label>` +
          `<label>摄影暗房<select id="set-photo-mode"><option value="0">常规模式</option><option value="1">📷 暗房中性灰（降干扰）</option></select></label>` +
          `</div>` +
          `</div>` +
          `<div class="settings-card">` +
          `<h4>工作台首屏布局</h4>` +
          `<label class="settings-check-row"><input type="checkbox" id="set-auto-collapse" ${autoCollapse ? "checked" : ""} />` +
          `<span>打开已有行程时自动收起上方路线配置表单（优先展示概览 Bento、日程画布与地图，点「▾ 展开配置」可随时编辑）</span></label>` +
          `</div>` +
          `<div class="modal-actions"><button type="button" class="btn btn-primary" id="set-save-appearance">保存外观设置</button></div>`;
      } else if (activeTab === "ai") {
        const providers = (GI && GI.AI_PROVIDERS) || {};
        const provOptions = Object.keys(providers)
          .map((k) => `<option value="${k}">${providers[k].label}</option>`)
          .join("");
        paneHtml =
          `<div class="settings-card">` +
          `<h4>大模型 API 配置（按厂商隔离 · 仅存本机）</h4>` +
          `<p class="hint-text">兼容 OpenAI、DeepSeek、Claude、Gemini、通义千问、智谱 GLM、Kimi、xAI、本地 Ollama（免 Key）及 OneAPI/OpenRouter 等兼容中转。</p>` +
          `<div class="ai-cfg-grid">` +
          `<label>模型提供商<select id="ai-prov">${provOptions}</select></label>` +
          `<label>接口协议<select id="ai-proto"><option value="openai">OpenAI 兼容 (/chat/completions)</option><option value="anthropic">Anthropic Claude (/messages)</option><option value="gemini">Google Gemini (generateContent)</option></select></label>` +
          `<label>Base URL<input id="ai-base" placeholder="官方默认或自定义中转地址" /></label>` +
          `<label>模型 ID<input id="ai-model" placeholder="如 deepseek-chat / qwen-plus / claude-3-5-sonnet-latest" /></label>` +
          `<label style="grid-column:1/-1">API Key（当前厂商独立存储；Ollama 本地可留空）<input id="ai-key" type="password" placeholder="sk-... / 留空则清除当前厂商 Key" /></label>` +
          `</div>` +
          `<div class="modal-actions"><button type="button" class="btn btn-primary" id="ai-save-cfg">保存 AI 配置</button></div>` +
          `</div>` +
          `<div class="settings-card">` +
          `<h4>免 Key 网页版大模型通用闭环（无需配置 API Key）</h4>` +
          `<p class="hint-text">支持 <strong>DeepSeek · Kimi · 豆包 · 通义千问 · ChatGPT · Claude · Gemini · Grok</strong> 等任意网页版 AI：粘贴攻略原文后复制通用 Prompt 发给任意网页 AI，再把输出的 JSON 粘回即可解析导入。</p>` +
          `<textarea id="chatgpt-raw-text" rows="3" placeholder="粘贴想让任意网页版大模型整理的攻略或要求，或直接粘贴大模型返回的 JSON…"></textarea>` +
          `<div class="modal-actions">` +
          `<button type="button" class="btn btn-ghost" id="btn-copy-chatgpt-prompt">1. 复制通用 Prompt（发给任意网页 AI）</button>` +
          `<button type="button" class="btn btn-primary" id="btn-import-chatgpt-json">2. 解析下方贴回的 JSON</button>` +
          `</div>` +
          `</div>`;
      } else if (activeTab === "map") {
        const mapPrefs = TM && TM.getMapPrefs ? TM.getMapPrefs() : { basemap: "carto", navApp: "all" };
        paneHtml =
          `<div class="settings-card">` +
          `<h4>地图底图与导航偏好（全免 Key 即开即用）</h4>` +
          `<p class="hint-text">内置 4 套与 WGS-84 坐标对齐的免 Key 底图，支持一键切换卫星影像勘景与导航 App 偏好。</p>` +
          `<div class="settings-form-grid">` +
          `<label>默认底图方案<select id="set-map-basemap">` +
          `<option value="carto">Carto 柔光浅色（高颜值推荐）</option>` +
          `<option value="osm">OpenStreetMap 标准开源地图</option>` +
          `<option value="geoq">GeoQ 中文社区底图</option>` +
          `<option value="esri">Esri 高清卫星影像（摄影勘景推荐）</option>` +
          `</select></label>` +
          `<label>默认导航 App 偏好<select id="set-map-navapp">` +
          `<option value="all">每次显示全部（高德 / 百度 / Google）</option>` +
          `<option value="amap">高德地图优先</option>` +
          `<option value="baidu">百度地图优先</option>` +
          `<option value="google">Google Maps 优先</option>` +
          `</select></label>` +
          `</div>` +
          `</div>` +
          `<div class="settings-card">` +
          `<h4>可选增强：高德 Web 端 JS API（国内 POI 精度增强）</h4>` +
          `<p class="hint-text">不填也可完整使用开源底图；填入后国内搜景点自动走高德高精度检索与坐标纠偏。</p>` +
          `<div class="settings-form-grid">` +
          `<label>高德 Web 端 (JS API) Key<input id="set-amap-key" placeholder="留空则使用免 Key 开源地图" /></label>` +
          `<label>安全密钥 securityJsCode<input id="set-amap-sec" type="password" placeholder="高德 JS API 2.0 安全密钥（可选）" /></label>` +
          `</div>` +
          `<div class="modal-actions">` +
          `<button type="button" class="btn btn-ghost" id="set-clear-amap">清除高德 Key（恢复免 Key）</button>` +
          `<button type="button" class="btn btn-primary" id="set-save-amap">保存地图与方案</button>` +
          `</div>` +
          `</div>`;
      } else {
        paneHtml =
          `<div class="settings-card">` +
          `<h4>离线单机 & 多端云同步状态</h4>` +
          `<p class="hint-text">${
            syncCfg.enabled
              ? `当前已启用后端连接${syncCfg.activeOrigin ? "（" + syncCfg.activeOrigin + "）" : "（同源本地服务）"}，可登录账号进行跨端同步与多人实时协作。`
              : "当前处于离线单机运行模式：全部行程、机位、器材库与离线路书均安全保存在本机。"
          }</p>` +
          `<p class="hint-text" id="set-storage-stat">本机存储引擎：检测中…</p>` +
          `<div class="modal-actions">` +
          `<button type="button" class="btn btn-primary" id="set-open-sync">打开连接与同步管理面板</button>` +
          `</div>` +
          `</div>`;
      }

      slot.innerHTML =
        `<div class="settings-tabs" role="tablist">` +
        `<button type="button" class="settings-tab ${activeTab === "appearance" ? "active" : ""}" data-stab="appearance">🎨 外观与布局</button>` +
        `<button type="button" class="settings-tab ${activeTab === "ai" ? "active" : ""}" data-stab="ai">🤖 AI 大模型</button>` +
        `<button type="button" class="settings-tab ${activeTab === "map" ? "active" : ""}" data-stab="map">🗺️ 地图与 Key</button>` +
        `<button type="button" class="settings-tab ${activeTab === "sync" ? "active" : ""}" data-stab="sync">☁️ 离线与同步</button>` +
        `</div>` +
        `<div class="settings-pane">${paneHtml}</div>`;

      slot.querySelectorAll(".settings-tab").forEach((b) => {
        b.onclick = () => {
          activeTab = b.dataset.stab;
          renderBody();
        };
      });

      if (activeTab === "appearance") {
        slot.querySelector("#set-theme").value = curTheme === "dark" ? "dark" : "light";
        slot.querySelector("#set-photo-mode").value = curPhoto ? "1" : "0";
        slot.querySelector("#set-save-appearance").onclick = () => {
          const nextTheme = slot.querySelector("#set-theme").value;
          const nextPhoto = slot.querySelector("#set-photo-mode").value === "1";
          const nextAuto = !!slot.querySelector("#set-auto-collapse").checked;
          document.documentElement.setAttribute("data-theme", nextTheme);
          document.documentElement.classList.toggle("photo-mode", nextPhoto);
          try {
            localStorage.setItem("travel_planner_theme", nextTheme);
            localStorage.setItem("travel_auto_collapse_config_v1", nextAuto ? "1" : "0");
          } catch (_) {}
          if (hooks.onAppearanceChanged) hooks.onAppearanceChanged({ theme: nextTheme, photoMode: nextPhoto, autoCollapse: nextAuto });
          hooks.toast && hooks.toast("已保存外观与布局设置");
          mask.classList.add("hidden");
        };
      } else if (activeTab === "ai") {
        const provSel = slot.querySelector("#ai-prov");
        const protoSel = slot.querySelector("#ai-proto");
        const baseIn = slot.querySelector("#ai-base");
        const modelIn = slot.querySelector("#ai-model");
        const keyIn = slot.querySelector("#ai-key");

        provSel.value = cfg.provider || "openai";
        protoSel.value = cfg.protocol || "openai";
        baseIn.value = cfg.baseUrl || "";
        modelIn.value = cfg.model || "";
        keyIn.value = cfg.apiKey || "";

        provSel.onchange = () => {
          const pId = provSel.value;
          const meta = GI && GI.getProviderMeta ? GI.getProviderMeta(pId) : {};
          protoSel.value = meta.protocol || "openai";
          baseIn.value = meta.baseUrl || "";
          modelIn.value = meta.model || "";
          keyIn.value = (cfg.keysByProvider && cfg.keysByProvider[pId]) || "";
        };

        slot.querySelector("#ai-save-cfg").onclick = () => {
          if (GI && GI.setAiConfig) {
            GI.setAiConfig({
              provider: provSel.value,
              protocol: protoSel.value,
              baseUrl: baseIn.value.trim(),
              model: modelIn.value.trim(),
              apiKey: keyIn.value.trim(),
            });
          }
          hooks.toast && hooks.toast("已保存 AI 模型配置");
          mask.classList.add("hidden");
        };

        slot.querySelector("#btn-copy-chatgpt-prompt").onclick = async () => {
          const raw = slot.querySelector("#chatgpt-raw-text").value;
          const prompt = GI && GI.buildChatGptPrompt ? GI.buildChatGptPrompt(raw) : raw;
          try {
            await navigator.clipboard.writeText(prompt);
            hooks.toast && hooks.toast("已复制通用 Prompt，可发给 DeepSeek / Kimi / 豆包 / ChatGPT 等任意网页 AI");
          } catch (_) {
            hooks.toast && hooks.toast("请手动复制，浏览器未授予剪贴板权限");
          }
        };

        slot.querySelector("#btn-import-chatgpt-json").onclick = () => {
          const raw = slot.querySelector("#chatgpt-raw-text").value.trim();
          if (!raw || !GI || !GI.parseAiJson || !GI.toTripDraft) return;
          try {
            const parsed = GI.parseAiJson(raw);
            const draft = GI.toTripDraft(parsed);
            if (hooks.onDraftImported) hooks.onDraftImported(draft);
            mask.classList.add("hidden");
          } catch (e) {
            hooks.toast && hooks.toast("JSON 解析失败: " + (e && e.message ? e.message : e));
          }
        };
      } else if (activeTab === "map") {
        const curPrefs = TM && TM.getMapPrefs ? TM.getMapPrefs() : { basemap: "carto", navApp: "all" };
        slot.querySelector("#set-map-basemap").value = curPrefs.basemap || "carto";
        slot.querySelector("#set-map-navapp").value = curPrefs.navApp || "all";
        slot.querySelector("#set-amap-key").value = amapKey || "";
        slot.querySelector("#set-amap-sec").value = amapSec || "";
        slot.querySelector("#set-save-amap").onclick = () => {
          const basemap = slot.querySelector("#set-map-basemap").value;
          const navApp = slot.querySelector("#set-map-navapp").value;
          const k = slot.querySelector("#set-amap-key").value.trim();
          const s = slot.querySelector("#set-amap-sec").value.trim();
          if (TM && TM.setAmapKey) TM.setAmapKey(k, s);
          if (TM && TM.setMapPrefs) TM.setMapPrefs({ basemap, navApp });
          if (hooks.onMapKeyChanged) hooks.onMapKeyChanged(k, s);
          hooks.toast && hooks.toast("已保存地图方案与偏好");
          mask.classList.add("hidden");
        };
        slot.querySelector("#set-clear-amap").onclick = () => {
          if (TM && TM.setAmapKey) TM.setAmapKey("", "");
          if (hooks.onMapKeyChanged) hooks.onMapKeyChanged("", "");
          hooks.toast && hooks.toast("已清除高德 Key，恢复免 Key 开源地图");
          mask.classList.add("hidden");
        };
      } else {
        const statEl = slot.querySelector("#set-storage-stat");
        if (statEl && global.TravelLocalStore && global.TravelLocalStore.getStorageStats) {
          const activeKey = global.TravelLocalStore.getActiveStorageKey
            ? global.TravelLocalStore.getActiveStorageKey()
            : "travel_planner_v1";
          global.TravelLocalStore.getStorageStats(activeKey).then((st) => {
            statEl.textContent = `本机存储引擎：${st.engine} · 当前空间 ${st.tripsCount} 个行程（约 ${st.estimatedKB} KB）`;
          }).catch(() => {});
        }
        slot.querySelector("#set-open-sync").onclick = () => {
          mask.classList.add("hidden");
          if (SC && SC.openCollabModal) SC.openCollabModal(hooks.activeTrip ? hooks.activeTrip() : null);
        };
      }
    };

    renderBody();
    mask.classList.remove("hidden");
  }

  function openAiSettingsModal(hooks) {
    openAppSettingsModal(hooks, "ai");
  }

  global.TravelIntelUI = {
    CAT_LABELS,
    fetchCards,
    createCard,
    toggleVerified,
    openIntelPanel,
    openAiSettingsModal,
    openAppSettingsModal,
  };
})(typeof window !== "undefined" ? window : globalThis);
