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
      return JSON.parse(localStorage.getItem(LOCAL_INTEL_KEY) || "[]");
    } catch (_) {
      return [];
    }
  }

  function saveLocalCards(cards) {
    try {
      localStorage.setItem(LOCAL_INTEL_KEY, JSON.stringify(cards || []));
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

  function openAiSettingsModal(hooks) {
    hooks = hooks || {};
    const GI = global.TravelGuideImport;
    const cfg = GI && GI.getAiConfig ? GI.getAiConfig() : { provider: "openai", baseUrl: "https://api.openai.com/v1", model: "gpt-4o-mini", apiKey: "" };
    const mask = ensureModal("ai-gateway-mask", "主流大模型与免 Key ChatGPT 协作");
    const slot = mask.querySelector(".modal-body-slot");
    slot.innerHTML =
      `<div class="ai-cfg-grid">` +
      `<label>模型提供商<select id="ai-prov"><option value="openai">OpenAI / ChatGPT</option><option value="anthropic">Anthropic Claude</option><option value="gemini">Google Gemini</option><option value="deepseek">DeepSeek</option><option value="xai">xAI Grok</option><option value="custom">自定义 OpenAI 兼容中转</option></select></label>` +
      `<label>Base URL<input id="ai-base" placeholder="留空使用官方默认" /></label>` +
      `<label>模型 ID<input id="ai-model" placeholder="如 gpt-4o-mini / deepseek-chat" /></label>` +
      `<label>API Key（仅存本机浏览器）<input id="ai-key" type="password" placeholder="sk-..." /></label>` +
      `</div>` +
      `<div class="modal-actions">` +
      `<button type="button" class="btn btn-primary" id="ai-save-cfg">保存 AI 配置</button>` +
      `</div>` +
      `<hr style="margin:14px 0;border:none;border-top:1px solid var(--border)"/>` +
      `<h4>免 Key 网页版 ChatGPT 闭环（零 API 费）</h4>` +
      `<p class="modal-desc">把攻略原文粘贴到下方，点击「复制给 ChatGPT」，把大模型输出的 JSON 粘回即可直接导入校验。</p>` +
      `<textarea id="chatgpt-raw-text" rows="4" placeholder="粘贴想让网页版 ChatGPT 整理的攻略或要求…"></textarea>` +
      `<div class="modal-actions">` +
      `<button type="button" class="btn btn-ghost" id="btn-copy-chatgpt-prompt">1. 复制 Prompt 给 ChatGPT</button>` +
      `<button type="button" class="btn btn-primary" id="btn-import-chatgpt-json">2. 解析下方贴回的 JSON</button>` +
      `</div>`;
    mask.classList.remove("hidden");

    slot.querySelector("#ai-prov").value = cfg.provider || "openai";
    slot.querySelector("#ai-base").value = cfg.baseUrl || "";
    slot.querySelector("#ai-model").value = cfg.model || "";
    slot.querySelector("#ai-key").value = cfg.apiKey || "";

    slot.querySelector("#ai-save-cfg").onclick = () => {
      if (GI && GI.setAiConfig) {
        GI.setAiConfig({
          provider: slot.querySelector("#ai-prov").value,
          baseUrl: slot.querySelector("#ai-base").value.trim(),
          model: slot.querySelector("#ai-model").value.trim(),
          apiKey: slot.querySelector("#ai-key").value.trim(),
        });
      }
      hooks.toast && hooks.toast("已保存主流模型配置");
      mask.classList.add("hidden");
    };

    slot.querySelector("#btn-copy-chatgpt-prompt").onclick = async () => {
      const raw = slot.querySelector("#chatgpt-raw-text").value;
      const prompt = GI && GI.buildChatGptPrompt ? GI.buildChatGptPrompt(raw) : raw;
      try {
        await navigator.clipboard.writeText(prompt);
        hooks.toast && hooks.toast("已复制 Prompt，请发给任意 ChatGPT 后把 JSON 粘回");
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
  }

  global.TravelIntelUI = {
    CAT_LABELS,
    fetchCards,
    createCard,
    toggleVerified,
    openIntelPanel,
    openAiSettingsModal,
  };
})(typeof window !== "undefined" ? window : globalThis);
