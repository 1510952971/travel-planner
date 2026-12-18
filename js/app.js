/**
 * 旅途 · Fluid Travel
 * UI: Fluid Minimalism + Editorial Tech (2026)
 */
(function () {
  "use strict";

  const STORAGE_KEY = "travel_planner_v1";
  const THEME_KEY = "travel_planner_theme";
  const SIDEBAR_KEY = "travel_planner_sidebar_collapsed";
  const CONFIG_COLLAPSE_KEY = "travel_planner_config_collapsed";
  const BUDGET_CATS = ["交通", "住宿", "餐饮", "门票", "购物", "其他"];
  const CURRENCIES = ["CNY", "USD", "EUR", "JPY", "HKD"];
  const PACK_TEMPLATE = [
    { name: "身份证 / 护照", cat: "证件" },
    { name: "手机充电器", cat: "数码" },
    { name: "充电宝", cat: "数码" },
    { name: "换洗衣物", cat: "衣物" },
    { name: "洗漱用品", cat: "日用" },
    { name: "常用药品", cat: "健康" },
    { name: "雨伞 / 防晒", cat: "日用" },
    { name: "耳机", cat: "数码" },
  ];

  let state = {
    trips: [],
    activeId: null,
    rates: { USD: 7.2, EUR: 7.8, JPY: 0.048, HKD: 0.92, CNY: 1 },
    moodStyle: "balanced",
    openDays: {},
    search: "",
  };

  let lastGacha = null;
  /** @type {{ fromDay: number, fromIndex: number } | null} */
  let dragState = null;
  let mapRefreshTimer = null;
  /** @type {string[]} */
  let undoStack = [];
  const UNDO_MAX = 20;
  let weatherCacheKey = "";
  /** @type {null | Array<{date:string,code:number,tMax:number,tMin:number,rain:number|null,label:string,city?:string}>} */
  let lastWeatherDays = null;
  /** 天气城市筛选："all" 或城市名 */
  let weatherCityFilter = "all";
  /** @type {Record<string, {days: Array, lat:number, lng:number}>} */
  let weatherCityCache = {};
  /** @type {number|null} 目的地拖拽源下标 */
  let destDragFrom = null;
  /* 摄影能力常驻普通模式（始终 true，不再做开关） */
  const photoMode = true;
  let lastAstro = null;
  let gearList = [];

  function uid() {
    return "t_" + Date.now().toString(36) + "_" + Math.random().toString(36).slice(2, 8);
  }

  function fmtDate(d) {
    return (
      d.getFullYear() +
      "-" +
      String(d.getMonth() + 1).padStart(2, "0") +
      "-" +
      String(d.getDate()).padStart(2, "0")
    );
  }

  function parseDate(s) {
    if (!s) return null;
    const d = new Date(s + "T00:00:00");
    return Number.isNaN(d.getTime()) ? null : d;
  }

  function dayCount(start, end) {
    const a = parseDate(start);
    const b = parseDate(end);
    if (!a || !b) return 0;
    return Math.max(0, Math.round((b - a) / 86400000) + 1);
  }

  function emptyTrip() {
    const today = new Date();
    const end = new Date(today);
    end.setDate(end.getDate() + 2);
    return {
      id: uid(),
      title: "未命名旅程",
      destination: "",
      destinations: [],
      stayDays: [],
      routeMode: "linear",
      startDate: fmtDate(today),
      endDate: fmtDate(end),
      people: 1,
      style: "balanced",
      companions: [],
      summary: "",
      notes: "",
      tips: {},
      days: [],
      budget: [],
      pack: [],
      updatedAt: Date.now(),
    };
  }

  /** 点选默认：省·市 / 省·市·县 */
  const DEFAULT_CITY_PICKS = [
    "上海",
    "北京",
    "浙江·杭州",
    "浙江·金华",
    "浙江·金华·义乌",
    "浙江·金华·东阳",
    "浙江·宁波",
    "江苏·苏州",
    "江苏·苏州·昆山",
    "江苏·南京",
    "四川·成都",
    "重庆",
    "广东·广州",
    "广东·深圳",
    "福建·厦门",
    "陕西·西安",
    "云南·丽江",
    "云南·大理",
    "广西·桂林·阳朔",
    "海南·三亚",
    "香港",
    "台湾·台北",
    "日本·东京",
    "日本·京都",
    "日本·大阪",
  ];

  /** 展开县市的父级标签，如 浙江·金华 */
  let destCountyExpand = "";

  function knownCityPicks() {
    if (window.TravelCityCatalog && TravelCityCatalog.listPrefectureLabels) {
      // 地级市置顶 + 全量（含县）
      const prefs = TravelCityCatalog.listPrefectureLabels();
      const all = DEFAULT_CITY_PICKS.concat(prefs).concat(
        TravelCityCatalog.listLabels()
      );
      const seen = new Set();
      return all.filter((c) => {
        if (!c || seen.has(c)) return false;
        seen.add(c);
        return true;
      });
    }
    if (window.TravelCityCatalog && TravelCityCatalog.listLabels) {
      const all = DEFAULT_CITY_PICKS.concat(TravelCityCatalog.listLabels());
      const seen = new Set();
      return all.filter((c) => {
        if (!c || seen.has(c)) return false;
        seen.add(c);
        return true;
      });
    }
    return DEFAULT_CITY_PICKS.slice();
  }

  /** 规范为 省·市 或 省·市·县；同名歧义时提示 */
  function toProvinceCityLabel(raw) {
    const s = String(raw || "").trim();
    if (!s) return "";
    if (window.TravelCityCatalog && TravelCityCatalog.resolvePlace) {
      const r = TravelCityCatalog.resolvePlace(s);
      if (r.ambiguous && r.ambiguous.length > 1) {
        toast(
          "「" +
            s +
            "」对应多地，请选带省·市（或县）的项：" +
            r.ambiguous.slice(0, 5).join(" / ")
        );
        return "";
      }
      return r.label || s;
    }
    if (window.TravelGenerator && TravelGenerator.normalizeDest) {
      return TravelGenerator.normalizeDest(s) || s;
    }
    return s;
  }

  /** 兼容旧数据：destination 字符串 ↔ destinations 数组（站序可含重复途经） */
  function normalizeTrip(t) {
    if (!t) return t;
    let list = [];
    if (Array.isArray(t.destinations) && t.destinations.length) {
      // 保留数组站序与重复（环线二次途经）
      list = t.destinations.map((s) => String(s).trim()).filter(Boolean);
    } else if (t.destination) {
      if (window.TravelGenerator && TravelGenerator.parseDestinations) {
        list = TravelGenerator.parseDestinations({ destination: t.destination });
      } else {
        list = String(t.destination)
          .split(/\s*[,，、\/|→～~]\s*|\s*->\s*|\s*到\s*|\s*至\s*/)
          .map((s) => s.trim())
          .filter(Boolean);
      }
    }
    // 若 destination 路径站数更多（含重复途经），以字符串为准补全
    if (
      t.destination &&
      /[,，、→]|->|到|至/.test(t.destination)
    ) {
      const again =
        window.TravelGenerator && TravelGenerator.parseDestinations
          ? TravelGenerator.parseDestinations({ destination: t.destination })
          : String(t.destination)
              .split(/\s*[,，、\/|→～~]\s*|\s*->\s*|\s*到\s*|\s*至\s*/)
              .map((s) => s.trim())
              .filter(Boolean);
      // 仅当数组更短时用字符串（避免旧去重数据盖住完整路径）
      if (again.length > list.length) list = again;
    }
    // 字面量保留：用户写「杭州」就存「杭州」，禁止 catalog 模糊改写成区县
    list = list.map((s) => literalStationLabel(s) || String(s).trim()).filter(Boolean);
    t.destinations = list;
    t.destination = list.length ? list.join(" → ") : t.destination || "";
    if (t.routeMode !== "loop") t.routeMode = "linear";
    (t.days || []).forEach((d) => {
      // 日程城市同样保持字面量，避免「杭州」→「富阳」
      if (d.city) d.city = literalStationLabel(d.city) || d.city;
      if (!d.city && list.length === 1) d.city = list[0];
    });
    return t;
  }

  function getDestinations(t) {
    if (!t) return [];
    normalizeTrip(t);
    return t.destinations || [];
  }

  /** 去重城市名（天气/选项用，不改路径站序） */
  function uniqueCitiesOf(list) {
    const u = [];
    (list || []).forEach((c) => {
      if (c && !u.includes(c)) u.push(c);
    });
    return u;
  }

  function setDestinations(t, list) {
    if (!t) return;
    // 允许同一城多次出现；字面量入库（杭州≠富阳）
    const prevDays = Array.isArray(t.stayDays) ? t.stayDays.slice() : [];
    t.destinations = (list || [])
      .map((s) => literalStationLabel(s) || String(s || "").trim())
      .filter(Boolean);
    t.destination = t.destinations.join(" → ");
    // 同步停留天数数组长度（新站默认 1 天）
    const n = t.destinations.length;
    const next = [];
    for (let i = 0; i < n; i++) {
      let d = Number(prevDays[i]);
      if (!Number.isFinite(d) || d < 0.5) d = 1;
      d = Math.min(30, Math.round(d * 2) / 2);
      next.push(d);
    }
    t.stayDays = next;
  }

  /** 规范化并返回各站停留天数（与 destinations 等长） */
  function ensureStayDays(t) {
    if (!t) return [];
    const n = (t.destinations || []).length;
    if (!Array.isArray(t.stayDays)) t.stayDays = [];
    // 旧数据无 stayDays：按日期总长均分
    if (!t.stayDays.length && n > 0) {
      const total = dayCount(t.startDate, t.endDate) || n;
      t.stayDays = allocateDisplayDays(total, n);
    }
    while (t.stayDays.length < n) t.stayDays.push(1);
    if (t.stayDays.length > n) t.stayDays = t.stayDays.slice(0, n);
    t.stayDays = t.stayDays.map((d) => {
      let x = Number(d);
      if (!Number.isFinite(x) || x < 0.5) x = 1;
      x = Math.min(30, Math.round(x * 2) / 2);
      return x;
    });
    return t.stayDays;
  }

  function sumStayDays(t) {
    return ensureStayDays(t).reduce((a, b) => a + b, 0);
  }

  function formatStayDays(d) {
    const x = Number(d);
    if (!Number.isFinite(x)) return "1";
    return Number.isInteger(x) ? String(x) : String(x);
  }

  /**
   * 根据各站停留天数同步返回日期与 DAYS 统计
   * 日历天数 = ceil(停留合计)，至少 1
   */
  function syncTripDatesFromStayDays(t) {
    if (!t) return;
    const sum = sumStayDays(t);
    const calDays = Math.max(1, Math.ceil(sum - 1e-9));
    if (t.startDate) {
      const start = parseDate(t.startDate);
      if (start) {
        const end = new Date(start.getTime());
        end.setDate(end.getDate() + calDays - 1);
        t.endDate = fmtDate(end);
      }
    }
    if ($("trip-end") && t.endDate) $("trip-end").value = t.endDate;
    if ($("trip-start") && t.startDate) $("trip-start").value = t.startDate;
    if ($("stat-days")) {
      $("stat-days").textContent = Number.isInteger(sum)
        ? String(calDays)
        : String(sum) + "→" + calDays;
    }
  }

  /**
   * 修改第 index 站停留天数
   * @param {number|string} nodeId 站序下标
   * @param {number} newDays 新天数（0.5 步进）
   */
  function onDaysChange(nodeId, newDays) {
    const t = activeTrip();
    if (!t) return false;
    const i = Number(nodeId);
    const list = getDestinations(t);
    if (!Number.isFinite(i) || i < 0 || i >= list.length) return false;
    let d = Number(newDays);
    if (!Number.isFinite(d)) return false;
    d = Math.min(30, Math.max(0.5, Math.round(d * 2) / 2));
    ensureStayDays(t);
    if (t.stayDays[i] === d) return true;
    t.stayDays[i] = d;
    syncTripDatesFromStayDays(t);
    touch(t);
    // 只重绘卡片与列表，避免 renderOverview 递归二次 toast
    renderDestChips(t);
    renderTripList();
    // 轻量刷新概览统计（不走完整 renderOverview，防止连环调用）
    const days = dayCount(t.startDate, t.endDate);
    if ($("stat-days")) $("stat-days").textContent = days ? String(days) : "—";
    if ($("trip-end") && t.endDate) $("trip-end").value = t.endDate;
    toast(
      displayCityShort(list[i]) + " · 停留 " + formatStayDays(d) + " 天"
    );
    hapticLight();
    return true;
  }

  function closeStayPopover() {
    document.querySelectorAll(".stay-popover").forEach((el) => el.remove());
    document.querySelectorAll(".route-station.is-editing-days").forEach((el) => {
      el.classList.remove("is-editing-days");
    });
  }

  /** 在卡片旁打开停留天数选择 Popover */
  function openStayPopover(anchorEl, index, currentDays) {
    closeStayPopover();
    const card = anchorEl.closest(".route-station") || anchorEl;
    card.classList.add("is-editing-days");
    const pop = document.createElement("div");
    pop.className = "stay-popover";
    pop.setAttribute("role", "dialog");
    pop.setAttribute("aria-label", "修改停留天数");

    const title = document.createElement("div");
    title.className = "stay-popover-title";
    title.textContent = "停留天数";

    const presets = [0.5, 1, 1.5, 2, 3, 4, 5, 7];
    const grid = document.createElement("div");
    grid.className = "stay-popover-grid";
    presets.forEach((p) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className =
        "stay-popover-opt" + (Number(currentDays) === p ? " is-active" : "");
      b.textContent = formatStayDays(p) + "天";
      b.addEventListener("click", (e) => {
        e.stopPropagation();
        onDaysChange(index, p);
        closeStayPopover();
      });
      grid.appendChild(b);
    });

    const custom = document.createElement("div");
    custom.className = "stay-popover-custom";
    const inp = document.createElement("input");
    inp.type = "number";
    inp.min = "0.5";
    inp.max = "30";
    inp.step = "0.5";
    inp.value = formatStayDays(currentDays);
    inp.className = "stay-popover-input";
    inp.addEventListener("click", (e) => e.stopPropagation());
    inp.addEventListener("mousedown", (e) => e.stopPropagation());
    const ok = document.createElement("button");
    ok.type = "button";
    ok.className = "stay-popover-ok";
    ok.textContent = "确定";
    ok.addEventListener("click", (e) => {
      e.stopPropagation();
      onDaysChange(index, Number(inp.value));
      closeStayPopover();
    });
    custom.append(inp, ok);

    pop.append(title, grid, custom);
    card.appendChild(pop);

    // 点击外部关闭
    const onDoc = (ev) => {
      if (pop.contains(ev.target) || card.contains(ev.target) && ev.target.closest(".stay-days"))
        return;
      if (ev.target.closest(".stay-popover")) return;
      if (ev.target.closest(".route-station.is-editing-days") === card && ev.target.closest(".stay-days"))
        return;
      closeStayPopover();
      document.removeEventListener("mousedown", onDoc, true);
    };
    setTimeout(() => document.addEventListener("mousedown", onDoc, true), 0);
  }

  function primaryCity(t) {
    const ds = getDestinations(t);
    return ds[0] || "";
  }

  function dayCityOf(t, day) {
    return (day && day.city) || primaryCity(t) || "";
  }

  function pathLabelOf(t) {
    const ds = getDestinations(t);
    return ds.length ? ds.join(" → ") : t.destination || "";
  }

  function addDestination(t, raw, opts) {
    if (!t) return false;
    const quiet = opts && opts.quiet;
    let name = String(raw || "").trim();
    if (!name) return false;
    // 整段多城交给 parse（保留重复途经）
    if (/[,，、→]|->|到|至/.test(name) && window.TravelGenerator) {
      const parts = TravelGenerator.parseDestinations({ destination: name }).filter(Boolean);
      let n = 0;
      parts.forEach((p) => {
        if (addDestination(t, p, { quiet: true })) n++;
      });
      if (n && !quiet) toast("已加入 " + n + " 站（可重复途经）");
      return n > 0;
    }
    // 单站规范为省·市
    const labeled = toProvinceCityLabel(name);
    if (!labeled) return false;
    name = labeled;
    const list = getDestinations(t).slice();
    // 允许再次加入同一城（环线/往返二次途经）
    list.push(name);
    setDestinations(t, list);
    return true;
  }

  /** 按站序下标删除一站（不是删掉所有同名城） */
  function removeDestinationAt(t, index) {
    if (!t) return false;
    const prev = getDestinations(t).slice();
    if (index < 0 || index >= prev.length) return false;
    const removed = prev[index];
    ensureStayDays(t);
    const days = t.stayDays.slice();
    prev.splice(index, 1);
    days.splice(index, 1);
    setDestinations(t, prev);
    t.stayDays = days;
    ensureStayDays(t);
    if (prev.length) syncTripDatesFromStayDays(t);
    if (weatherCityFilter === removed && !prev.includes(removed)) {
      weatherCityFilter = "all";
    }
    return true;
  }

  /** 点选：始终追加一站（可重复点同一城；字面量入库，不降级到区县） */
  function appendDestinationStop(t, name) {
    const trip = t || ensureActiveTrip({ title: "智能路线" });
    if (!trip || !name) return;
    // data-city 可能是「浙江·杭州」——用户点的标签短名展示；入库保留字面
    let labeled = literalStationLabel(name);
    // 若是「浙江·杭州」完整标签，展示仍用短名逻辑；不强制改成区县
    if (!labeled) return;
    const list = getDestinations(trip).slice();
    list.push(labeled);
    setDestinations(trip, list);
    const times = list.filter(
      (c) => c === labeled || displayCityShort(c) === displayCityShort(labeled)
    ).length;
    toast(
      times > 1
        ? "已追加途经 " + displayCityShort(labeled) + "（第 " + times + " 次）"
        : "已加入 " + displayCityShort(labeled) + " · 再点可重复途经"
    );
    touch(trip);
    renderDestChips(trip);
    renderTripList();
    weatherCacheKey = "";
    loadWeather(false);
    scheduleMapRefresh(true);
  }

  function updateDestPathPreview(t) {
    /* 路径预览已并入 route-chain 卡片，保留空函数兼容调用 */
    void t;
  }

  /** 展示用短名：浙江·金华·义乌 → 义乌 */
  function displayCityShort(label) {
    if (window.TravelCityCatalog && TravelCityCatalog.displayShort) {
      const r = TravelCityCatalog.resolvePlace
        ? TravelCityCatalog.resolvePlace(label)
        : null;
      if (r && r.county) return r.county;
      if (r && r.city) return r.city;
    }
    const parts = String(label || "")
      .split("·")
      .filter(Boolean);
    if (parts.length >= 2) return parts[parts.length - 1];
    return label || "";
  }

  function allocateDisplayDays(totalDays, n) {
    if (n <= 0) return [];
    const days = Math.max(n, Number(totalDays) || n);
    const base = Math.floor(days / n);
    let rem = days % n;
    const arr = [];
    for (let i = 0; i < n; i++) {
      let d = Math.max(1, base);
      if (rem > 0) {
        d++;
        rem--;
      }
      arr.push(d);
    }
    return arr;
  }

  /** 灵感区当前锚定城市（字面量标签，如 杭州 / 浙江·金华·义乌 / 京都） */
  let inspireBaseCity = "";
  let citySearchTimer = null;
  let citySearchActiveIdx = -1;

  /** 目录检索：省/市/县区 + 别名（原生 JS，无外部 API） */
  function searchCityCatalog(query, limit) {
    const q = String(query || "").trim().toLowerCase();
    const max = limit || 14;
    if (!q) return [];
    const cat = window.TravelCityCatalog;
    const rows = [];
    const push = (item) => {
      if (rows.some((r) => r.label === item.label)) return;
      rows.push(item);
    };

    if (cat && Array.isArray(cat.CITIES)) {
      cat.CITIES.forEach((e) => {
        const label = cat.labelOf ? cat.labelOf(e) : e.city;
        const short = e.county || e.city || "";
        const hay = [
          label,
          e.province,
          e.city,
          e.county || "",
          short,
          (e.aliases || []).join(" "),
        ]
          .join(" ")
          .toLowerCase();
        if (!hay.includes(q) && !label.toLowerCase().includes(q)) return;
        let score = 0;
        if (short.toLowerCase() === q || label.toLowerCase() === q) score += 100;
        else if (short.toLowerCase().startsWith(q)) score += 60;
        else if (label.toLowerCase().includes(q)) score += 40;
        else score += 10;
        if (e.county) score += 2; // 县区略优先于模糊命中
        push({
          label,
          short: short || label,
          sub:
            (e.province && e.province !== e.city
              ? e.province + " · "
              : "") +
            (e.county ? e.city + " · " + e.county : e.city) +
            (e.region && e.region !== "cn" ? " · " + e.region : ""),
          score,
          entry: e,
        });
      });
    }

    // 默认热门字面量兜底
    DEFAULT_CITY_PICKS.forEach((lab) => {
      const s = displayCityShort(lab);
      if (
        lab.toLowerCase().includes(q) ||
        s.toLowerCase().includes(q)
      ) {
        push({
          label: lab,
          short: s,
          sub: "热门",
          score: 30,
          entry: null,
        });
      }
    });

    rows.sort((a, b) => b.score - a.score || a.label.length - b.label.length);
    return rows.slice(0, max);
  }

  function setInspireBaseCity(label, opts) {
    const quiet = opts && opts.quiet;
    inspireBaseCity = literalStationLabel(label) || String(label || "").trim();
    const cur = $("inspire-city-current");
    if (cur) cur.textContent = inspireBaseCity || "未选择";
    const input = $("inspire-city-search");
    if (input && inspireBaseCity) input.value = inspireBaseCity;
    hideCityDropdown();
    renderDestPickGrid(inspireBaseCity);
    if (!quiet && inspireBaseCity) {
      toast("已定位：" + displayCityShort(inspireBaseCity));
      hapticLight();
    }
  }

  function hideCityDropdown() {
    const dd = $("inspire-city-dropdown");
    if (dd) {
      dd.classList.add("hidden");
      dd.innerHTML = "";
    }
    citySearchActiveIdx = -1;
  }

  function showCityDropdown(items, query) {
    const dd = $("inspire-city-dropdown");
    if (!dd) return;
    dd.innerHTML = "";
    if (!items.length) {
      const empty = document.createElement("div");
      empty.className = "city-pick-empty";
      empty.textContent = query
        ? "目录无匹配 · 按 Enter 采用「" + query + "」为自定义城市"
        : "输入关键字搜索城市";
      dd.appendChild(empty);
      dd.classList.remove("hidden");
      return;
    }
    items.forEach((it, idx) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "city-pick-option" + (idx === 0 ? " is-active" : "");
      btn.setAttribute("role", "option");
      btn.dataset.label = it.label;
      btn.innerHTML =
        '<span class="city-pick-option-main"></span><span class="city-pick-option-sub"></span>';
      btn.querySelector(".city-pick-option-main").textContent = it.short || it.label;
      btn.querySelector(".city-pick-option-sub").textContent = it.sub || it.label;
      btn.addEventListener("mousedown", (e) => {
        e.preventDefault();
        setInspireBaseCity(it.label);
      });
      dd.appendChild(btn);
    });
    citySearchActiveIdx = 0;
    dd.classList.remove("hidden");
  }

  function resolveInspireBaseCity(t) {
    if (inspireBaseCity) return inspireBaseCity;
    if (t) {
      const ds = getDestinations(t);
      if (ds && ds[0]) return ds[0];
    }
    return "上海";
  }

  /** 摄影师推荐：按锚定城市生成「主题路线」pills */
  function buildPhotographerPills(baseLabel) {
    const base = literalStationLabel(baseLabel) || "上海";
    const short = displayCityShort(base);
    const cat = window.TravelCityCatalog;
    const resolved = cat && cat.resolvePlace ? cat.resolvePlace(base) : null;
    const region = (resolved && resolved.region) || "cn";
    const prov = (resolved && resolved.province) || "";
    const city = (resolved && resolved.city) || short;

    const pills = [];
    const addRoute = (title, cities) => {
      const route = cities.filter(Boolean).join(" → ");
      if (!route) return;
      pills.push({ kind: "route", title, route });
    };

    // 通用：围绕当前城的摄影线
    addRoute(short + "光影", [base]);
    addRoute(short + "日夜", [base, base]);

    if (region === "jp" || /京都|大阪|东京|日本/.test(base + short)) {
      addRoute("关西枫叶", ["京都", "大阪"]);
      addRoute("东京街拍", ["东京"]);
    } else if (region === "tw" || /台北|台湾/.test(base + short)) {
      addRoute("台北城市", ["台北"]);
    } else if (/新疆|乌鲁木齐/.test(base + short + prov)) {
      addRoute("新疆夏牧场", ["乌鲁木齐"]);
    } else if (/四川|成都|川西|都江堰|丽江|云南/.test(base + short + prov + city)) {
      addRoute("川西光影", ["成都", "都江堰", "丽江"]);
      addRoute("丽江慢门", ["丽江", "大理"]);
    } else if (/杭州|浙江|西湖/.test(base + short + prov + city)) {
      addRoute("江南烟雨", ["杭州", "苏州", "南京"]);
      addRoute("金华义乌线", ["金华", "义乌", "东阳"]);
    } else if (/上海|江苏|苏州|南京/.test(base + short + prov + city)) {
      addRoute("长三角街拍", ["上海", "苏州", "杭州"]);
      addRoute(short + "周边", [base, "苏州", "杭州"]);
    } else if (/北京|西安|古都/.test(base + short + prov + city)) {
      addRoute("古都人文", [base, "西安"].filter((v, i, a) => a.indexOf(v) === i));
    } else {
      addRoute(short + "深度", [base]);
      addRoute("多城联拍", [base, "上海", "杭州"]);
    }

    // 去重 title
    const seen = new Set();
    return pills.filter((p) => {
      if (seen.has(p.title)) return false;
      seen.add(p.title);
      return true;
    }).slice(0, 5);
  }

  /** 周边快捷：同市县区 + 邻近地级市 + 热门关联 */
  function buildNearbyPills(baseLabel) {
    const base = literalStationLabel(baseLabel) || "上海";
    const short = displayCityShort(base);
    const cat = window.TravelCityCatalog;
    const out = [];
    const seen = new Set();
    const pushCity = (label) => {
      const lab = literalStationLabel(label) || label;
      if (!lab) return;
      const key = lab;
      if (seen.has(key)) return;
      // 不重复推当前锚定城（可点「当前城」单独加）
      if (lab === base || displayCityShort(lab) === short) return;
      seen.add(key);
      out.push({
        kind: "city",
        title: displayCityShort(lab),
        city: lab,
      });
    };

    // 1) 当前城本身（显式加站）
    out.push({ kind: "city", title: short + "·本站", city: base });
    seen.add(base);

    // 2) 同地级下辖县区
    if (cat && cat.listCountiesOf) {
      const counties = cat.listCountiesOf(base) || [];
      counties.slice(0, 8).forEach((c) => {
        pushCity(c.label || c.county);
      });
    }

    // 3) 同省其它地级市（截取）
    if (cat && cat.resolvePlace && Array.isArray(cat.CITIES)) {
      const r = cat.resolvePlace(base);
      if (r && r.province) {
        cat.CITIES.filter(
          (e) =>
            !e.county &&
            e.province === r.province &&
            e.city !== r.city
        )
          .slice(0, 6)
          .forEach((e) => pushCity(cat.labelOf ? cat.labelOf(e) : e.city));
      }
    }

    // 4) 区域关联兜底
    const assoc = {
      杭州: ["苏州", "上海", "宁波", "绍兴", "嘉兴"],
      上海: ["苏州", "杭州", "南京", "嘉兴"],
      金华: ["义乌", "东阳", "杭州", "宁波"],
      义乌: ["金华", "东阳", "杭州"],
      苏州: ["上海", "杭州", "南京", "无锡"],
      南京: ["苏州", "上海", "杭州"],
      成都: ["都江堰", "重庆", "丽江"],
      京都: ["大阪", "东京"],
      大阪: ["京都", "东京"],
      东京: ["京都", "大阪"],
      台北: ["香港"],
    };
    (assoc[short] || assoc[displayCityShort(base)] || []).forEach(pushCity);

    // 5) 仍不足时用默认热门
    if (out.length < 4) {
      ["杭州", "上海", "苏州", "南京", "金华", "义乌"].forEach(pushCity);
    }

    return out.slice(0, 12);
  }

  function mountInspirePills(container, items) {
    if (!container) return;
    container.innerHTML = "";
    if (!items || !items.length) {
      const empty = document.createElement("span");
      empty.className = "inspire-pills-empty";
      empty.textContent = "先搜索并选择城市";
      container.appendChild(empty);
      return;
    }
    items.forEach((it) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "inspire-pill";
      if (it.kind === "route") {
        btn.dataset.route = it.route;
        btn.title = it.route;
        btn.textContent = it.title;
      } else {
        btn.dataset.city = it.city;
        btn.title = "加入 " + it.city;
        btn.textContent = it.title;
      }
      container.appendChild(btn);
    });
  }

  /**
   * 动态渲染「摄影师推荐」+「周边快捷」
   * @param {object|string|null} tOrCity 行程对象 或 城市标签字符串
   */
  function renderDestPickGrid(tOrCity) {
    let base = "";
    if (typeof tOrCity === "string") {
      base = tOrCity;
    } else {
      base = resolveInspireBaseCity(tOrCity || activeTrip());
    }
    base = literalStationLabel(base) || base || "上海";

    // 同步当前展示（不强制改搜索框，避免打断输入）
    const cur = $("inspire-city-current");
    if (cur) cur.textContent = base || "未选择";
    if (!inspireBaseCity) inspireBaseCity = base;

    const photo = buildPhotographerPills(base);
    const nearby = buildNearbyPills(base);
    mountInspirePills($("photographer-pills"), photo);
    mountInspirePills($("nearby-pills"), nearby);
  }

  function bindCityPicker() {
    const input = $("inspire-city-search");
    const clearBtn = $("btn-inspire-city-clear");
    if (!input) return;

    input.addEventListener("input", () => {
      clearTimeout(citySearchTimer);
      citySearchTimer = setTimeout(() => {
        const q = input.value.trim();
        if (!q) {
          hideCityDropdown();
          return;
        }
        showCityDropdown(searchCityCatalog(q, 14), q);
      }, 120);
    });

    input.addEventListener("keydown", (e) => {
      const dd = $("inspire-city-dropdown");
      const options = dd
        ? Array.from(dd.querySelectorAll(".city-pick-option"))
        : [];
      if (e.key === "ArrowDown" && options.length) {
        e.preventDefault();
        citySearchActiveIdx = Math.min(
          options.length - 1,
          citySearchActiveIdx + 1
        );
        options.forEach((el, i) =>
          el.classList.toggle("is-active", i === citySearchActiveIdx)
        );
        options[citySearchActiveIdx].scrollIntoView({ block: "nearest" });
        return;
      }
      if (e.key === "ArrowUp" && options.length) {
        e.preventDefault();
        citySearchActiveIdx = Math.max(0, citySearchActiveIdx - 1);
        options.forEach((el, i) =>
          el.classList.toggle("is-active", i === citySearchActiveIdx)
        );
        options[citySearchActiveIdx].scrollIntoView({ block: "nearest" });
        return;
      }
      if (e.key === "Enter") {
        e.preventDefault();
        if (
          options.length &&
          citySearchActiveIdx >= 0 &&
          options[citySearchActiveIdx]
        ) {
          setInspireBaseCity(options[citySearchActiveIdx].dataset.label);
          return;
        }
        const q = input.value.trim();
        if (q) {
          // 自定义全球地名：字面量采用
          setInspireBaseCity(q);
        }
        return;
      }
      if (e.key === "Escape") {
        hideCityDropdown();
      }
    });

    input.addEventListener("blur", () => {
      setTimeout(hideCityDropdown, 150);
    });

    if (clearBtn) {
      clearBtn.addEventListener("click", () => {
        input.value = "";
        inspireBaseCity = "";
        if ($("inspire-city-current")) {
          $("inspire-city-current").textContent = "未选择";
        }
        hideCityDropdown();
        renderDestPickGrid(activeTrip());
        input.focus();
      });
    }
  }

  function reorderDestinations(t, from, to) {
    if (!t || from === to || from == null || to == null) return false;
    const list = getDestinations(t).slice();
    if (from < 0 || to < 0 || from >= list.length || to >= list.length) return false;
    ensureStayDays(t);
    const days = t.stayDays.slice();
    const [item] = list.splice(from, 1);
    const [dayItem] = days.splice(from, 1);
    list.splice(to, 0, item);
    days.splice(to, 0, dayItem);
    setDestinations(t, list);
    t.stayDays = days;
    ensureStayDays(t);
    touch(t);
    renderDestChips(t);
    renderTripList();
    // 顺序变化：天气按日重组（缓存仍可用）
    weatherCacheKey = "";
    loadWeather(false);
    scheduleMapRefresh(true);
    toast("城市顺序已更新 · 重抽日程会按新顺序分配");
    return true;
  }

  /** 渲染结构化路线卡片链条（可改停留天数） */
  function renderDestChips(t) {
    if (!t) return;
    normalizeTrip(t);
    const list = t.destinations || [];
    const stayDays = ensureStayDays(t);
    updateDestPathPreview(t);
    renderDestPickGrid(t);
    // 有站序时同步总天数/返回日
    if (list.length) syncTripDatesFromStayDays(t);

    const chain = $("route-chain");
    if (chain) {
      chain.innerHTML = "";
      if (!list.length) {
        const empty = document.createElement("div");
        empty.className = "route-chain-empty";
        empty.textContent =
          "解析后这里会出现站点卡片 · 也可点下方灵感快速加入";
        chain.appendChild(empty);
      } else {
        list.forEach((city, i) => {
          if (i > 0) {
            const arr = document.createElement("span");
            arr.className = "route-arrow";
            arr.textContent = "──›";
            arr.setAttribute("aria-hidden", "true");
            chain.appendChild(arr);
          }
          const card = document.createElement("div");
          card.className = "route-station";
          card.draggable = true;
          card.dataset.index = String(i);
          card.dataset.nodeId = String(i);
          card.title = city + " · 拖拽调序 · 点击天数可修改停留";

          const nameEl = document.createElement("div");
          nameEl.className = "route-station-name";
          nameEl.textContent = displayCityShort(city);
          nameEl.title = city;

          const meta = document.createElement("div");
          meta.className = "route-station-meta";
          const visitN = list.slice(0, i + 1).filter((c) => c === city).length;
          const visitTotal = list.filter((c) => c === city).length;
          const stay = stayDays[i] != null ? stayDays[i] : 1;

          const orderSpan = document.createElement("span");
          orderSpan.className = "route-station-order";
          orderSpan.textContent =
            "第 " +
            (i + 1) +
            " 站" +
            (visitTotal > 1 ? " · 第" + visitN + "次" : "");

          // 停留天数：[-] 可点数值 [+]
          const stayRow = document.createElement("div");
          stayRow.className = "stay-days";
          stayRow.title = "修改停留天数";

          const minus = document.createElement("button");
          minus.type = "button";
          minus.className = "stay-days-btn";
          minus.setAttribute("aria-label", "减少半天");
          minus.textContent = "−";
          minus.draggable = false;

          const daysBtn = document.createElement("button");
          daysBtn.type = "button";
          daysBtn.className = "stay-days-value";
          daysBtn.setAttribute("aria-label", "选择停留天数");
          daysBtn.innerHTML =
            "约 <em>" + formatStayDays(stay) + "</em> 天 ▾";
          daysBtn.draggable = false;

          const plus = document.createElement("button");
          plus.type = "button";
          plus.className = "stay-days-btn";
          plus.setAttribute("aria-label", "增加半天");
          plus.textContent = "+";
          plus.draggable = false;

          const stopDrag = (e) => {
            e.stopPropagation();
          };
          [minus, plus, daysBtn, stayRow].forEach((el) => {
            el.addEventListener("mousedown", stopDrag);
            el.addEventListener("dragstart", (e) => e.preventDefault());
          });

          minus.addEventListener("click", (e) => {
            e.stopPropagation();
            onDaysChange(i, stay - 0.5);
          });
          plus.addEventListener("click", (e) => {
            e.stopPropagation();
            onDaysChange(i, stay + 0.5);
          });
          daysBtn.addEventListener("click", (e) => {
            e.stopPropagation();
            openStayPopover(daysBtn, i, stay);
          });

          stayRow.append(minus, daysBtn, plus);
          meta.append(orderSpan, stayRow);

          const x = document.createElement("button");
          x.type = "button";
          x.className = "route-station-x";
          x.setAttribute("aria-label", "移除 " + city);
          x.textContent = "×";
          x.draggable = false;
          x.addEventListener("click", (e) => {
            e.stopPropagation();
            closeStayPopover();
            removeDestinationAt(t, i);
            touch(t);
            renderDestChips(t);
            renderTripList();
            weatherCacheKey = "";
            loadWeather(true);
            scheduleMapRefresh(true);
          });
          x.addEventListener("mousedown", (e) => e.stopPropagation());

          card.append(nameEl, meta, x);

          card.addEventListener("dragstart", (e) => {
            if (e.target.closest(".stay-days, .route-station-x, .stay-popover")) {
              e.preventDefault();
              return;
            }
            closeStayPopover();
            destDragFrom = i;
            card.classList.add("is-dragging");
            try {
              e.dataTransfer.effectAllowed = "move";
              e.dataTransfer.setData("text/plain", String(i));
            } catch (_) {}
          });
          card.addEventListener("dragend", () => {
            destDragFrom = null;
            chain
              .querySelectorAll(".route-station")
              .forEach((el) =>
                el.classList.remove("is-dragging", "is-drag-over")
              );
          });
          card.addEventListener("dragover", (e) => {
            e.preventDefault();
            card.classList.add("is-drag-over");
          });
          card.addEventListener("dragleave", () => {
            card.classList.remove("is-drag-over");
          });
          card.addEventListener("drop", (e) => {
            e.preventDefault();
            e.stopPropagation();
            card.classList.remove("is-drag-over");
            let from = destDragFrom;
            try {
              const raw = e.dataTransfer.getData("text/plain");
              if (raw !== "" && raw != null) from = Number(raw);
            } catch (_) {}
            const to = Number(card.dataset.index);
            if (Number.isFinite(from) && Number.isFinite(to)) {
              reorderDestinations(t, from, to);
            }
            destDragFrom = null;
          });

          chain.appendChild(card);
        });
      }
    }

    const routeRow = $("route-mode-row");
    if (routeRow) routeRow.classList.toggle("is-multi", list.length >= 2);
    document.querySelectorAll('input[name="route-mode"]').forEach((r) => {
      r.checked = (t.routeMode || "linear") === r.value;
    });
  }

  /**
   * 无行程时自动建空白行程，保证智能路线 UI 可点可用
   */
  function ensureActiveTrip(opts) {
    let t = activeTrip();
    if (t) return t;
    t = emptyTrip();
    t.title = (opts && opts.title) || "智能路线";
    state.trips.unshift(t);
    state.activeId = t.id;
    state.openDays = { 0: true };
    save();
    showView();
    renderTripList();
    // 同步日期等表单
    if ($("trip-start")) $("trip-start").value = t.startDate || "";
    if ($("trip-end")) $("trip-end").value = t.endDate || "";
    if ($("trip-people")) $("trip-people").value = t.people || 1;
    if ($("trip-style")) $("trip-style").value = t.style || "balanced";
    return t;
  }

  /** 热门口语别名 → 多站展开（仅整句匹配时使用，不参与模糊地理） */
  const ROUTE_ALIAS_MAP = {
    川西: ["成都", "都江堰", "丽江"],
    川西光影: ["成都", "都江堰", "丽江"],
    新疆夏牧场: ["乌鲁木齐"],
    京都枫叶: ["京都", "大阪"],
    长三角: ["上海", "杭州", "苏州"],
    江南: ["杭州", "苏州", "南京"],
  };

  /**
   * 标准城市字面量词库（仅作长句兜底匹配，绝不做「市→区县」降级）
   * 值 = 展示用短名本身，保持用户输入语义
   */
  const STANDARD_CITY_LITERALS = [
    "乌鲁木齐",
    "都江堰",
    "呼和浩特",
    "哈尔滨",
    "石家庄",
    "秦皇岛",
    "张家界",
    "景德镇",
    "西双版纳",
    "杭州",
    "上海",
    "北京",
    "天津",
    "重庆",
    "金华",
    "义乌",
    "浦江",
    "东阳",
    "永康",
    "兰溪",
    "武义",
    "磐安",
    "宁波",
    "温州",
    "嘉兴",
    "绍兴",
    "湖州",
    "台州",
    "丽水",
    "舟山",
    "富阳",
    "临安",
    "桐庐",
    "淳安",
    "苏州",
    "南京",
    "无锡",
    "常州",
    "扬州",
    "昆山",
    "成都",
    "西安",
    "广州",
    "深圳",
    "厦门",
    "福州",
    "青岛",
    "济南",
    "武汉",
    "长沙",
    "三亚",
    "海口",
    "丽江",
    "大理",
    "昆明",
    "桂林",
    "阳朔",
    "拉萨",
    "新疆",
    "台北",
    "臺北",
    "香港",
    "澳门",
    "澳門",
    "东京",
    "東京",
    "京都",
    "大阪",
    "川西",
  ];

  /**
   * parseInput — 字面量优先 + 精准提取（禁用市→区模糊映射）
   *
   * 步骤 A：清洗干扰词（时间 / 动作）
   * 步骤 B：按标点与空格切分，直接得到城市字面量
   * 兜底：仅当片段过长（>6）才在标准词库中扫字面量
   *
   * 测试：
   *  「第一天杭州，第二天上海」→ ['杭州','上海']
   *  「杭州富阳」→ ['杭州富阳'] 或词库拆出 ['富阳'] 视长度
   *  「上海->金华->义乌」→ ['上海','金华','义乌']
   */
  function parseInput(text) {
    const raw = String(text || "").trim();
    if (!raw) return [];

    // 整句灵感别名
    const compact = raw.replace(/\s+/g, "");
    for (const key of Object.keys(ROUTE_ALIAS_MAP)) {
      if (
        compact === key ||
        compact === key + "之旅" ||
        compact === key + "线" ||
        compact === key + "行程"
      ) {
        return ROUTE_ALIAS_MAP[key].slice();
      }
    }

    // —— 步骤 A：清洗干扰词 ——
    // 时间序：第一天 / 第2日 / 次日 / 首日 …
    let cleaned = raw
      .replace(/预算\s*[¥￥]?\s*\d+(?:\.\d+)?\s*(?:元|块)?|\d+\s*(?:块|元|人)/g, " ")
      .replace(/第?[一二三四五六七八九十百零〇两\d]+\s*(?:天|日游|晚)|第[一二三四五六七八九十百零〇两\d]+[日站]/g, " ")
      .replace(/周末|美食向?|深度游?|亲子游?|拍照打卡|拍照|摄影|特种兵|均衡游?|有海|能发呆|发呆/g, " ")
      .replace(/明天|后天|今天|大后天|当天|当日|隔天|隔日/g, " ")
      .replace(/\d+\s*[天日]/g, " ")
      // 动作 / 介词 / 行程套话
      .replace(
        /去|到|从|往|玩|游|逛|出发|返回|回程|抵达|到达|前往|飞往|最后|接着|然后|再去|以及|还有|特种兵|特游|之旅|行程|路线|计划|自由行|跟团|自驾|环线/g,
        " "
      )
      .replace(/[的了呢吧啊呀嘛哦]/g, " ");

    // 统一箭头为专用分隔符（避免 '-' 先匹配导致留下 '>'）
    cleaned = cleaned
      .replace(/[→➜➔➞～~]/g, "→")
      .replace(/\s*->\s*/g, "→")
      .replace(/\s*→\s*/g, "→");

    // —— 步骤 B：按标点 / 箭头 / 空白切分 ——
    // 注意：不要用 catalog 把「杭州」改成「富阳」
    let parts = cleaned
      .split(/→|[,，.。;；、\/|+\s]+/g)
      .map((s) =>
        String(s || "")
          .replace(/^[\d\s\-_.、，,;；:：>]+|[\d\s\-_.、，,;；:：>]+$/g, "")
          .trim()
      )
      .filter(Boolean);

    // 「和/与/及」连接的双城：金华和义乌
    const expanded = [];
    parts.forEach((p) => {
      if (/[和与及]/.test(p) && p.length <= 12) {
        const sub = p.split(/[和与及]/).map((x) => x.trim()).filter(Boolean);
        if (sub.length >= 2 && sub.every((x) => x.length >= 2 && x.length <= 6)) {
          sub.forEach((x) => expanded.push(x));
          return;
        }
      }
      expanded.push(p);
    });
    parts = expanded;

    // 过滤明显非地名
    parts = parts.filter((p) => {
      if (p.length < 2) return false;
      if (/[第天日]/.test(p) && /\d|[一二三四五六七八九十]/.test(p)) return false;
      if (/^(想|要|准备|打算|左右|大概|约|一下|一趟)$/.test(p)) return false;
      return true;
    });

    // —— 异常边界兜底：过长片段（>6）才用标准词库做「字面量」扫描 ——
    const result = [];
    parts.forEach((p) => {
      if (p.length <= 6) {
        // 短词：用户写什么就保留什么（杭州就是杭州）
        result.push(p);
        return;
      }
      // 长句：只抽取词库中出现的字面城市名，仍返回短名本身
      const found = extractLiteralsFromChunk(p);
      if (found.length) {
        found.forEach((c) => result.push(c));
      } else {
        // 实在抽不出，截断过长噪声
        if (p.length <= 10) result.push(p);
      }
    });

    // 相邻重复合并；不做地理层级归一
    const out = [];
    result.forEach((c) => {
      const name = String(c || "").trim();
      if (!name) return;
      if (!out.length || out[out.length - 1] !== name) out.push(name);
    });
    return out;
  }

  /**
   * 仅在长片段内按标准词库字面匹配（长词优先、不重叠）
   * 返回短名数组，例如「杭州」「富阳」——绝不会把杭州改成富阳
   */
  function extractLiteralsFromChunk(chunk) {
    const s = String(chunk || "");
    if (!s) return [];
    const words = STANDARD_CITY_LITERALS.slice().sort(
      (a, b) => b.length - a.length
    );
    const occupied = new Array(s.length).fill(false);
    const hits = [];
    words.forEach((w) => {
      let from = 0;
      while (from < s.length) {
        const idx = s.indexOf(w, from);
        if (idx < 0) break;
        const end = idx + w.length;
        let blocked = false;
        for (let i = idx; i < end; i++) {
          if (occupied[i]) {
            blocked = true;
            break;
          }
        }
        if (!blocked) {
          for (let i = idx; i < end; i++) occupied[i] = true;
          // 字面量原样入列（臺北→台北 仅字形统一）
          const lit = w === "臺北" ? "台北" : w === "東京" ? "东京" : w === "澳門" ? "澳门" : w;
          hits.push({ start: idx, name: lit });
        }
        from = end;
      }
    });
    hits.sort((a, b) => a.start - b.start);
    return hits.map((h) => h.name);
  }

  /**
   * extractCitiesFromText：对外兼容名
   * 与 parseInput 相同 —— 字面量优先，禁止模糊地理降级
   */
  function extractCitiesFromText(text) {
    return parseInput(text);
  }

  /**
   * 展示/存盘可用的站名：解析阶段保持字面量；
   * 仅当用户写的就是「浙江·杭州」这类完整标签时保留，绝不把「杭州」改成区县
   */
  function literalStationLabel(name) {
    const s = String(name || "").trim();
    if (!s) return "";
    // 已是 省·市 结构则原样（用户显式写的）
    if (s.includes("·")) return s;
    // 禁止走 TravelCityCatalog.normalizeLabel（会把市映射到某区县）
    return s;
  }

  /** AI 语义解析：一句话 → 站序 / 偏好 / 天数 / 环线 */
  function runRouteAiParse() {
    const t = ensureActiveTrip({ title: "智能路线" });
    const input = $("route-ai-input");
    const raw = (input && input.value.trim()) || "";
    if (!raw) {
      toast("写一句旅行想法，例如：从上海出发去金华和义乌，最后去台北");
      // 聚焦输入，方便继续打字
      if (input) input.focus();
      return;
    }
    const btn = $("btn-route-ai-parse");
    if (btn) btn.classList.add("is-parsing");

    // 主路径：parseInput 字面量提取（杭州就是杭州，禁止映射到富阳）
    let dests = parseInput(raw).map(literalStationLabel).filter(Boolean);
    const parsed = parseInspirePrompt(raw);
    // 仅当主解析为空时，才用 inspire 兜底；仍保持字面量
    if (!dests.length && (parsed.destinations || []).length) {
      dests = parsed.destinations.map(literalStationLabel).filter(Boolean);
    }
    // 解析成功后，用首站刷新「周边/摄影师」动态 pills
    if (dests[0]) {
      inspireBaseCity = dests[0];
    }

    if (!dests.length) {
      toast("没识别到城市，试试：从上海出发去金华和义乌，最后去台北");
      if (btn) btn.classList.remove("is-parsing");
      return;
    }

    setDestinations(t, dests);
    // 同步标题：多城用短名串联
    if (!t.title || t.title === "未命名旅程" || t.title === "智能路线") {
      t.title = dests.map(displayCityShort).slice(0, 4).join("→") + " 之旅";
    }
    if (parsed.routeMode === "loop") t.routeMode = "loop";
    else if (dests.length >= 2 && dests[0] === dests[dests.length - 1]) {
      t.routeMode = "loop";
    }
    if (parsed.style) {
      t.style = parsed.style;
      if ($("trip-style")) $("trip-style").value = parsed.style;
    }
    if (parsed.days && t.startDate) {
      const start = parseDate(t.startDate);
      if (start) {
        const end = new Date(start.getTime());
        end.setDate(end.getDate() + parsed.days - 1);
        t.endDate = fmtDate(end);
        if ($("trip-end")) $("trip-end").value = t.endDate;
      }
    }
    touch(t);
    renderDestChips(t);
    renderTripList();
    renderOverview(t);
    weatherCacheKey = "";
    loadWeather(true);
    scheduleMapRefresh(true);
    if (btn) btn.classList.remove("is-parsing");
    hapticOk();
    // 隐藏空态（renderDestChips 已处理）；闪一下按钮反馈
    toast(
      "已解析 " +
        dests.length +
        " 站：" +
        dests.map(displayCityShort).join(" → ")
    );
  }

  /** 按行程日生成天气槽：{date, city, dayIndex, label} */
  function buildTripWeatherSlots(t) {
    if (!t) return [];
    normalizeTrip(t);
    const days = t.days || [];
    if (days.length) {
      return days
        .map((d, i) => {
          const city = dayCityOf(t, d) || primaryCity(t) || "";
          return {
            date: d.date || "",
            city,
            dayIndex: i,
            label: "D" + (i + 1),
          };
        })
        .filter((s) => s.date && s.city);
    }
    const city = primaryCity(t);
    if (!city || !t.startDate) return [];
    const start = parseDate(t.startDate);
    const end = parseDate(t.endDate) || start;
    if (!start) return [];
    const slots = [];
    const cur = new Date(start.getTime());
    let i = 0;
    while (cur <= end && i < 16) {
      slots.push({
        date: fmtDate(cur),
        city,
        dayIndex: i,
        label: "D" + (i + 1),
      });
      cur.setDate(cur.getDate() + 1);
      i++;
    }
    return slots;
  }

  async function resolveCityLatLng(city) {
    if (!window.TravelMap) return null;
    const center = TravelMap.cityCenter(city);
    let lat = center[0];
    let lng = center[1];
    try {
      const pt = await TravelMap.geocode(city, "");
      if (pt) {
        lat = pt[0];
        lng = pt[1];
      }
    } catch (_) {}
    return { lat, lng };
  }

  async function fetchCityWeatherRange(city, start, end, force) {
    const key = city + "|" + start + "|" + end;
    if (!force && weatherCityCache[key] && weatherCityCache[key].days) {
      return weatherCityCache[key];
    }
    const ll = await resolveCityLatLng(city);
    if (!ll || !window.TravelGeo) return null;
    const weather = await TravelGeo.fetchWeather(ll.lat, ll.lng, start, end);
    if (!weather || !weather.days) return null;
    const packed = { days: weather.days, lat: ll.lat, lng: ll.lng, city };
    weatherCityCache[key] = packed;
    return packed;
  }

  let accountEpoch = 0;
  let isSwitchingAccount = false;
  let pageAccountId = null;
  let pageStorageKey = null;

  function activeStorageKey() {
    if (pageStorageKey) return pageStorageKey;
    if (window.TravelLocalStore && TravelLocalStore.getActiveAccount) {
      const acc = TravelLocalStore.getActiveAccount();
      pageAccountId = acc.id;
      pageStorageKey = acc.storageKey || STORAGE_KEY;
      return pageStorageKey;
    }
    return STORAGE_KEY;
  }

  function load() {
    try {
      const key = activeStorageKey();
      const raw = localStorage.getItem(key);
      state.trips = [];
      state.activeId = null;
      state.rates = { USD: 7.2, EUR: 7.8, JPY: 0.048, HKD: 0.92 };
      gearList = [];
      if (raw) {
        const data = JSON.parse(raw);
        if (Array.isArray(data.trips)) {
          state.trips = data.trips.map((t) => normalizeTrip(t));
          state.activeId = data.activeId || (data.trips[0] && data.trips[0].id) || null;
        }
        if (data.rates) state.rates = Object.assign(state.rates, data.rates);
        if (Array.isArray(data.gearList)) gearList = data.gearList;
      }
      if (!gearList.length && window.TravelGear) {
        gearList = TravelGear.DEFAULT_GEAR.map((g) =>
          Object.assign({}, g, { on: true })
        );
      }
      const th = localStorage.getItem(THEME_KEY);
      if (th === "dark" || th === "light") {
        document.documentElement.setAttribute("data-theme", th);
      } else if (window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches) {
        document.documentElement.setAttribute("data-theme", "dark");
      }
      // 清除旧版「摄影模式开关」状态，功能已并入普通模式
      try {
        localStorage.removeItem("travel_photo_mode");
        document.documentElement.classList.remove("photo-mode");
      } catch (_) {}
    } catch (e) {
      console.warn(e);
    }
  }

  function save() {
    if (isSwitchingAccount) return;
    try {
      const key = activeStorageKey();
      const payload = {
        trips: state.trips,
        activeId: state.activeId,
        rates: state.rates,
        gearList,
      };
      if (window.TravelLocalStore && TravelLocalStore.saveState) {
        TravelLocalStore.saveState(key, payload);
      } else {
        localStorage.setItem(key, JSON.stringify(payload));
      }
    } catch (e) {
      toast("保存失败");
    }
  }

  async function switchAccountSpace(targetAccountId) {
    if (isSwitchingAccount) return false;
    if (!window.TravelLocalStore || !TravelLocalStore.getRegistry) return false;
    const reg = TravelLocalStore.getRegistry();
    const targetAcc = reg.accounts.find((a) => a.id === targetAccountId);
    if (!targetAcc) return false;

    isSwitchingAccount = true;
    const curAccId = pageAccountId || TravelLocalStore.getActiveAccountId();
    try {
      if (targetAcc.pinHash) {
        const pin = window.prompt(`请输入「${targetAcc.displayName}」的本地解锁 PIN 码：`, "");
        if (pin == null) return false;
        const ok = await TravelLocalStore.verifyPin(targetAcc, pin);
        if (!ok) {
          toast("PIN 码错误，已取消切换");
          return false;
        }
      }

      if (window.TravelSyncClient && TravelSyncClient.pauseSyncForSwitch) {
        TravelSyncClient.pauseSyncForSwitch();
      }

      const curKey = activeStorageKey();
      const flushRes = await TravelLocalStore.flushState(curKey, {
        trips: state.trips,
        activeId: state.activeId,
        rates: state.rates,
        gearList,
      });
      if (!flushRes || !flushRes.ok) {
        if (window.TravelSyncClient && TravelSyncClient.resumeSyncAfterSwitch) {
          TravelSyncClient.resumeSyncAfterSwitch(curAccId);
        }
        toast("当前账号保存失败，已中止切换以防数据丢失");
        return false;
      }

      const targetKey = targetAcc.storageKey || STORAGE_KEY;
      let preloadedIdb = null;
      const myEpoch = accountEpoch + 1;
      const loadRes = await TravelLocalStore.initAndLoad(
        targetKey,
        (idbData) => {
          preloadedIdb = idbData;
        },
        { isCurrent: () => true }
      );
      const hasSyncCopy = !!TravelLocalStore.loadAccountSync(targetKey);
      if (loadRes && loadRes.source === "idb-unavailable" && !hasSyncCopy) {
        if (window.TravelSyncClient && TravelSyncClient.resumeSyncAfterSwitch) {
          TravelSyncClient.resumeSyncAfterSwitch(curAccId);
        }
        toast("目标账号本地存储读取失败，已保留当前账号");
        return false;
      }

      accountEpoch = myEpoch;
      TravelLocalStore.setActiveAccountId(targetAccountId);
      pageAccountId = targetAcc.id;
      pageStorageKey = targetKey;
      state.openDays = {};
      undoStack.length = 0;
      load();
      if (preloadedIdb) {
        if (Array.isArray(preloadedIdb.trips)) {
          state.trips = preloadedIdb.trips.map((t) => normalizeTrip(t));
          state.activeId = preloadedIdb.activeId || (state.trips[0] && state.trips[0].id) || null;
        }
        if (preloadedIdb.rates) state.rates = Object.assign({ USD: 7.2, EUR: 7.8, JPY: 0.048, HKD: 0.92 }, preloadedIdb.rates);
        if (Array.isArray(preloadedIdb.gearList) && preloadedIdb.gearList.length) gearList = preloadedIdb.gearList;
      }
      renderAll();

      if (window.TravelSyncClient && TravelSyncClient.resumeSyncAfterSwitch) {
        TravelSyncClient.resumeSyncAfterSwitch(targetAcc.id);
      }
      if (activeTrip()) {
        scheduleMapRefresh(true);
        loadWeather(true);
      }
      toast(`已切换至账号空间：${targetAcc.displayName}`);
      return true;
    } finally {
      isSwitchingAccount = false;
    }
  }

  function shutterClick() {
    // 常驻：轻量快门反馈（无声也可忽略）
    try {
      const ctx = new (window.AudioContext || window.webkitAudioContext)();
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.type = "square";
      o.frequency.value = 180;
      g.gain.value = 0.0001;
      o.connect(g);
      g.connect(ctx.destination);
      const t0 = ctx.currentTime;
      g.gain.exponentialRampToValueAtTime(0.08, t0 + 0.005);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.06);
      o.frequency.exponentialRampToValueAtTime(80, t0 + 0.05);
      o.start(t0);
      o.stop(t0 + 0.07);
      setTimeout(() => ctx.close(), 200);
    } catch (_) {}
    hapticLight();
  }

  function activeTrip() {
    return state.trips.find((t) => t.id === state.activeId) || null;
  }

  function touch(t) {
    t.updatedAt = Date.now();
    save();
    if (window.TravelSyncClient && TravelSyncClient.queueTripSync) {
      TravelSyncClient.queueTripSync(t);
    }
  }

  function pushUndo() {
    try {
      const snap = JSON.stringify({
        trips: state.trips,
        activeId: state.activeId,
      });
      undoStack.push(snap);
      if (undoStack.length > UNDO_MAX) undoStack.shift();
    } catch (_) {}
  }

  function undo() {
    if (!undoStack.length) {
      toast("没有可撤销的操作");
      return;
    }
    try {
      const snap = JSON.parse(undoStack.pop());
      state.trips = snap.trips || [];
      state.activeId = snap.activeId || null;
      save();
      renderAll();
      scheduleMapRefresh(true);
      loadWeather(true);
      toast("已撤销");
      hapticLight();
    } catch (_) {
      toast("撤销失败");
    }
  }

  function withUndo(fn) {
    pushUndo();
    return fn();
  }

  /** 攻略识别 → 新建行程并打开日程 */
  let guideImportDraft = null;
  let guideImportBusy = false;
  let guideSelectedFile = null;

  function openGuideImportModal() {
    const mask = $("guide-import-mask");
    if (!mask) {
      toast("攻略导入模块未就绪");
      return;
    }
    guideImportDraft = null;
    guideSelectedFile = null;
    if ($("guide-file")) $("guide-file").value = "";
    if ($("guide-file-name")) $("guide-file-name").textContent = "未选择文件";
    const prev = $("guide-preview");
    if (prev) {
      prev.innerHTML =
        "<p class=\"hint-text\">识别后将在此预览日程，确认再导入。</p>";
    }
    const st = $("guide-status");
    if (st) {
      st.textContent = "";
      st.classList.remove("is-error");
    }
    const ok = $("guide-import-ok");
    if (ok) ok.disabled = true;
    if (window.TravelGuideImport) {
      const cfg = TravelGuideImport.getAiConfig ? TravelGuideImport.getAiConfig() : {};
      const meta = TravelGuideImport.getProviderMeta ? TravelGuideImport.getProviderMeta(cfg.provider) : {};
      const sumEl = $("guide-ai-summary");
      if (sumEl) {
        const ready = TravelGuideImport.hasAiConfigured && TravelGuideImport.hasAiConfigured();
        sumEl.textContent = `当前模型：${meta.label || cfg.provider || "OpenAI"} · ${cfg.model || "未选"}（${
          ready ? (cfg.requiresKey === false ? "免 Key 就绪" : "已就绪") : "未填 Key"
        }）`;
      }
      const keyIn = $("guide-ai-key");
      if (keyIn) {
        keyIn.value = cfg.apiKey || "";
        keyIn.placeholder =
          cfg.requiresKey === false ? "本地 Ollama 无需填写 Key" : "留空则沿用「应用设置 → AI 大模型」配置";
      }
      const useAi = $("guide-use-ai");
      if (useAi) {
        useAi.checked = TravelGuideImport.hasAiConfigured
          ? TravelGuideImport.hasAiConfigured()
          : !!TravelGuideImport.getApiKey();
      }
    }
    mask.classList.remove("hidden");
  }

  function closeGuideImportModal() {
    if ($("guide-import-mask")) $("guide-import-mask").classList.add("hidden");
  }

  function setGuideStatus(msg, isError) {
    const st = $("guide-status");
    if (!st) return;
    st.textContent = msg || "";
    st.classList.toggle("is-error", !!isError);
  }

  function switchGuideTab(name) {
    document.querySelectorAll(".guide-tab").forEach((tab) => {
      tab.classList.toggle("active", tab.dataset.guideTab === name);
    });
    document.querySelectorAll("[data-guide-pane]").forEach((pane) => {
      pane.classList.toggle("hidden", pane.dataset.guidePane !== name);
    });
  }

  function activeGuideTab() {
    const t = document.querySelector(".guide-tab.active");
    return (t && t.dataset.guideTab) || "url";
  }

  async function runGuideRecognize() {
    if (!window.TravelGuideImport) {
      toast("攻略导入模块未加载");
      return;
    }
    if (guideImportBusy) return;
    const GI = TravelGuideImport;
    const keyIn = $("guide-ai-key");
    if (keyIn && keyIn.value.trim()) GI.setApiKey(keyIn.value.trim());
    const useAi = !!(
      $("guide-use-ai") &&
      $("guide-use-ai").checked &&
      (GI.hasAiConfigured ? GI.hasAiConfigured() : GI.getApiKey())
    );

    const tab = activeGuideTab();
    let input = { type: "text", text: "", useAi, forceAi: useAi };
    if (tab === "url") {
      const url = ($("guide-url") && $("guide-url").value.trim()) || "";
      if (!url) {
        setGuideStatus("请粘贴攻略链接", true);
        return;
      }
      input = { type: "url", url, useAi, forceAi: useAi };
    } else if (tab === "text") {
      const text = ($("guide-text") && $("guide-text").value) || "";
      if (!text.trim()) {
        setGuideStatus("请粘贴攻略正文", true);
        return;
      }
      input = { type: "text", text, useAi, forceAi: useAi };
    } else {
      const file =
        guideSelectedFile ||
        ($("guide-file") && $("guide-file").files && $("guide-file").files[0]);
      if (!file) {
        setGuideStatus("请选择图片、PDF 或表格文件", true);
        return;
      }
      input = { type: "file", file, useAi, forceAi: useAi };
    }

    guideImportBusy = true;
    guideImportDraft = null;
    if ($("guide-import-ok")) $("guide-import-ok").disabled = true;
    if ($("guide-recognize")) $("guide-recognize").disabled = true;
    setGuideStatus("识别中…");

    try {
      const parsed = await GI.recognize(input, (msg) => setGuideStatus(msg));
      guideImportDraft = parsed;
      const prev = $("guide-preview");
      if (prev) prev.innerHTML = GI.previewHtml(parsed);
      const nDays = (parsed.days || []).length;
      const nActs = (parsed.days || []).reduce(
        (s, d) => s + ((d.activities && d.activities.length) || 0),
        0
      );
      setGuideStatus(
        "识别完成 · " +
          nDays +
          " 天 · " +
          nActs +
          " 站" +
          (parsed.source ? " · " + parsed.source : "") +
          (parsed._aiError ? "（AI 降级：" + parsed._aiError + "）" : "")
      );
      if ($("guide-import-ok")) {
        $("guide-import-ok").disabled = !nDays && !nActs;
      }
      hapticOk();
    } catch (err) {
      setGuideStatus(err.message || String(err), true);
      toast(err.message || "识别失败");
    } finally {
      guideImportBusy = false;
      if ($("guide-recognize")) $("guide-recognize").disabled = false;
    }
  }

  function commitGuideImport() {
    if (!window.TravelGuideImport || !guideImportDraft) {
      toast("请先识别预览");
      return;
    }
    const GI = TravelGuideImport;
    withUndo(() => {
      const draft = GI.toTripDraft(guideImportDraft, {
        startDate: fmtDate(new Date()),
      });
      const t = emptyTrip();
      Object.assign(t, draft);
      t.id = uid();
      t.updatedAt = Date.now();
      normalizeTrip(t);
      state.trips.unshift(t);
      state.activeId = t.id;
      state.openDays = {};
      (t.days || []).forEach((_, i) => {
        state.openDays[i] = true;
      });
      save();
    });
    closeGuideImportModal();
    showView();
    renderAll();
    scheduleMapRefresh(true);
    loadWeather(true);
    switchTab("days");
    toast("已导入攻略行程，可在日程画布继续改");
    hapticOk();
  }

  function bindGuideImportUI() {
    const openers = [
      "btn-guide-import",
      "btn-guide-import-inspire",
      "btn-guide-import-top",
    ];
    openers.forEach((id) => {
      const el = $(id);
      if (el) el.addEventListener("click", openGuideImportModal);
    });
    if ($("guide-cancel")) {
      $("guide-cancel").addEventListener("click", closeGuideImportModal);
    }
    if ($("guide-import-mask")) {
      $("guide-import-mask").addEventListener("click", (e) => {
        if (e.target === $("guide-import-mask")) closeGuideImportModal();
      });
    }
    document.querySelectorAll(".guide-tab").forEach((tab) => {
      tab.addEventListener("click", () => switchGuideTab(tab.dataset.guideTab));
    });
    if ($("guide-recognize")) {
      $("guide-recognize").addEventListener("click", () => {
        runGuideRecognize();
      });
    }
    if ($("guide-import-ok")) {
      $("guide-import-ok").addEventListener("click", commitGuideImport);
    }
    if ($("guide-file")) {
      $("guide-file").addEventListener("change", () => {
        const f = $("guide-file").files && $("guide-file").files[0];
        guideSelectedFile = f || null;
        if ($("guide-file-name")) {
          $("guide-file-name").textContent = f ? f.name : "未选择文件";
        }
        if ($("guide-drop")) {
          $("guide-drop").classList.remove("is-dragover");
        }
        if (f) switchGuideTab("file");
      });
    }
    const drop = $("guide-drop");
    if (drop) {
      ["dragenter", "dragover"].forEach((ev) => {
        drop.addEventListener(ev, (e) => {
          e.preventDefault();
          drop.classList.add("is-dragover");
        });
      });
      ["dragleave", "drop"].forEach((ev) => {
        drop.addEventListener(ev, (e) => {
          e.preventDefault();
          drop.classList.remove("is-dragover");
        });
      });
      drop.addEventListener("drop", (e) => {
        const files = e.dataTransfer && e.dataTransfer.files;
        if (files && files[0]) {
          guideSelectedFile = files[0];
          if ($("guide-file")) {
            try {
              const dt = new DataTransfer();
              dt.items.add(files[0]);
              $("guide-file").files = dt.files;
            } catch (_) {
              $("guide-file").value = "";
            }
          }
          if ($("guide-file-name")) $("guide-file-name").textContent = files[0].name;
          switchGuideTab("file");
        }
      });
    }
    if ($("guide-ai-key")) {
      $("guide-ai-key").addEventListener("change", () => {
        if (window.TravelGuideImport) {
          TravelGuideImport.setApiKey($("guide-ai-key").value.trim());
        }
      });
    }
    if ($("btn-guide-open-ai-cfg")) {
      $("btn-guide-open-ai-cfg").addEventListener("click", () => {
        closeGuideImportModal();
        if (window.TravelIntelUI && TravelIntelUI.openAppSettingsModal) {
          TravelIntelUI.openAppSettingsModal({ toast, activeTrip }, "ai");
        }
      });
    }
  }

  const $ = (id) => document.getElementById(id);

  let toastTimer;
  function toast(msg) {
    const el = $("toast");
    el.textContent = msg;
    el.classList.remove("hidden");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.add("hidden"), 2400);
  }

  function hapticLight() {
    if (window.TravelMobileNative && typeof TravelMobileNative.hapticLight === "function") {
      TravelMobileNative.hapticLight();
      return;
    }
    try {
      if (navigator.vibrate) navigator.vibrate(8);
    } catch (_) {}
  }

  function hapticOk() {
    if (window.TravelMobileNative && typeof TravelMobileNative.hapticOk === "function") {
      TravelMobileNative.hapticOk();
      return;
    }
    try {
      if (navigator.vibrate) navigator.vibrate([12, 30, 12]);
    } catch (_) {}
  }

  function showView() {
    const cur = activeTrip();
    const has = !!cur;
    $("empty-state").classList.toggle("hidden", has);
    $("trip-view").classList.toggle("hidden", !has);
    document.body.classList.toggle("has-active-trip", has);
    const shell = document.getElementById("app-shell");
    if (shell) {
      shell.classList.toggle("has-active-trip", has);
      if (window.innerWidth < 1100) {
        shell.classList.remove("mob-sidebar-open");
        const bd = $("mob-sidebar-backdrop");
        if (bd) bd.classList.add("hidden");
      }
    }
    const mobTitle = $("mob-top-title");
    if (mobTitle) {
      mobTitle.textContent = (cur && cur.title) || "旅途 · Fluid Travel";
    }
    if (has) {
      try {
        const autoCollapseOn = localStorage.getItem("travel_auto_collapse_config_v1") !== "0";
        const explicitOpen = localStorage.getItem(CONFIG_COLLAPSE_KEY) === "0";
        const hasRouteOrActs =
          (cur.destinations && cur.destinations.length > 0) ||
          (cur.days && cur.days.some((d) => d.activities && d.activities.length > 0));
        const isMob = window.innerWidth < 768;
        if (autoCollapseOn && !explicitOpen && (hasRouteOrActs || isMob)) {
          setConfigCollapsed(true, false);
        }
      } catch (_) {}
    }
  }

  function switchTab(name) {
    document.querySelectorAll(".tab").forEach((tab) => {
      tab.classList.toggle("active", tab.dataset.tab === name);
    });
    document.querySelectorAll(".panel").forEach((p) => {
      p.classList.toggle("active", p.id === "panel-" + name);
    });
    const mobNav = document.getElementById("mobile-bottom-tabs");
    const subTabs = ["split", "pack", "light", "gear", "lens", "buddy", "notes"];
    if (mobNav) {
      const targetMob = subTabs.includes(name)
        ? "more"
        : name === "days" && document.body.classList.contains("mob-view-map")
        ? "map"
        : name;
      mobNav.querySelectorAll(".m-tab").forEach((btn) => {
        btn.classList.toggle("active", btn.dataset.mobTab === targetMob);
      });
    }
    document.dispatchEvent(new CustomEvent("travel-tab-changed", { detail: { name } }));
    if (name === "days") {
      // 工作台布局切换后需 invalidate Leaflet 尺寸
      fillMapPickDaySelect(activeTrip());
      scheduleMapRefresh(true);
      setTimeout(() => {
        if (window.TravelMap && TravelMap.invalidate) TravelMap.invalidate();
        if ($("chk-map-pick") && $("chk-map-pick").checked) syncMapPickMode(true);
      }, 80);
    } else if ($("chk-map-pick") && $("chk-map-pick").checked) {
      // 离开日程页时暂停选点视觉（勾选保留，回来继续）
      if (window.TravelMap && TravelMap.setPickMode) TravelMap.setPickMode(false);
    }
    if (name === "overview") {
      if (activeTrip()) renderJourneySummary(activeTrip());
      loadWeather(false);
    }
    if (name === "light") refreshLightPanel();
    if (name === "gear") renderGear();
    if (name === "lens") updateLensUI();
    if (name === "buddy") renderBuddyBoard();
  }

  function getMapFocusDay() {
    const sel = $("map-focus-day");
    if (!sel || sel.value === "all" || sel.value === "") return undefined;
    const n = Number(sel.value);
    return Number.isFinite(n) ? n : undefined;
  }

  /**
   * 当前「工作城市/日」：添加景点、搜索、局部刷新默认只盯这一天
   * 优先：地图栏「选点目标日」→ 焦点日 → 第一个展开日 → 0
   */
  function getWorkingDayIndex(t) {
    const trip = t || activeTrip();
    if (!trip || !trip.days || !trip.days.length) return undefined;
    const pick = Number($("map-pick-day") && $("map-pick-day").value);
    if (Number.isFinite(pick) && pick >= 0 && pick < trip.days.length) return pick;
    const focus = getMapFocusDay();
    if (focus != null && focus >= 0 && focus < trip.days.length) return focus;
    const open = Object.keys(state.openDays || {}).find(
      (k) => state.openDays[k] && trip.days[Number(k)]
    );
    if (open != null) return Number(open);
    return 0;
  }

  let mapStatsTimer = null;
  /**
   * @param {boolean} force
   * @param {number|undefined} focusDay 只画某一天
   * @param {boolean} keepView 保持视角
   * @param {{ cityOnly?: boolean, allDays?: boolean }} [opts]
   *   - 默认只加载当前工作日/当前城市，不画其它地区
   *   - allDays:true 才画全程
   */
  function scheduleMapRefresh(force, focusDay, keepView, opts) {
    opts = opts || {};
    clearTimeout(mapRefreshTimer);
    mapRefreshTimer = setTimeout(async () => {
      const t = activeTrip();
      if (t && window.TravelMap) {
        const showCaution = !!($("chk-caution") && $("chk-caution").checked);
        const wantAll =
          opts.allDays === true ||
          opts.cityOnly === false ||
          (getMapFocusDay() == null &&
            $("map-focus-day") &&
            $("map-focus-day").value === "all" &&
            opts.allowAll === true);

        let fd = focusDay != null ? focusDay : getMapFocusDay();
        // 默认：强制只画「当前工作日」，绝不加载其它无关日/城
        if (!wantAll) {
          if (fd == null) fd = getWorkingDayIndex(t);
          if (fd == null && (t.days || []).length) fd = 0;
        } else {
          fd = getMapFocusDay(); // all → undefined
        }

        const dayCity =
          fd != null && t.days && t.days[fd]
            ? dayCityOf(t, t.days[fd]) || primaryCity(t) || ""
            : primaryCity(t) || "";

        await TravelMap.renderTripMap(t, {
          force: !!force,
          showCaution,
          photoOnly: !!($("chk-photo-only") && $("chk-photo-only").checked),
          focusDay: wantAll ? undefined : fd,
          keepView: !!keepView,
          cityOnly: !wantAll,
          lockCity: dayCity,
        });
        clearTimeout(mapStatsTimer);
        mapStatsTimer = setTimeout(() => {
          updateRouteStats(t);
        }, 450);
        if ($("chk-map-pick") && $("chk-map-pick").checked) {
          syncMapPickMode(true);
        }
      }
    }, force ? 40 : 180);
  }

  /** 填写地点后：只刷新该日城市地图（更快） */
  let mapEditDebounce = null;
  function scheduleMapRefreshFromPlaceEdit(dayIndex) {
    clearTimeout(mapEditDebounce);
    mapEditDebounce = setTimeout(() => {
      const di =
        dayIndex != null ? dayIndex : getWorkingDayIndex(activeTrip());
      scheduleMapRefresh(true, di, true, { cityOnly: true });
    }, 480);
  }

  /** 地图搜索最近一次选中结果 */
  let mapSearchHit = null;

  function fillMapFocusDaySelect(t) {
    const sel = $("map-focus-day");
    if (!sel) return;
    const prev = sel.value;
    const days = (t && t.days) || [];
    sel.innerHTML = "";
    const all = document.createElement("option");
    all.value = "all";
    all.textContent = "全部日";
    sel.appendChild(all);
    days.forEach((d, i) => {
      const o = document.createElement("option");
      o.value = String(i);
      o.textContent = "仅 D" + (i + 1) + (d.city ? " · " + d.city : "");
      sel.appendChild(o);
    });
    if (prev && [...sel.options].some((o) => o.value === prev)) sel.value = prev;
    else sel.value = "all";
  }

  function setConfigCollapsed(collapsed, persist = true) {
    const bar = $("config-rail");
    const body = $("config-bar-body");
    const btn = $("btn-config-collapse");
    if (bar) bar.classList.toggle("is-collapsed", !!collapsed);
    if (body) body.hidden = !!collapsed;
    if (btn) {
      btn.setAttribute("aria-expanded", collapsed ? "false" : "true");
      btn.textContent = collapsed ? "▾ 展开配置" : "▴ 收起";
      btn.title = collapsed ? "展开路线与日期配置" : "折叠配置，腾出下方空间";
    }
    if (persist) {
      try {
        localStorage.setItem(CONFIG_COLLAPSE_KEY, collapsed ? "1" : "0");
      } catch (_) {}
    }
    setTimeout(() => {
      if (window.TravelMap && TravelMap.invalidate) TravelMap.invalidate();
    }, 200);
  }

  function hasValidActCoords(act) {
    if (!act || act.coordStatus === "unresolved") return false;
    if (window.TravelGeo && TravelGeo.isValidLatLng) {
      return TravelGeo.isValidLatLng(act.lat, act.lng);
    }
    if (act.lat == null || act.lng == null || act.lat === "" || act.lng === "") return false;
    const la = Number(act.lat), ln = Number(act.lng);
    return Number.isFinite(la) && Number.isFinite(ln) && la >= -90 && la <= 90 && ln >= -180 && ln <= 180;
  }

  function getNavLinksForActivity(act, day, t) {
    const place = (act && act.place) || "";
    const city = dayCityOf(t, day) || primaryCityOf(t) || "";
    const q = [place, city].filter(Boolean).join(" ");
    const hasCoords = hasValidActCoords(act);
    if (window.TravelGeo && TravelGeo.buildNavLinks) {
      return TravelGeo.buildNavLinks(
        q || place || "目的地",
        hasCoords ? Number(act.lat) : null,
        hasCoords ? Number(act.lng) : null,
        (act && act.coordSystem) || "wgs84"
      );
    }
    const enc = encodeURIComponent(hasCoords ? `${act.lat},${act.lng}` : q || "目的地");
    return {
      amap: `https://uri.amap.com/search?keyword=${encodeURIComponent(q || place)}`,
      baidu: `https://api.map.baidu.com/geocoder?address=${encodeURIComponent(q || place)}&output=html`,
      google: `https://www.google.com/maps/search/?api=1&query=${enc}`,
      hasCoords,
    };
  }

  function openNavForActivity(act, day, t) {
    const place = (act && act.place) || "";
    const city = dayCityOf(t, day) || primaryCityOf(t) || "";
    const links = getNavLinksForActivity(act, day, t);
    if (!links.hasCoords && !place && !city) {
      toast("没有地点可导航");
      return;
    }
    const pref = window.TravelMap && TravelMap.getMapPrefs ? TravelMap.getMapPrefs().navApp : "all";
    if (pref && pref !== "all" && links[pref]) {
      window.open(links[pref], "_blank", "noopener,noreferrer");
      return;
    }
    const preferChina = /[\u4e00-\u9fa5]/.test(place + city) && !/东京|京都|大阪|首尔|曼谷|新加坡|巴黎|伦敦|纽约|罗马/.test(city);
    window.open(preferChina ? links.amap : links.google, "_blank", "noopener,noreferrer");
  }

  function primaryCityOf(t) {
    return primaryCity(t);
  }

  function fillMapPickDaySelect(t) {
    const sel = $("map-pick-day");
    if (!sel) return;
    const prev = sel.value;
    const days = (t && t.days) || [];
    sel.innerHTML = "";
    if (!days.length) {
      const o = document.createElement("option");
      o.value = "0";
      o.textContent = "D1";
      sel.appendChild(o);
      fillMapFocusDaySelect(t);
      return;
    }
    days.forEach((d, i) => {
      const o = document.createElement("option");
      o.value = String(i);
      const city = d.city ? " · " + d.city : "";
      o.textContent = "D" + (i + 1) + city;
      sel.appendChild(o);
    });
    if (prev !== "" && Number(prev) < days.length) sel.value = prev;
    else {
      // 默认当前展开的第一天
      const openIdx = Object.keys(state.openDays || {}).find(
        (k) => state.openDays[k]
      );
      sel.value =
        openIdx != null && Number(openIdx) < days.length ? String(openIdx) : "0";
    }
    fillMapFocusDaySelect(t);
  }

  function syncMapPickMode(keepOn) {
    if (!window.TravelMap || !TravelMap.setPickMode) return;
    const on =
      keepOn != null
        ? !!keepOn
        : !!( $("chk-map-pick") && $("chk-map-pick").checked );
    const pane = $("map-pane");
    if (pane) pane.classList.toggle("is-pick-mode", on);
    const foot = $("map-footnote");
    if (foot) {
      foot.textContent = on
        ? "选点中：点空白处添加站点 · 仅此时可拖动已有钉点微调 · 关掉「选点」后钉点锁定"
        : "地图内搜索景点，或勾选「选点」加点。平时钉点锁定防误触，只能删除/再添加。";
    }
    if (!on) {
      TravelMap.setPickMode(false);
      return;
    }
    TravelMap.setPickMode(true, async (lat, lng) => {
      const t = activeTrip();
      if (!t) {
        toast("请先打开行程");
        return;
      }
      if (!t.days || !t.days.length) {
        toast("请先添加日程天");
        return;
      }
      let di = Number($("map-pick-day") && $("map-pick-day").value);
      if (!Number.isFinite(di) || di < 0 || di >= t.days.length) di = 0;
      const day = t.days[di];
      toast("解析地点名…");
      let name = "";
      try {
        name = (await TravelMap.reverseGeocode(lat, lng)) || "";
      } catch (_) {}
      if (!name) {
        name = "地图点 " + lat.toFixed(4) + ", " + lng.toFixed(4);
      }
      const city = dayCityOf(t, day);
      withUndo(() => {
        if (!day.activities) day.activities = [];
        day.activities.push({
          time: "",
          place: name,
          note: "地图选点",
          lat: lat,
          lng: lng,
          _geoCity: city || "",
          _mapPinned: true,
        });
        touch(t);
      });
      state.openDays[di] = true;
      renderDays(t);
      renderOverview(t);
      scheduleMapRefresh(true, di);
      hapticOk();
      toast("已加入 D" + (di + 1) + " · " + name);
    });
  }

  function escapeHtml(s) {
    return String(s)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function toCNY(amount, currency) {
    const cur = currency || "CNY";
    const rate = cur === "CNY" ? 1 : Number(state.rates[cur]) || 1;
    return (Number(amount) || 0) * rate;
  }

  function formatMoney(n) {
    return Number(n || 0).toLocaleString("zh-CN", {
      maximumFractionDigits: 2,
      minimumFractionDigits: 0,
    });
  }

  // ---------- inspire / gacha ----------
  function parseInspirePrompt(text) {
    const t = (text || "").trim();

    // 统一走 parseInput 字面量解析（禁止市→区县模糊映射）
    let destinations = parseInput(t).map(literalStationLabel).filter(Boolean);

    if (!destinations.length) {
      let fallback = "";
      if (/厦门|三亚|青岛|沙滩|有海/.test(t)) fallback = "厦门";
      else if (/京都|和服|古都/.test(t)) fallback = "京都";
      else if (/东京|涩谷|动漫/.test(t)) fallback = "东京";
      else if (/成都|火锅|熊猫|川西/.test(t)) fallback = "成都";
      else if (/杭州|西湖/.test(t)) fallback = "杭州";
      else if (/义乌/.test(t)) fallback = "义乌";
      else if (/金华/.test(t)) fallback = "金华";
      else if (/北京|故宫|长城/.test(t)) fallback = "北京";
      else if (/上海|外滩/.test(t)) fallback = "上海";
      else if (/台北|臺北/.test(t)) fallback = "台北";
      else if (/香港|维港/.test(t)) fallback = "香港";
      else if (/发呆|慢|安静/.test(t)) fallback = "杭州";
      else fallback = "上海";
      destinations = [fallback];
    }
    // 字面量保留，不走 toProvinceCityLabel

    let days = 3;
    const dm = t.match(/(\d+)\s*[天日]/);
    if (dm) days = Math.min(30, Math.max(1, Number(dm[1])));
    else if (/周末/.test(t)) days = 2;
    else if (/一日|一天/.test(t)) days = 1;
    // 多城默认略加长
    if (destinations.length >= 2 && !dm && !/周末|一日|一天/.test(t)) {
      days = Math.max(days, destinations.length + 1);
    }

    let style = state.moodStyle || "balanced";
    if (/特种兵|赶|打卡很多|极限/.test(t)) style = "rush";
    else if (/深度|慢|发呆|逛逛/.test(t)) style = "deep";
    else if (/亲子|带娃|孩子/.test(t)) style = "family";
    else if (/吃|美食|拉面|火锅|烧肉/.test(t)) style = "food";
    else if (/拍|出片|ins|照片/.test(t)) style = "photo";

    let budgetHint = null;
    const bm = t.match(/预算\s*[¥￥]?\s*(\d+)/) || t.match(/(\d{3,5})\s*块/);
    if (bm) budgetHint = Number(bm[1]);

    const routeMode = /环线|绕一圈|闭环|回程回|自驾环/.test(t) ? "loop" : "linear";
    const destination = destinations.join(" → ");

    return { destination, destinations, days, style, budgetHint, routeMode, prompt: t };
  }

  function previewPlan() {
    const text = $("inspire-prompt").value.trim();
    $("plan-preview").hidden = !text;
    if (!text) return;
    const plan = parseInspirePrompt(text);
    $("plan-stops").value = plan.destination;
    $("plan-days").value = plan.days;
    $("plan-budget").value = plan.budgetHint || "";
    document.querySelectorAll("#mood-chips .chip").forEach(chip =>
      chip.classList.toggle("active", chip.dataset.style === plan.style));
  }

  function runGacha() {
    if (!window.TravelGenerator) {
      toast("灵感引擎未加载");
      return;
    }
    const parsed = parseInspirePrompt($("inspire-prompt").value);
    if (!$("plan-preview").hidden) {
      const stops = $("plan-stops").value.split(/→|->|[,，、]/).map(x => x.trim()).filter(Boolean);
      if (!stops.length) return $("plan-stops").focus();
      if (!$("plan-days").reportValidity() || !$("plan-budget").reportValidity()) return;
      parsed.destinations = stops;
      parsed.destination = stops.join(" → ");
      parsed.days = Number($("plan-days").value) || parsed.days;
      parsed.style = document.querySelector("#mood-chips .active").dataset.style;
      parsed.budgetHint = Number($("plan-budget").value) || null;
    }
    const deck = $("gacha-deck");
    deck.innerHTML =
      '<div class="gacha-loading">正在规划<span>.</span><span>.</span><span>.</span></div>';
    const orb = $("inspire-orb");
    orb.classList.add("is-spinning");
    hapticLight();

    let spinAnim = null;
    const slot = $("lottie-orb-slot");
    if (window.TravelLottie && slot) {
      slot.style.cssText =
        "position:fixed;left:50%;top:22%;width:120px;height:120px;margin-left:-60px;z-index:40;pointer-events:none";
      spinAnim = TravelLottie.playSpinIn(slot);
    }

    // 短延迟制造「抽出」仪式感
    setTimeout(() => {
      orb.classList.remove("is-spinning");
      if (spinAnim && spinAnim.destroy) spinAnim.destroy();
      if (slot) {
        slot.innerHTML = "";
        slot.style.cssText = "";
      }
      const gen = TravelGenerator.generateItinerary({
        destination: parsed.destination,
        destinations: parsed.destinations,
        days: parsed.days,
        style: parsed.style,
        startDate: fmtDate(new Date()),
        routeMode: parsed.routeMode || "linear",
      });

      if (parsed.budgetHint && gen.budget) {
        const sum = gen.budget.reduce((s, b) => s + (Number(b.amount) || 0), 0) || 1;
        const scale = parsed.budgetHint / sum;
        gen.budget.forEach((b) => {
          b.amount = Math.round((Number(b.amount) || 0) * scale);
          b.payer = "我";
        });
        gen.summary += ` 预算参考约 ¥${parsed.budgetHint}。`;
      } else {
        (gen.budget || []).forEach((b) => {
          b.payer = "我";
        });
      }

      lastGacha = gen;
      renderGachaCard(gen, parsed);
      hapticOk();
    }, 720);
  }

  function renderGachaCard(gen, parsed) {
    const deck = $("gacha-deck");
    deck.innerHTML = "";

    const burst = document.createElement("div");
    burst.className = "gacha-burst";
    deck.appendChild(burst);
    setTimeout(() => burst.remove(), 700);

    const stack = document.createElement("div");
    stack.className = "gacha-stack";
    stack.innerHTML = '<div class="gacha-ghost"></div><div class="gacha-ghost g2"></div>';

    const card = document.createElement("div");
    card.className = "gacha-card";
    const spots = (gen.days || [])
      .slice(0, 2)
      .map((d) => (d.activities || []).slice(0, 2).map((a) => a.place).join(" · "))
      .filter(Boolean)
      .join("  /  ");

    card.innerHTML =
      '<div class="gacha-shine"></div>' +
      "<h3></h3>" +
      '<div class="gacha-meta"></div>' +
      '<div class="gacha-preview"></div>' +
      '<div class="gacha-actions">' +
      '<button type="button" class="btn btn-ghost btn-sm" id="gacha-pass">丢弃</button>' +
      '<button type="button" class="btn btn-primary btn-sm" id="gacha-keep">收藏并查看日程</button>' +
      "</div>";
    card.querySelector("h3").textContent = gen.title;
    card.querySelector(".gacha-meta").textContent = [
      gen.destination,
      (parsed && parsed.days) + " 天",
      gen.routeMode === "loop" && (gen.destinations || []).length >= 2
        ? "环线"
        : (gen.destinations || []).length >= 2
          ? "多城"
          : "",
      (window.TravelGenerator.STYLE_META[gen.style] || {}).label || "",
    ]
      .filter(Boolean)
      .join(" · ");
    card.querySelector(".gacha-preview").textContent =
      spots || gen.summary || "收藏后可在画布里拖拽重排每一站。";

    stack.appendChild(card);
    deck.appendChild(stack);
    const hint = document.createElement("div");
    hint.className = "gacha-hint";
    hint.textContent = "左滑收藏，右滑丢弃";
    deck.appendChild(hint);
    deck.scrollIntoView({ block: "nearest", behavior: "smooth" });

    const dismiss = (dir) => {
      hapticLight();
      card.classList.add(dir === "left" ? "fly-left" : "fly-right");
      setTimeout(() => {
        if (dir === "left") {
          if (lastGacha) keepGacha(lastGacha);
        } else {
          deck.innerHTML = "";
          lastGacha = null;
          toast("已丢弃，可以调整偏好后重新生成");
        }
      }, 320);
    };

    $("gacha-pass").addEventListener("click", (e) => {
      e.stopPropagation();
      dismiss("right");
    });
    $("gacha-keep").addEventListener("click", (e) => {
      e.stopPropagation();
      dismiss("left");
    });

    bindGachaSwipe(card, dismiss);
  }

  function bindGachaSwipe(card, dismiss) {
    let startX = 0;
    let startY = 0;
    let dx = 0;
    let dragging = false;

    const onStart = (x, y) => {
      startX = x;
      startY = y;
      dx = 0;
      dragging = true;
      card.classList.add("is-dragging");
      card.style.transition = "none";
    };
    const onMove = (x, y) => {
      if (!dragging) return;
      dx = x - startX;
      const dy = y - startY;
      if (Math.abs(dy) > Math.abs(dx) && Math.abs(dy) > 24) {
        // 纵向滚动优先
        dragging = false;
        card.classList.remove("is-dragging");
        card.style.transform = "";
        return;
      }
      const rot = dx * 0.06;
      card.style.transform = `translateX(${dx}px) rotate(${rot}deg)`;
      card.style.opacity = String(Math.max(0.35, 1 - Math.abs(dx) / 280));
    };
    const onEnd = () => {
      if (!dragging) return;
      dragging = false;
      card.classList.remove("is-dragging");
      card.style.transition = "";
      if (dx > 90) dismiss("right");
      else if (dx < -90) dismiss("left");
      else {
        card.style.transform = "";
        card.style.opacity = "1";
      }
      dx = 0;
    };

    card.addEventListener("pointerdown", (e) => {
      if (e.target.closest("button")) return;
      card.setPointerCapture(e.pointerId);
      onStart(e.clientX, e.clientY);
    });
    card.addEventListener("pointermove", (e) => onMove(e.clientX, e.clientY));
    card.addEventListener("pointerup", onEnd);
    card.addEventListener("pointercancel", onEnd);
  }

  function keepGacha(gen) {
    const t = emptyTrip();
    Object.assign(t, {
      title: gen.title,
      destination: gen.destination,
      destinations: gen.destinations || [],
      routeMode: gen.routeMode || "linear",
      startDate: gen.startDate,
      endDate: gen.endDate,
      style: gen.style,
      summary: gen.summary,
      notes: gen.notes,
      days: gen.days,
      budget: gen.budget,
      pack: gen.pack,
      people: 2,
      companions: [],
      updatedAt: Date.now(),
    });
    normalizeTrip(t);
    state.trips.unshift(t);
    state.activeId = t.id;
    state.openDays = { 0: true };
    save();
    lastGacha = null;
    $("gacha-deck").innerHTML = "";
    if (window.TravelLottie) TravelLottie.playSuccessOverlay();
    renderAll();
    switchTab("days");
    hapticOk();
    toast("行程已收藏");
    scheduleMapRefresh(true);
  }

  // ---------- list / overview ----------
  function renderTripList() {
    const ul = $("trip-list");
    ul.innerHTML = "";
    const q = (state.search || "").trim().toLowerCase();
    const list = state.trips
      .slice()
      .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
      .filter((t) => {
        if (!q) return true;
        const blob = [
          t.title,
          t.destination,
          (t.destinations || []).join(" "),
          t.summary,
          t.style,
        ]
          .join(" ")
          .toLowerCase();
        return blob.includes(q);
      });
    if (!state.trips.length) {
      ul.innerHTML =
        '<li style="padding:10px 12px;color:var(--muted);font-size:0.82rem">还没有收藏</li>';
      return;
    }
    if (!list.length) {
      ul.innerHTML =
        '<li style="padding:10px 12px;color:var(--muted);font-size:0.82rem">无匹配行程</li>';
      return;
    }
    list.forEach((t) => {
      const li = document.createElement("li");
      const btn = document.createElement("button");
      btn.type = "button";
      if (t.id === state.activeId) btn.classList.add("active");
      btn.innerHTML = '<span class="t-name"></span><span class="t-sub"></span>';
      btn.querySelector(".t-name").textContent = t.title || "未命名";
      const lab =
        (window.TravelGenerator &&
          TravelGenerator.STYLE_META[t.style] &&
          TravelGenerator.STYLE_META[t.style].label) ||
        "";
      btn.querySelector(".t-sub").textContent =
        [pathLabelOf(t) || t.destination, t.startDate, lab].filter(Boolean).join(" · ");
      btn.addEventListener("click", () => {
        state.activeId = t.id;
        state.openDays = { 0: true };
        weatherCacheKey = "";
        weatherCityFilter = "all";
        save();
        renderAll();
        loadWeather(true);
        scheduleMapRefresh(true);
        hapticLight();
      });
      li.appendChild(btn);
      ul.appendChild(li);
    });
  }

  function renderWeatherCityTabs(cities) {
    const tabs = $("weather-city-tabs");
    if (!tabs) return;
    const multi = cities.length > 1;
    if (!multi) {
      tabs.hidden = true;
      tabs.innerHTML = "";
      weatherCityFilter = "all";
      return;
    }
    tabs.hidden = false;
    if (weatherCityFilter !== "all" && !cities.includes(weatherCityFilter)) {
      weatherCityFilter = "all";
    }
    const items = ["all"].concat(cities);
    tabs.innerHTML = "";
    items.forEach((c) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className =
        "weather-city-tab" + (weatherCityFilter === c ? " active" : "");
      btn.textContent = c === "all" ? "全部日程" : c;
      btn.addEventListener("click", () => {
        weatherCityFilter = c;
        // 仅重绘，不重新请求
        const t = activeTrip();
        if (t && t._weatherSlots) {
          paintWeatherSlots(t, t._weatherSlots, cities);
        } else {
          loadWeather(false);
        }
      });
      tabs.appendChild(btn);
    });
  }

  function paintWeatherSlots(t, slots, cities) {
    const box = $("weather-box");
    const hint = $("weather-hint");
    if (!box) return;
    renderWeatherCityTabs(cities);

    const filtered =
      weatherCityFilter === "all"
        ? slots
        : slots.filter((s) => s.city === weatherCityFilter);

    if (!filtered.length) {
      box.innerHTML =
        '<span class="hint-text">当前筛选下没有日程日，换个城市标签试试</span>';
      box.dataset.ready = "1";
      return;
    }

    const todayStr = fmtDate(new Date());
    box.innerHTML = filtered
      .slice(0, 16)
      .map((s) => {
        const w = s.weather;
        const isToday = s.date === todayStr;
        const cityBadge =
          cities.length > 1
            ? `<div class="w-city" title="当日城市">${escapeHtml(s.city)}</div>`
            : "";
        if (!w) {
          return `<div class="weather-chip${isToday ? " is-today" : ""}">
            <div class="w-day">${escapeHtml(s.label)}</div>
            ${cityBadge}
            <div class="w-date">${escapeHtml((s.date || "").slice(5))}</div>
            <div class="w-miss">暂无预报</div>
          </div>`;
        }
        const rain =
          w.rain != null ? `<div class="w-label">降水 ${w.rain}%</div>` : "";
        return `<div class="weather-chip${isToday ? " is-today" : ""}" title="${escapeHtml(
          s.city + " · " + s.date
        )}">
          <div class="w-day">${escapeHtml(s.label)}</div>
          ${cityBadge}
          <span class="w-emoji">${TravelGeo.weatherEmoji(w.code)}</span>
          <div class="w-date">${escapeHtml((s.date || "").slice(5))}</div>
          <div class="w-temp">${Math.round(w.tMin)}~${Math.round(w.tMax)}°</div>
          <div class="w-label">${escapeHtml(w.label || "")}</div>
          ${rain}
        </div>`;
      })
      .join("");
    box.dataset.ready = "1";

    if (hint) {
      if (cities.length > 1) {
        hint.textContent =
          weatherCityFilter === "all"
            ? "按日程日显示各城天气（Open-Meteo）· 点上方城市可筛选"
            : "仅显示「" + weatherCityFilter + "」相关日程日 · 点「全部日程」看全程";
      } else {
        hint.textContent = "Open-Meteo 免费预报 · 与行程日期对齐";
      }
    }
  }

  async function loadWeather(force) {
    const t = activeTrip();
    const box = $("weather-box");
    const tabs = $("weather-city-tabs");
    const hint = $("weather-hint");
    if (!box) return;

    if (!t) {
      box.innerHTML = '<span class="hint-text">打开行程后显示天气预报</span>';
      if (tabs) {
        tabs.hidden = true;
        tabs.innerHTML = "";
      }
      return;
    }

    const slots = buildTripWeatherSlots(t);
    let cities = [];
    slots.forEach((s) => {
      if (s.city && !cities.includes(s.city)) cities.push(s.city);
    });
    getDestinations(t).forEach((c) => {
      if (c && !cities.includes(c)) cities.push(c);
    });

    if (!cities.length) {
      box.innerHTML = '<span class="hint-text">填写目的地后显示天气预报</span>';
      if (tabs) {
        tabs.hidden = true;
        tabs.innerHTML = "";
      }
      if (hint) hint.textContent = "添加城市与日期后自动拉取（Open-Meteo）";
      lastWeatherDays = null;
      return;
    }

    if (!window.TravelMap || !window.TravelGeo) {
      box.innerHTML = '<span class="hint-text">天气模块未加载</span>';
      return;
    }

    const start = t.startDate || (slots[0] && slots[0].date) || fmtDate(new Date());
    const end =
      t.endDate ||
      (slots.length && slots[slots.length - 1].date) ||
      start;
    const planSig = slots.map((s) => s.date + ":" + s.city).join("|");
    const key = cities.join(",") + "|" + start + "|" + end + "|" + planSig;
    if (!force && key === weatherCacheKey && box.dataset.ready === "1" && t._weatherSlots) {
      paintWeatherSlots(t, t._weatherSlots, cities);
      return;
    }

    box.innerHTML =
      '<span class="hint-text">拉取天气中…' +
      (cities.length > 1 ? "（按城 " + cities.join("、") + "）" : "") +
      "</span>";
    if (tabs) tabs.hidden = cities.length <= 1;

    const results = await Promise.all(
      cities.map((c) => fetchCityWeatherRange(c, start, end, force))
    );
    const byCity = {};
    cities.forEach((c, i) => {
      if (results[i]) byCity[c] = results[i];
    });

    // 无日程槽时：用首城整段预报
    let filled = slots.slice();
    if (!filled.length) {
      const c0 = cities[0];
      const pack = byCity[c0];
      filled = (pack && pack.days ? pack.days : []).slice(0, 8).map((d, i) => ({
        date: d.date,
        city: c0,
        dayIndex: i,
        label: "D" + (i + 1),
        weather: d,
      }));
    } else {
      filled = filled.map((s) => {
        const pack = byCity[s.city];
        const w =
          pack && pack.days
            ? pack.days.find((d) => d.date === s.date) || null
            : null;
        return Object.assign({}, s, { weather: w });
      });
    }

    weatherCacheKey = key;
    const okCount = filled.filter((s) => s.weather).length;
    if (!okCount) {
      box.innerHTML =
        '<span class="hint-text">暂时拉不到天气，请检查网络后刷新</span>';
      box.dataset.ready = "0";
      lastWeatherDays = null;
      t._weatherDays = null;
      t._weatherSlots = null;
      renderPackSuggestions(t);
      return;
    }

    lastWeatherDays = filled
      .filter((s) => s.weather)
      .map((s) =>
        Object.assign({}, s.weather, { city: s.city, dayLabel: s.label })
      );
    t._weatherDays = lastWeatherDays;
    t._weatherSlots = filled;
    t._weatherByCity = byCity;

    paintWeatherSlots(t, filled, cities);
    renderPackSuggestions(t);
  }

  function renderOverview(t) {
    normalizeTrip(t);
    $("trip-title").value = t.title || "";
    renderDestChips(t);
    $("trip-start").value = t.startDate || "";
    $("trip-end").value = t.endDate || "";
    $("trip-people").value = t.people || 1;
    $("trip-style").value = t.style || "balanced";
    $("trip-summary").value = t.summary || "";
    $("trip-notes").value = t.notes || "";
    if ($("trip-mood")) $("trip-mood").value = t.mood || "✨";

    // 有站序时以 stayDays 合计驱动返回日与 DAYS
    if ((t.destinations || []).length) {
      syncTripDatesFromStayDays(t);
    }
    const days = dayCount(t.startDate, t.endDate);
    $("stat-days").textContent = days ? String(days) : "—";
    let acts = 0;
    (t.days || []).forEach((d) => {
      acts += (d.activities || []).length;
    });
    $("stat-acts").textContent = String(acts);
    const budgetSum = (t.budget || []).reduce((s, b) => s + toCNY(b.amount, b.currency), 0);
    $("stat-budget").textContent = "¥" + formatMoney(budgetSum);
    const pack = t.pack || [];
    $("stat-pack").textContent = `${pack.filter((p) => p.done).length}/${pack.length}`;

    document.querySelectorAll("#quick-tips input[data-tip]").forEach((inp) => {
      inp.checked = !!(t.tips && t.tips[inp.getAttribute("data-tip")]);
    });

    renderJourneySummary(t);
    renderProgress(t, budgetSum, acts);
    renderReminds(t);
  }

  function renderJourneySummary(t) {
    const now = new Date();
    const today = fmtDate(now);
    const days = t.days || [];
    const route = $("journey-route");
    const cities = getDestinations(t);
    route.hidden = cities.length < 2;
    route.replaceChildren(...cities.map(city => {
      const label = document.createElement("span");
      label.textContent = city;
      return label;
    }));
    const stops = days.flatMap(day => (day.activities || [])
      .filter(a => a.place).map(act => ({ day, act })));
    const next = stops.find(({day, act}) => day.date > today ||
      (day.date === today && (parseTimeToMin(act.time) ?? 1440) >= now.getHours()*60 + now.getMinutes()));
    const stop = next || stops[0];
    const date = stop?.day.date || t.startDate;
    $("bento-cal-ym").textContent = date ? date.slice(0, 7).replace("-", " / ") : "未定日期";
    $("bento-cal-day").textContent = date ? date.slice(8) : "—";
    $("bento-cal-next").textContent = stop
      ? [next ? "下一站" : "首站", stop.act.time, stop.act.place].filter(Boolean).join(" · ")
      : "还没有安排站点";
    $("next-stop").textContent = stop ? "开始导航" : "安排日程";
    $("next-stop").onclick = () => stop ? openNavForActivity(stop.act, stop.day, t) : switchTab("days");
    const coords = stop && hasValidActCoords(stop.act)
      ? [Number(stop.act.lat), Number(stop.act.lng)]
      : window.TravelMap?.knownCityCenter?.(stop?.day.city || primaryCity(t));
    const events = coords && date && window.TravelAstro?.solarEvents(...coords, date);
    const sunset = events?.sunset;
    const valid = sunset && Number.isFinite(sunset.getTime());
    $("bento-dial-hand").hidden = !valid;
    $("bento-dial-city").textContent = valid ? "日落" : "光影";
    $("bento-dial-meta").textContent = valid
      ? "日落 " + TravelAstro.fmtHM(sunset) + " · 设备时间" : "定位后显示日落";
    if (valid) $("bento-dial-hand").style.transform =
      "rotate(" + (sunset.getHours() * 30 + sunset.getMinutes() / 2) + "deg)";
  }

  function renderProgress(t, budgetSum, acts) {
    const tipKeys = ["visa", "ticket", "hotel", "ins", "weather", "map"];
    const tipsDone = tipKeys.filter((k) => t.tips && t.tips[k]).length;
    const tipsPct = Math.round((tipsDone / tipKeys.length) * 100);

    const pack = t.pack || [];
    const packPct = pack.length
      ? Math.round((pack.filter((p) => p.done).length / pack.length) * 100)
      : 0;

    const budget = t.budget || [];
    const paidSum = budget.reduce(
      (s, b) => s + (b.paid ? toCNY(b.amount, b.currency) : 0),
      0
    );
    const paidPct =
      budgetSum > 0 ? Math.round((paidSum / budgetSum) * 100) : 0;

    // 日程丰满：有站点数的天 / 总天数，且平均每天至少 2 站算满分贡献
    const dayN = Math.max(1, (t.days && t.days.length) || 0);
    let rich = 0;
    (t.days || []).forEach((d) => {
      const n = (d.activities || []).filter((a) => (a.place || "").trim()).length;
      rich += Math.min(1, n / 3);
    });
    const daysPct = dayN ? Math.round((rich / dayN) * 100) : 0;

    setProg("tips", tipsPct);
    setProg("pack", packPct);
    setProg("paid", paidPct);
    setProg("days", daysPct);
    $("bento-bar-paid").style.width = $("paid-percent").textContent = paidPct + "%";
    $("bento-bar-pack").style.width = $("pack-percent").textContent = packPct + "%";

    const avg = Math.round((tipsPct + packPct + paidPct + daysPct) / 4);
    const hint = $("prog-hint");
    if (hint) {
      if (avg >= 80) hint.textContent = "完成度很高，可以安心出发了 ✨";
      else if (avg >= 45) hint.textContent = "骨架有了，继续补行李和预算会更稳。";
      else hint.textContent = "完善清单与日程，完成度会自己涨。";
    }

    const people = Math.max(1, Number(t.people) || 1);
    const companions = 1 + (t.companions || []).length;
    const headcount = Math.max(people, companions);
    const per = budgetSum / headcount;
    const pp = $("per-person-hint");
    if (pp) {
      pp.textContent = budgetSum
        ? `人均约 ¥${formatMoney(per)}（按 ${headcount} 人：人数设定与旅伴取较大值）`
        : "";
    }
  }

  function setProg(key, pct) {
    const label = $("prog-" + key);
    const bar = $("prog-" + key + "-bar");
    if (label) label.textContent = pct + "%";
    if (bar) bar.style.width = Math.max(0, Math.min(100, pct)) + "%";
  }

  function parseTimeToMin(s) {
    if (!s || !String(s).includes(":")) return null;
    const p = String(s).trim().split(":");
    const h = Number(p[0]);
    const m = Number(p[1]);
    if (Number.isNaN(h) || Number.isNaN(m)) return null;
    return h * 60 + m;
  }

  /** 返回有时间冲突的 activity 下标集合 */
  function findTimeConflicts(activities) {
    const bad = new Set();
    const list = activities || [];
    const timed = list
      .map((a, i) => ({ i, t: parseTimeToMin(a.time) }))
      .filter((x) => x.t != null)
      .sort((a, b) => a.t - b.t);
    for (let k = 1; k < timed.length; k++) {
      if (timed[k].t === timed[k - 1].t) {
        bad.add(timed[k].i);
        bad.add(timed[k - 1].i);
      } else if (timed[k].t - timed[k - 1].t < 30) {
        // 间隔 < 30 分钟：软冲突
        bad.add(timed[k].i);
        bad.add(timed[k - 1].i);
      }
    }
    return bad;
  }

  function isToday(dateStr) {
    if (!dateStr) return false;
    return dateStr === fmtDate(new Date());
  }

  function renderReminds(t) {
    const ul = $("remind-list");
    if (!ul) return;
    if (!t.reminds) t.reminds = [];
    ul.innerHTML = "";
    if (!t.reminds.length) {
      ul.innerHTML =
        '<li class="hint-text" style="list-style:none">还没有提醒，可添加「取票 / 充值 / 预约确认」等</li>';
      return;
    }
    t.reminds.forEach((r, i) => {
      const li = document.createElement("li");
      li.className = "remind-item" + (r.done ? " done" : "");
      const chk = document.createElement("input");
      chk.type = "checkbox";
      chk.checked = !!r.done;
      chk.addEventListener("change", () => {
        r.done = chk.checked;
        touch(t);
        renderReminds(t);
      });
      const span = document.createElement("span");
      span.textContent = r.text || "";
      const del = document.createElement("button");
      del.type = "button";
      del.className = "btn-icon";
      del.textContent = "×";
      del.addEventListener("click", () => {
        withUndo(() => {
          t.reminds.splice(i, 1);
          touch(t);
        });
        renderReminds(t);
      });
      li.append(chk, span, del);
      ul.appendChild(li);
    });
  }

  function buildShareText(t) {
    const mood = t.mood || "✨";
    const lines = [];
    lines.push(`${mood} ${t.title || "旅程"}`);
    const path = pathLabelOf(t) || "—";
    const modeTag =
      t.routeMode === "loop" && getDestinations(t).length >= 2 ? " · 环线" : "";
    lines.push(
      `📍 ${path}${modeTag} · ${t.startDate || "?"} ~ ${t.endDate || "?"}`
    );
    lines.push("");
    (t.days || []).forEach((d, di) => {
      const cityTag = d.city ? ` · ${d.city}` : "";
      lines.push(
        `【D${di + 1}${d.date ? " " + d.date : ""}${cityTag}】${d.title || ""}`
      );
      (d.activities || []).slice(0, 6).forEach((a) => {
        if (!(a.place || "").trim()) return;
        lines.push(`· ${a.time || ""} ${a.place}`.trim());
      });
      if (d.note) lines.push(`备注：${d.note}`);
      lines.push("");
    });
    const sum = (t.budget || []).reduce((s, b) => s + toCNY(b.amount, b.currency), 0);
    if (sum) lines.push(`💰 预算约 ¥${formatMoney(sum)}`);
    lines.push("—— 来自 旅途 Fluid Travel");
    return lines.join("\n");
  }

  function openExportPreview(opts) {
    opts = opts || {};
    const snapshot = String(opts.content || "");
    const title = opts.title || "导出前预览";
    const filename = opts.filename || "export.txt";
    const mime = opts.mime || "text/plain;charset=utf-8";
    const isHtml = !!opts.isHtml;
    const isCopyOnly = !!opts.isCopyOnly;

    let mask = $("export-preview-mask");
    if (!mask) {
      mask = document.createElement("div");
      mask.id = "export-preview-mask";
      mask.className = "modal-mask hidden";
      mask.innerHTML =
        `<div class="modal modal-wide" role="dialog" aria-labelledby="exp-prev-title">` +
        `<div class="modal-head-row"><h2 id="exp-prev-title"></h2>` +
        `<button type="button" class="btn btn-ghost btn-sm" id="exp-prev-x">关闭</button></div>` +
        `<p class="export-preview-meta" id="exp-prev-meta"></p>` +
        `<div id="exp-prev-slot"></div>` +
        `<div class="modal-actions">` +
        `<button type="button" class="btn btn-ghost" id="exp-prev-cancel">取消</button>` +
        `<button type="button" class="btn btn-ghost" id="exp-prev-copy">📋 复制内容</button>` +
        `<button type="button" class="btn btn-primary" id="exp-prev-ok">⬇️ 确认导出</button>` +
        `</div></div>`;
      document.body.appendChild(mask);
      const closePrev = () => mask.classList.add("hidden");
      mask.querySelector("#exp-prev-x").onclick = closePrev;
      mask.querySelector("#exp-prev-cancel").onclick = closePrev;
      mask.addEventListener("click", (e) => {
        if (e.target === mask) closePrev();
      });
    }

    mask.querySelector("#exp-prev-title").textContent = "导出预览 · " + title;
    const kb = Math.max(1, Math.round((snapshot.length * 2) / 1024));
    const lines = snapshot.split(/\r?\n/).length;
    mask.querySelector("#exp-prev-meta").textContent = isCopyOnly
      ? `共 ${snapshot.length} 字 · ${lines} 行（确认后复制到剪贴板）`
      : `文件名：${filename} · 约 ${kb} KB · ${lines} 行（预览无误后再点击确认导出）`;

    const slot = mask.querySelector("#exp-prev-slot");
    slot.innerHTML = "";
    if (isHtml) {
      const iframe = document.createElement("iframe");
      iframe.className = "export-preview-frame";
      iframe.setAttribute("sandbox", "");
      iframe.setAttribute("referrerpolicy", "no-referrer");
      const safePreviewHtml = snapshot
        .replace(/<script[\s\S]*?<\/script>/gi, "")
        .replace(/<link[^>]+href=["']https?:\/\/[^"']+["'][^>]*>/gi, "");
      iframe.srcdoc = safePreviewHtml;
      slot.appendChild(iframe);
    } else {
      const pre = document.createElement("pre");
      pre.className = "export-preview-pre";
      pre.textContent = snapshot;
      slot.appendChild(pre);
    }

    const okBtn = mask.querySelector("#exp-prev-ok");
    const copyBtn = mask.querySelector("#exp-prev-copy");
    okBtn.textContent = isCopyOnly ? "📋 确认复制" : "⬇️ 确认导出文件";
    copyBtn.style.display = isCopyOnly ? "none" : "";

    copyBtn.onclick = async () => {
      try {
        await navigator.clipboard.writeText(snapshot);
        toast("已复制预览内容到剪贴板");
      } catch (_) {
        toast("复制失败，请手动在预览框内全选复制");
      }
    };
    okBtn.onclick = async () => {
      if (isCopyOnly) {
        try {
          await navigator.clipboard.writeText(snapshot);
          toast("行程摘要已复制，可粘贴到微信");
          hapticOk();
        } catch (_) {
          toast("复制失败，请手动复制");
        }
      } else if (window.TravelExport && TravelExport.downloadText) {
        try {
          await TravelExport.downloadText(filename, snapshot, mime);
          if (opts.onAfterDownload) opts.onAfterDownload();
          toast(opts.doneToast || "已导出 " + filename);
          hapticOk();
        } catch (err) {
          toast("导出已取消或失败：" + ((err && err.message) || "请重试"));
          return;
        }
      }
      mask.classList.add("hidden");
    };

    mask.classList.remove("hidden");
  }

  async function copyShare(t) {
    const text = buildShareText(t);
    openExportPreview({
      title: "文字摘要",
      content: text,
      isCopyOnly: true,
    });
  }

  const NOTE_TPL = {
    booking:
      "【预订】\n- 机票/高铁：\n- 酒店：\n- 门票预约：\n- 确认号：\n",
    meet: "【集合】\n- 时间：\n- 地点：\n- 负责人：\n- 迟到联系：\n",
    alert: "【注意】\n- 饮食禁忌：\n- 过敏：\n- 紧急联系人：\n- 其他：\n",
  };

  function renderDays(t) {
    const box = $("days-container");
    box.innerHTML = "";
    fillMapPickDaySelect(t);
    const days = t.days || [];
    if (!days.length) {
      box.innerHTML =
        '<p class="hint-text">点击「＋ 一天」添加日程，或在「更多」中设置路线和日期。</p>';
      return;
    }
    days.forEach((day, di) => {
      const open = !!state.openDays[di];
      const card = document.createElement("div");
      card.className = "day-card" + (open ? " is-open" : "");

      const head = document.createElement("div");
      head.className = "day-head";
      const badge = document.createElement("span");
      badge.className = "day-badge";
      badge.textContent = "D" + (di + 1);
      const titleIn = document.createElement("input");
      titleIn.value = day.title || "";
      titleIn.placeholder = "这一天的情绪标题";
      titleIn.addEventListener("click", (e) => e.stopPropagation());
      titleIn.addEventListener("input", () => {
        day.title = titleIn.value;
        touch(t);
      });
      const sum = document.createElement("span");
      sum.className = "day-summary";
      const n = (day.activities || []).length;
      sum.textContent = n + " 站 · " + (day.date || "未标日期");
      if (day.city) {
        const cityPill = document.createElement("span");
        cityPill.className = "day-city-pill";
        cityPill.textContent = day.city;
        sum.appendChild(document.createTextNode(" "));
        sum.appendChild(cityPill);
      }
      const dateIn = document.createElement("input");
      dateIn.type = "date";
      dateIn.value = day.date || "";
      dateIn.style.maxWidth = "140px";
      dateIn.addEventListener("click", (e) => e.stopPropagation());
      dateIn.addEventListener("change", () => {
        day.date = dateIn.value;
        touch(t);
        renderDays(t);
      });

      // 当日城市（选项去重；路径站序本身可重复途经）
      const dests = getDestinations(t);
      const citySel = document.createElement("select");
      citySel.className = "day-city-select";
      citySel.title = "当日所在城市";
      const cityOpts = uniqueCitiesOf(dests);
      if (day.city && !cityOpts.includes(day.city)) cityOpts.push(day.city);
      if (!cityOpts.length) cityOpts.push("");
      cityOpts.forEach((c) => {
        const o = document.createElement("option");
        o.value = c;
        o.textContent = c || "城市";
        citySel.appendChild(o);
      });
      citySel.value = day.city || cityOpts[0] || "";
      citySel.addEventListener("click", (e) => e.stopPropagation());
      citySel.addEventListener("change", () => {
        day.city = citySel.value;
        // 换城后清掉旧坐标钉，强制按新城市重新地理编码
        if (window.TravelMap && TravelMap.clearDayGeoPins) {
          TravelMap.clearDayGeoPins(day);
        } else if (day.activities) {
          day.activities.forEach((a) => {
            delete a.lat;
            delete a.lng;
            delete a._geoCity;
          });
        }
        touch(t);
        renderDays(t);
        scheduleMapRefresh(true, di);
        weatherCacheKey = "";
        loadWeather(false);
        toast(
          "D" +
            (di + 1) +
            " 已切换到 " +
            (day.city || "—") +
            "，地图按新城市重定位"
        );
      });

      const tools = document.createElement("div");
      tools.className = "day-tools";
      tools.addEventListener("click", (e) => e.stopPropagation());

      const btnToggle = document.createElement("button");
      btnToggle.type = "button";
      btnToggle.className = "btn-icon day-toggle-btn";
      btnToggle.setAttribute("aria-expanded", open ? "true" : "false");
      btnToggle.setAttribute(
        "aria-label",
        open ? "折叠 D" + (di + 1) : "展开 D" + (di + 1)
      );
      btnToggle.title = open ? "折叠本日" : "展开本日";
      // Chevron：统一用 ▾，展开时旋转朝上；字形居中与其它工具钮一致
      btnToggle.innerHTML =
        '<span class="day-chevron' +
        (open ? " is-open" : "") +
        '" aria-hidden="true">▾</span>';
      btnToggle.addEventListener("click", (e) => {
        e.stopPropagation();
        state.openDays[di] = !state.openDays[di];
        hapticLight();
        renderDays(t);
      });

      const btnUp = miniBtn("↑", "上移整日", () => moveDay(t, di, -1));
      const btnDown = miniBtn("↓", "下移整日", () => moveDay(t, di, 1));
      const btnCopy = miniBtn("⧉", "复制这一天", () => duplicateDay(t, di));
      const btnOpt = miniBtn("◎", "优化本日顺序", () => optimizeDay(t, di));
      const delDay = document.createElement("button");
      delDay.type = "button";
      delDay.className = "btn-icon";
      delDay.title = "删除这一天";
      delDay.textContent = "×";
      delDay.addEventListener("click", (e) => {
        e.stopPropagation();
        if (!confirm("折掉这一天？")) return;
        withUndo(() => {
          t.days.splice(di, 1);
          touch(t);
        });
        renderDays(t);
        renderOverview(t);
        scheduleMapRefresh(true);
      });
      const editDay = miniBtn("编辑", "修改日期、城市和日程顺序", () => {
        const active = head.classList.toggle("edit-day");
        editDay.textContent = active ? "完成" : "编辑";
        editDay.setAttribute("aria-expanded", String(active));
      });
      editDay.classList.add("edit-day-btn");
      editDay.setAttribute("aria-expanded", "false");
      tools.append(btnToggle, editDay, btnUp, btnDown, btnCopy, btnOpt, delDay);
      head.append(badge, titleIn, sum, dateIn);
      if (dests.length > 1 || day.city) head.appendChild(citySel);
      head.appendChild(tools);
      // 点击 Header（非工具/输入）折叠展开
      head.addEventListener("click", (e) => {
        if (
          e.target.closest(
            "input, select, textarea, button, .day-tools, a"
          )
        ) {
          return;
        }
        state.openDays[di] = !state.openDays[di];
        hapticLight();
        renderDays(t);
      });

      const conflicts = findTimeConflicts(day.activities || []);
      if (conflicts.size) {
        const badgeC = document.createElement("span");
        badgeC.className = "conflict-badge";
        badgeC.textContent = "时间紧/冲突";
        badgeC.title = "有站点时间相同或间隔不足 30 分钟";
        sum.appendChild(badgeC);
      }
      if (isToday(day.date)) {
        const today = document.createElement("span");
        today.className = "today-pill";
        today.textContent = "今天";
        sum.appendChild(document.createTextNode(" "));
        sum.appendChild(today);
      }

      const body = document.createElement("div");
      body.className = "day-body";

      // 光影色条常驻
      const lightBand = document.createElement("div");
      lightBand.className = "day-light-strip";
      lightBand.title = "当日光影节奏示意（详见「光影」页精确时刻）";
      body.appendChild(lightBand);

      const list = document.createElement("div");
      list.className = "act-list";
      list.dataset.dayIndex = String(di);
      (day.activities || []).forEach((act, ai) => {
        list.appendChild(activityRow(t, day, act, ai, di, conflicts.has(ai)));
      });
      bindActListDnD(list, t, di);
      body.appendChild(list);

      const dayNote = document.createElement("textarea");
      dayNote.className = "day-note";
      dayNote.placeholder = "这一天的备注：集合点、预约号、避雷…";
      dayNote.value = day.note || "";
      dayNote.addEventListener("click", (e) => e.stopPropagation());
      dayNote.addEventListener("input", () => {
        day.note = dayNote.value;
        touch(t);
      });
      body.appendChild(dayNote);

      const qe = document.createElement("div");
      qe.className = "day-quick-expense";
      qe.innerHTML =
        '<span class="hint-text" style="margin:0">快捷记账</span>' +
        '<input type="number" min="0" step="1" placeholder="金额" class="qe-amt" style="width:88px" />' +
        '<input type="text" placeholder="说明" class="qe-note" style="width:120px" />' +
        '<select class="qe-cat"><option>餐饮</option><option>交通</option><option>门票</option><option>购物</option><option>其他</option></select>' +
        '<button type="button" class="btn btn-primary btn-sm qe-go">记入 D' +
        (di + 1) +
        "</button>";
      qe.addEventListener("click", (e) => e.stopPropagation());
      qe.querySelector(".qe-go").addEventListener("click", () => {
        const amount = Number(qe.querySelector(".qe-amt").value) || 0;
        const note = qe.querySelector(".qe-note").value.trim();
        const category = qe.querySelector(".qe-cat").value;
        if (!amount && !note) {
          toast("填个金额或说明");
          return;
        }
        withUndo(() => {
          if (!t.budget) t.budget = [];
          t.budget.push({
            dayIndex: di,
            category,
            note: note || "D" + (di + 1) + " 花费",
            amount,
            currency: "CNY",
            paid: true,
            payer: "我",
          });
          touch(t);
        });
        qe.querySelector(".qe-amt").value = "";
        qe.querySelector(".qe-note").value = "";
        renderBudget(t);
        renderOverview(t);
        renderSplit(t);
        toast("已记入预算 · D" + (di + 1));
        hapticOk();
      });
      body.appendChild(qe);

      const actions = document.createElement("div");
      actions.className = "day-actions";
      const addAct = document.createElement("button");
      addAct.type = "button";
      addAct.className = "btn btn-ghost btn-sm";
      addAct.textContent = "＋ 加一站";
      addAct.addEventListener("click", (e) => {
        e.stopPropagation();
        if (!day.activities) day.activities = [];
        day.activities.push({ time: "", place: "", note: "" });
        state.openDays[di] = true;
        touch(t);
        renderDays(t);
        renderOverview(t);
      });
      actions.appendChild(addAct);
      body.appendChild(actions);

      card.append(head, body);
      box.appendChild(card);
    });
  }

  const editingStops = new WeakSet();

  function activityRow(t, day, act, ai, di, hasConflict) {
    const row = document.createElement("div");
    row._actRef = act;
    row.dataset.dayIndex = String(di);
    row.dataset.actIndex = String(ai);
    row.className =
      "act-row" +
      (hasConflict ? " has-conflict" : "") +
      (act.isPhotoSpot ? " is-photo-spot" : "") +
      (act._mapPinned && hasValidActCoords(act) ? " has-map-pin" : "");
    row.draggable = true;
    row.dataset.index = String(ai);

    row.addEventListener("mouseenter", () => {
      if (window.TravelMap && TravelMap.highlightActivity) {
        TravelMap.highlightActivity(di, ai, true);
      }
    });
    row.addEventListener("mouseleave", () => {
      if (window.TravelMap && TravelMap.highlightActivity) {
        TravelMap.highlightActivity(di, ai, false);
      }
    });

    // —— 主行：站点名称 | 时间 | 备注 | 操作 ——
    const main = document.createElement("div");
    main.className = "act-row-main";

    const handle = document.createElement("span");
    handle.className = "drag-handle";
    handle.title = "拖拽排序";
    handle.textContent = "⋮⋮";
    handle.addEventListener("click", (e) => e.stopPropagation());

    const placeField = document.createElement("label");
    placeField.className = "act-field act-field-place";
    placeField.innerHTML = '<span class="act-field-lab">站点</span>';
    const place = document.createElement("input");
    place.placeholder = "地点 / 景点名";
    place.value = act.place || "";
    place.addEventListener("input", () => {
      act.place = place.value;
      act._mapPinned = false;
      delete act.lat;
      delete act.lng;
      delete act._geoCity;
      touch(t);
      // 只刷新当日城市，不全行程重编
      scheduleMapRefreshFromPlaceEdit(di);
    });
    place.addEventListener("change", () => {
      scheduleMapRefresh(true, di, true, { cityOnly: true });
    });
    placeField.appendChild(place);

    const timeField = document.createElement("label");
    timeField.className = "act-field act-field-time";
    timeField.innerHTML = '<span class="act-field-lab">时间</span>';
    const time = document.createElement("input");
    time.placeholder = "HH:MM";
    time.value = act.time || "";
    time.addEventListener("input", () => {
      act.time = time.value;
      touch(t);
    });
    time.addEventListener("blur", () => {
      if (!window.TravelAstro || !lastAstro) return;
      const r = TravelAstro.snapToMagicHour(time.value, lastAstro, 18);
      if (r.snapped) {
        act.time = r.hm;
        time.value = r.hm;
        touch(t);
        shutterClick();
        toast("已磁吸到「" + r.label + "」" + r.hm);
        renderDays(t);
      }
    });
    timeField.appendChild(time);

    const noteField = document.createElement("label");
    noteField.className = "act-field act-field-note";
    noteField.innerHTML = '<span class="act-field-lab">备注</span>';
    const note = document.createElement("input");
    note.placeholder = "预约 / 避雷 / 提示";
    note.value = act.note || "";
    note.addEventListener("input", () => {
      act.note = note.value;
      touch(t);
    });
    noteField.appendChild(note);

    const actions = document.createElement("div");
    actions.className = "act-field-actions";
    const spotBtn = document.createElement("button");
    spotBtn.type = "button";
    spotBtn.className = "btn-icon act-spot-btn" + (act.isPhotoSpot ? " is-active" : "");
    spotBtn.title = "切换为摄影点位（展开机位朝向、焦段、SunCalc光影与投票）";
    spotBtn.textContent = "📷";
    spotBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      act.isPhotoSpot = !act.isPhotoSpot;
      if (act.isPhotoSpot && window.TravelPhotoSpot && TravelPhotoSpot.ensurePhotoSpotDefaults) {
        TravelPhotoSpot.ensurePhotoSpotDefaults(act);
      }
      touch(t);
      renderDays(t);
      scheduleMapRefresh(true);
    });
    const locateBtn = document.createElement("button");
    locateBtn.type = "button";
    locateBtn.className = "btn-icon act-loc-btn";
    locateBtn.title = "在地图定位此站点";
    locateBtn.textContent = "🎯";
    locateBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      if (window.TravelMap && TravelMap.focusActivity) {
        if (window.innerWidth < 768 && hasValidActCoords(act)) {
          document.querySelector('[data-mob-tab="map"]').click();
          setTimeout(() => TravelMap.focusActivity(di, ai), 150);
          return;
        }
        if (!TravelMap.focusActivity(di, ai)) {
          toast("该站尚无真实坐标，可点地图选点或搜索补充");
        }
      }
    });
    const navBtn = document.createElement("button");
    navBtn.type = "button";
    navBtn.className = "btn-icon act-nav-btn";
    navBtn.title = "在地图中打开导航";
    navBtn.textContent = "↗";
    navBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      openNavForActivity(act, day, t);
    });
    const del = document.createElement("button");
    del.type = "button";
    del.className = "btn-icon";
    del.title = "删除此站";
    del.textContent = "×";
    del.addEventListener("click", () => {
      day.activities.splice(ai, 1);
      touch(t);
      renderDays(t);
      renderOverview(t);
      scheduleMapRefresh(true);
    });
    const syncCoordBadges = () => {
      actions.querySelectorAll(".act-pin-badge,.act-unresolved-badge").forEach((n) => n.remove());
      const valid = hasValidActCoords(act);
      row.classList.toggle("has-map-pin", !!(act._mapPinned && valid));
      if (act._mapPinned && valid) {
        const pinBadge = document.createElement("span");
        pinBadge.className = "act-pin-badge";
        pinBadge.title = Number(act.lat).toFixed(5) + ", " + Number(act.lng).toFixed(5);
        pinBadge.textContent = "📌";
        actions.insertBefore(pinBadge, spotBtn);
      } else if ((act.place || act.coordStatus === "unresolved") && !valid) {
        const unres = document.createElement("span");
        unres.className = "act-unresolved-badge";
        unres.title = "未匹配到真实坐标，可点地图选点或在地图搜索栏补充定位";
        unres.textContent = "待定位";
        actions.insertBefore(unres, spotBtn);
      }
    };
    actions.append(spotBtn, locateBtn, navBtn, del);
    syncCoordBadges();

    main.append(handle, placeField, timeField, noteField, actions);

    // —— 副行：时间拨轮 + 经纬度 ——
    const extra = document.createElement("div");
    extra.className = "act-row-extra";

    const dialWrap = document.createElement("label");
    dialWrap.className = "act-field act-field-dial";
    dialWrap.innerHTML = '<span class="act-field-lab">时刻拨轮</span>';
    const dial = document.createElement("input");
    dial.type = "range";
    dial.className = "act-time-dial";
    dial.min = "0";
    dial.max = "1439";
    dial.value = String(
      window.TravelAstro && TravelAstro.parseHM(act.time) != null
        ? TravelAstro.parseHM(act.time)
        : 1110
    );
    dial.title = "拨轮改时间（近黄金/蓝调会吸附）";
    dial.addEventListener("pointerdown", (e) => e.stopPropagation());
    dial.addEventListener("input", () => {
      if (!window.TravelAstro) return;
      const hm = TravelAstro.minutesToHM(Number(dial.value));
      act.time = hm;
      time.value = hm;
      hapticLight();
    });
    dial.addEventListener("change", () => {
      if (window.TravelAstro && lastAstro) {
        const r = TravelAstro.snapToMagicHour(act.time, lastAstro, 15);
        if (r.snapped) {
          act.time = r.hm;
          time.value = r.hm;
          dial.value = String(TravelAstro.parseHM(r.hm) ?? dial.value);
          toast("拨轮吸附 · " + r.label);
        }
      }
      touch(t);
      shutterClick();
    });
    dialWrap.appendChild(dial);

    const gps = document.createElement("div");
    gps.className = "act-gps";
    gps.innerHTML =
      '<span class="act-field-lab">坐标</span>' +
      '<input type="number" step="0.00001" placeholder="纬度 lat" class="g-lat" />' +
      '<input type="number" step="0.00001" placeholder="经度 lng" class="g-lng" />' +
      '<button type="button" class="btn btn-ghost btn-sm g-clear">清坐标</button>';
    const latIn = gps.querySelector(".g-lat");
    const lngIn = gps.querySelector(".g-lng");
    latIn.value = act.lat != null && act.lat !== "" ? act.lat : "";
    lngIn.value = act.lng != null && act.lng !== "" ? act.lng : "";

    const navBar = document.createElement("div");
    navBar.className = "act-nav-links";
    const syncNavBar = () => {
      const links = getNavLinksForActivity(act, day, t);
      navBar.innerHTML =
        `<span class="act-field-lab">导航</span>` +
        `<a class="nav-deep-link" href="${escapeHtml(links.amap)}" target="_blank" rel="noopener noreferrer">高德</a>` +
        `<a class="nav-deep-link" href="${escapeHtml(links.baidu)}" target="_blank" rel="noopener noreferrer">百度</a>` +
        `<a class="nav-deep-link" href="${escapeHtml(links.google)}" target="_blank" rel="noopener noreferrer">Google</a>`;
    };
    syncNavBar();

    const onManualCoordChange = () => {
      const laStr = String(latIn.value || "").trim();
      const lnStr = String(lngIn.value || "").trim();
      if (!laStr || !lnStr) {
        act.lat = laStr === "" ? null : Number(laStr);
        act.lng = lnStr === "" ? null : Number(lnStr);
        act._mapPinned = false;
        act.coordStatus = "unresolved";
        delete act.coordSystem;
      } else {
        const la = Number(laStr);
        const ln = Number(lnStr);
        const valid =
          window.TravelGeo && TravelGeo.isValidLatLng
            ? TravelGeo.isValidLatLng(la, ln)
            : Number.isFinite(la) && Number.isFinite(ln) && la >= -90 && la <= 90 && ln >= -180 && ln <= 180;
        if (valid) {
          act.lat = la;
          act.lng = ln;
          act.coordSystem = "wgs84";
          act.coordStatus = "manual";
          act._mapPinned = true;
        } else {
          toast("经纬度超出合法范围");
          return;
        }
      }
      syncCoordBadges();
      syncNavBar();
      touch(t);
      scheduleMapRefresh(true);
    };

    latIn.addEventListener("change", onManualCoordChange);
    lngIn.addEventListener("change", onManualCoordChange);
    gps.querySelector(".g-clear").addEventListener("click", (e) => {
      e.stopPropagation();
      act.lat = null;
      act.lng = null;
      act._mapPinned = false;
      act.coordStatus = "unresolved";
      delete act.coordSystem;
      latIn.value = "";
      lngIn.value = "";
      syncCoordBadges();
      syncNavBar();
      touch(t);
      scheduleMapRefresh(true);
    });
    extra.append(dialWrap, gps, navBar);
    row.append(main, extra);

    if (act.isPhotoSpot && window.TravelPhotoSpot && TravelPhotoSpot.buildSpotPanel) {
      const spotPanel = TravelPhotoSpot.buildSpotPanel(act, day, t, {
        getActorName: () => {
          const u = window.TravelSyncClient && TravelSyncClient.getUser ? TravelSyncClient.getUser() : null;
          return (u && (u.display_name || u.username)) || "我";
        },
        onChange: (opts) => {
          touch(t);
          if (opts && opts.refreshMap) scheduleMapRefresh(true);
        },
        onCollabEvent: (type, data) => {
          if (window.TravelSyncClient && TravelSyncClient.sendWsEvent) {
            TravelSyncClient.sendWsEvent(type, data);
          }
        },
      });
      row.appendChild(spotPanel);
    }

    row.addEventListener("dragstart", (e) => {
      e.dataTransfer.effectAllowed = "move";
      e.dataTransfer.setData("text/plain", di + ":" + ai);
      e.dataTransfer.setData(
        "application/x-act",
        JSON.stringify({ day: di, index: ai })
      );
      dragState = { fromDay: di, fromIndex: ai };
      row.classList.add("dragging");
      row.dataset.dragging = "1";
      const list = row.parentElement;
      if (list) list.classList.add("drag-active");
      const tNow = activeTrip();
      if (tNow && tNow.days) {
        tNow.days.forEach((_, idx) => {
          state.openDays[idx] = true;
        });
        document.querySelectorAll(".day-card").forEach((c) => c.classList.add("is-open"));
        document.querySelectorAll(".day-body").forEach((b) => {
          b.style.maxHeight = "none";
          b.style.padding = "14px 16px 18px";
        });
      }
      hapticLight();
    });
    row.addEventListener("dragend", () => {
      row.classList.remove("dragging");
      row.dataset.dragging = "0";
      document.querySelectorAll(".act-row.drag-over").forEach((el) => {
        el.classList.remove("drag-over");
      });
      document
        .querySelectorAll(".act-list.drag-active, .act-list.is-drop-target")
        .forEach((el) => {
          el.classList.remove("drag-active");
          el.classList.remove("is-drop-target");
        });
      document.querySelectorAll(".day-card.is-drop-day").forEach((el) => {
        el.classList.remove("is-drop-day");
      });
      if (dragState) {
        const tNow = activeTrip();
        if (tNow) {
          pushUndo();
          syncAllDaysFromDom(tNow);
          touch(tNow);
          renderDays(tNow);
          renderOverview(tNow);
          scheduleMapRefresh(true);
        }
        dragState = null;
      }
    });

    handle.addEventListener("mousedown", () => {
      row.draggable = true;
    });
    [time, place, note, navBtn, del, dial, gps, latIn, lngIn].forEach((el) => {
      if (!el) return;
      el.addEventListener("mousedown", () => {
        row.draggable = false;
      });
      el.addEventListener("mouseup", () => {
        row.draggable = true;
      });
    });

    const summary = document.createElement("div");
    summary.className = "stop-summary";
    const edit = document.createElement("button");
    edit.type = "button";
    edit.className = "stop-info";
    const clock = document.createElement("time");
    const name = document.createElement("strong");
    const detail = document.createElement("small");
    edit.append(clock, name, detail);
    const go = miniBtn("导航", "打开导航", () => openNavForActivity(act, day, t));
    const done = miniBtn("完成", "收起编辑", () => setEditing(false));
    actions.append(done);
    summary.append(edit, go);
    row.prepend(summary);
    function setEditing(open) {
      if (open) editingStops.add(act);
      else editingStops.delete(act);
      row.classList.toggle("editing", open);
      edit.setAttribute("aria-expanded", String(open));
      clock.textContent = act.time || "待定";
      name.textContent = act.place || "添加地点";
      detail.textContent = [act.isPhotoSpot ? "摄影机位" : "", act.note].filter(Boolean).join(" · ");
    }
    edit.onclick = () => {
      setEditing(!editingStops.has(act));
      if (editingStops.has(act)) place.focus({ preventScroll: true });
    };
    row.addEventListener("input", () => setEditing(true));
    row.addEventListener("change", () => setEditing(true));
    setEditing(editingStops.has(act) || !act.place);
    return row;
  }

  function bindActListDnD(list, t, dayIndex) {
    const dayCard = list.closest(".day-card");

    list.addEventListener("dragover", (e) => {
      e.preventDefault();
      e.dataTransfer.dropEffect = "move";
      list.classList.add("is-drop-target");
      if (dayCard) dayCard.classList.add("is-drop-day");

      // 跨 Day：把正在拖的节点接到本列表
      const dragging =
        document.querySelector(".act-row.dragging") ||
        document.querySelector(".act-row[data-dragging='1']");
      if (!dragging) return;

      const after = getDragAfterElement(list, e.clientY);
      list.querySelectorAll(".act-row.drag-over").forEach((el) => {
        el.classList.remove("drag-over");
      });
      if (after == null) {
        list.appendChild(dragging);
      } else {
        after.classList.add("drag-over");
        list.insertBefore(dragging, after);
      }
    });

    list.addEventListener("dragleave", (e) => {
      if (!list.contains(e.relatedTarget)) {
        list.classList.remove("is-drop-target");
        if (dayCard) dayCard.classList.remove("is-drop-day");
      }
    });

    list.addEventListener("drop", (e) => {
      e.preventDefault();
      list.classList.remove("is-drop-target");
      if (dayCard) dayCard.classList.remove("is-drop-day");

      pushUndo();
      if (!dragState) {
        syncAllDaysFromDom(t);
      } else {
        applyCrossDayDrop(t, dayIndex, list);
      }
      dragState = null;
      touch(t);
      hapticOk();
      toast("已更新 · 跨天磁吸完成");
      renderDays(t);
      renderOverview(t);
      scheduleMapRefresh(true);
    });
  }

  function readActFromRow(row) {
    const placeEl = row.querySelector(".act-field-place input");
    const timeEl = row.querySelector(".act-field-time input");
    const noteEl = row.querySelector(".act-field-note input");
    const base = row._actRef && typeof row._actRef === "object" ? Object.assign({}, row._actRef) : {};
    base.place = placeEl ? placeEl.value : base.place || "";
    base.time = timeEl ? timeEl.value : base.time || "";
    base.note = noteEl ? noteEl.value : base.note || "";
    return base;
  }

  /** 从所有 .act-list 的 DOM 顺序重建各天 activities（跨天拖后的权威来源） */
  function syncAllDaysFromDom(t) {
    document.querySelectorAll(".act-list[data-day-index]").forEach((list) => {
      const di = Number(list.dataset.dayIndex);
      if (!t.days[di]) return;
      t.days[di].activities = [...list.querySelectorAll(".act-row")].map(readActFromRow);
    });
  }

  function applyCrossDayDrop(t, toDayIndex, list) {
    // 权威：整页 DOM 同步（拖拽时节点已插入目标列表）
    syncAllDaysFromDom(t);
    // 确保目标天展开
    state.openDays[toDayIndex] = true;
    if (dragState && dragState.fromDay !== toDayIndex) {
      state.openDays[dragState.fromDay] = true;
    }
  }

  function getDragAfterElement(container, y) {
    const els = [...container.querySelectorAll(".act-row:not(.dragging)")];
    return els.reduce(
      (closest, child) => {
        const box = child.getBoundingClientRect();
        const offset = y - box.top - box.height / 2;
        if (offset < 0 && offset > closest.offset) {
          return { offset, element: child };
        }
        return closest;
      },
      { offset: Number.NEGATIVE_INFINITY, element: null }
    ).element;
  }

  function miniBtn(text, title, onClick) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "btn-icon";
    b.title = title;
    b.textContent = text;
    b.addEventListener("click", (e) => {
      e.stopPropagation();
      onClick();
    });
    return b;
  }

  function moveDay(t, di, delta) {
    const nj = di + delta;
    if (nj < 0 || nj >= t.days.length) return;
    withUndo(() => {
      const arr = t.days;
      const tmp = arr[di];
      arr[di] = arr[nj];
      arr[nj] = tmp;
      touch(t);
    });
    const open = { ...state.openDays };
    state.openDays = {};
    Object.keys(open).forEach((k) => {
      const i = Number(k);
      if (i === di) state.openDays[nj] = open[k];
      else if (i === nj) state.openDays[di] = open[k];
      else state.openDays[i] = open[k];
    });
    renderDays(t);
    renderOverview(t);
    scheduleMapRefresh(true);
    toast(delta < 0 ? "已上移" : "已下移");
  }

  function duplicateDay(t, di) {
    withUndo(() => {
      const src = t.days[di];
      const copy = JSON.parse(JSON.stringify(src));
      copy.title = (copy.title || "Day") + " · 副本";
      t.days.splice(di + 1, 0, copy);
      touch(t);
    });
    state.openDays[di + 1] = true;
    renderDays(t);
    renderOverview(t);
    scheduleMapRefresh(true);
    toast("已复制这一天");
  }

  async function optimizeDay(t, di) {
    if (!window.TravelMap || !window.TravelGeo) {
      toast("优化模块未就绪");
      return;
    }
    const day = t.days[di];
    if (!day || !day.activities || day.activities.length < 3) {
      toast("至少 3 站才值得优化");
      return;
    }
    toast("优化本日路线…");
    const dest = dayCityOf(t, day) || primaryCity(t) || "";
    const pts = [];
    for (const act of day.activities) {
      const name = TravelMap.cleanPlaceName(act.place);
      if (!name) {
        pts.push(null);
        continue;
      }
      pts.push(await TravelMap.geocode(name, dest));
    }
    pushUndo();
    const ordered = TravelGeo.nearestNeighborOrder(day.activities, (_, i) => pts[i]);
    const style = t.style || "balanced";
    const meta =
      (window.TravelGenerator && TravelGenerator.STYLE_META[style]) || {
        start: "09:30",
        gap: 120,
      };
    day.activities = TravelGeo.retimeActivities(ordered, meta.start, meta.gap);
    touch(t);
    renderDays(t);
    renderOverview(t);
    scheduleMapRefresh(true);
    if (window.TravelLottie) TravelLottie.playSuccessOverlay();
    hapticOk();
    toast("本日已按最近邻重排并重排时间");
  }

  async function optimizeAllDays(t) {
    if (!t || !t.days) return;
    pushUndo();
    toast("正在优化全部日…");
    for (let di = 0; di < t.days.length; di++) {
      const day = t.days[di];
      if (!day.activities || day.activities.length < 3) continue;
      const dest = dayCityOf(t, day) || primaryCity(t) || "";
      const pts = [];
      for (const act of day.activities) {
        const name = TravelMap.cleanPlaceName(act.place);
        pts.push(name ? await TravelMap.geocode(name, dest) : null);
      }
      const ordered = TravelGeo.nearestNeighborOrder(day.activities, (_, i) => pts[i]);
      const meta =
        (window.TravelGenerator && TravelGenerator.STYLE_META[t.style || "balanced"]) || {
          start: "09:30",
          gap: 120,
        };
      day.activities = TravelGeo.retimeActivities(ordered, meta.start, meta.gap);
    }
    touch(t);
    renderDays(t);
    renderOverview(t);
    scheduleMapRefresh(true);
    if (window.TravelLottie) TravelLottie.playSuccessOverlay();
    toast("全部日路线已优化");
  }

  async function updateRouteStats(t) {
    const legend = $("map-legend");
    const list = $("day-km-list");
    const hint = $("route-km-hint");
    if (!t || !window.TravelMap) return;
    try {
      // network:false —— 只用已缓存坐标估算里程，不二次请求高德
      const stats = await TravelMap.resolveTripPoints(t, { network: false });
      if (legend) {
        legend.textContent =
          "约 " + (stats.totalKm ? stats.totalKm.toFixed(1) : "—") + " km";
      }
      const dayKm = stats.dayKm || (stats.perDay || []).map((d) => d.km);
      if (list) {
        list.innerHTML = (dayKm || [])
          .map(
            (km, i) =>
              `<span class="day-km-pill">D${i + 1} · ${km ? km.toFixed(1) : "—"} km</span>`
          )
          .join("");
      }
      if (hint) {
        hint.textContent =
          "全程约 " +
          (stats.totalKm ? stats.totalKm.toFixed(1) : "—") +
          " km · ⋮⋮ 可跨天拖 · ◎ 优化单日";
      }
    } catch (_) {}
  }

  function payerOptions(t, selected) {
    const names = ["", "我"].concat(t.companions || []);
    const unique = [...new Set(names)];
    return unique
      .map((n) => {
        const label = n || "（未指定）";
        const sel = n === (selected || "") ? " selected" : "";
        return `<option value="${escapeHtml(n)}"${sel}>${escapeHtml(label)}</option>`;
      })
      .join("");
  }

  function dayOptions(t, selected) {
    const n = (t.days && t.days.length) || dayCount(t.startDate, t.endDate) || 0;
    let html = '<option value="">全程</option>';
    for (let i = 0; i < Math.max(n, 0); i++) {
      const v = String(i);
      const sel = String(selected) === v ? " selected" : "";
      html += `<option value="${v}"${sel}>D${i + 1}</option>`;
    }
    return html;
  }

  function renderBudgetCharts(t) {
    const catEl = $("budget-chart-cat");
    const dayEl = $("budget-chart-day");
    if (!catEl || !dayEl) return;

    const byCat = {};
    const byDay = {};
    let total = 0;
    (t.budget || []).forEach((b) => {
      const cny = toCNY(b.amount, b.currency);
      total += cny;
      const cat = b.category || "其他";
      byCat[cat] = (byCat[cat] || 0) + cny;
      const dKey =
        b.dayIndex === 0 || b.dayIndex
          ? "D" + (Number(b.dayIndex) + 1)
          : "全程";
      byDay[dKey] = (byDay[dKey] || 0) + cny;
    });

    const maxCat = Math.max(1, ...Object.values(byCat), 1);
    const maxDay = Math.max(1, ...Object.values(byDay), 1);

    if (!total) {
      catEl.innerHTML = '<span class="hint-text">记几笔账后这里会出现柱状分布</span>';
      dayEl.innerHTML = "";
      return;
    }

    catEl.innerHTML = Object.keys(byCat)
      .sort((a, b) => byCat[b] - byCat[a])
      .map((k) => {
        const pct = Math.round((byCat[k] / maxCat) * 100);
        return `<div class="bar-row">
          <span class="bar-label">${escapeHtml(k)}</span>
          <div class="bar-track"><div class="bar-fill" style="width:${pct}%"></div></div>
          <span class="bar-val">¥${formatMoney(byCat[k])}</span>
        </div>`;
      })
      .join("");

    // 按 D1..Dn 顺序 + 全程
    const dayKeys = Object.keys(byDay).sort((a, b) => {
      if (a === "全程") return 1;
      if (b === "全程") return -1;
      return Number(a.slice(1)) - Number(b.slice(1));
    });
    dayEl.innerHTML = dayKeys
      .map((k) => {
        const pct = Math.round((byDay[k] / maxDay) * 100);
        return `<div class="bar-row">
          <span class="bar-label">${escapeHtml(k)}</span>
          <div class="bar-track"><div class="bar-fill" style="width:${pct}%"></div></div>
          <span class="bar-val">¥${formatMoney(byDay[k])}</span>
        </div>`;
      })
      .join("");
  }

  function refreshAmount(t) {
    const total = t.budget.reduce((sum, item) => sum + toCNY(item.amount, item.currency), 0);
    $("budget-total").textContent = "¥" + formatMoney(total);
    renderBudgetCharts(t);
    renderOverview(t);
    renderSplit(t);
  }

  function renderBudget(t) {
    const tbody = $("budget-tbody");
    tbody.innerHTML = "";
    let sum = 0;
    (t.budget || []).forEach((b, i) => {
      sum += toCNY(b.amount, b.currency);
      const tr = document.createElement("tr");

      const tdDay = document.createElement("td");
      const daySel = document.createElement("select");
      daySel.innerHTML = dayOptions(t, b.dayIndex === 0 || b.dayIndex ? b.dayIndex : "");
      daySel.addEventListener("change", () => {
        b.dayIndex = daySel.value === "" ? "" : Number(daySel.value);
        touch(t);
        renderBudgetCharts(t);
      });
      tdDay.appendChild(daySel);

      const tdCat = document.createElement("td");
      const sel = document.createElement("select");
      BUDGET_CATS.forEach((c) => {
        const o = document.createElement("option");
        o.value = c;
        o.textContent = c;
        if (b.category === c) o.selected = true;
        sel.appendChild(o);
      });
      sel.addEventListener("change", () => {
        b.category = sel.value;
        touch(t);
        renderBudgetCharts(t);
      });
      tdCat.appendChild(sel);

      const tdNote = document.createElement("td");
      const note = document.createElement("input");
      note.value = b.note || "";
      note.placeholder = "烧肉 / 地铁…";
      note.addEventListener("input", () => {
        b.note = note.value;
        touch(t);
      });
      tdNote.appendChild(note);

      const tdAmt = document.createElement("td");
      const amt = document.createElement("input");
      amt.type = "number";
      amt.min = "0";
      amt.step = "0.01";
      amt.value = b.amount != null ? b.amount : "";
      amt.addEventListener("input", () => {
        b.amount = Number(amt.value) || 0;
        touch(t);
        refreshAmount(t);
      });
      tdAmt.appendChild(amt);

      const tdCur = document.createElement("td");
      const cur = document.createElement("select");
      CURRENCIES.forEach((c) => {
        const o = document.createElement("option");
        o.value = c;
        o.textContent = c;
        if ((b.currency || "CNY") === c) o.selected = true;
        cur.appendChild(o);
      });
      cur.addEventListener("change", () => {
        b.currency = cur.value;
        touch(t);
        refreshAmount(t);
      });
      tdCur.appendChild(cur);

      const tdPayer = document.createElement("td");
      const payer = document.createElement("select");
      payer.innerHTML = payerOptions(t, b.payer || "");
      payer.addEventListener("change", () => {
        b.payer = payer.value;
        touch(t);
        renderSplit(t);
      });
      tdPayer.appendChild(payer);

      const tdPaid = document.createElement("td");
      const paid = document.createElement("input");
      paid.type = "checkbox";
      paid.checked = !!b.paid;
      paid.addEventListener("change", () => {
        b.paid = paid.checked;
        touch(t);
        renderOverview(t);
      });
      tdPaid.appendChild(paid);

      const tdDel = document.createElement("td");
      const del = document.createElement("button");
      del.type = "button";
      del.className = "btn-icon";
      del.textContent = "×";
      del.addEventListener("click", () => {
        t.budget.splice(i, 1);
        touch(t);
        renderBudget(t);
        renderOverview(t);
        renderSplit(t);
      });
      tdDel.appendChild(del);

      tr.append(tdDay, tdCat, tdNote, tdAmt, tdCur, tdPayer, tdPaid, tdDel);
      const compact = document.createElement("td");
      compact.className = "bill-summary";
      const toggle = document.createElement("button");
      toggle.type = "button";
      toggle.setAttribute("aria-expanded", "false");
      const desc = document.createElement("strong");
      const money = document.createElement("b");
      const meta = document.createElement("small");
      toggle.append(desc, money, meta);
      compact.append(toggle);
      tr.prepend(compact);
      function updateBill() {
        desc.textContent = [sel.value, note.value].filter(Boolean).join(" · ");
        money.textContent = cur.value + " " + Number(amt.value).toLocaleString("zh-CN",{maximumFractionDigits:2});
        meta.textContent = [daySel.selectedOptions[0]?.text, payer.value, paid.checked ? "已付" : "未付"].filter(Boolean).join(" · ");
      }
      ["日期","类别","说明","金额","币种","付款人","已付","删除"].forEach((label, index) => {
        const cell = tr.cells[index + 1];
        cell.dataset.label = label;
        cell.firstElementChild.setAttribute("aria-label", label);
      });
      toggle.onclick = () => toggle.setAttribute("aria-expanded", String(tr.classList.toggle("editing")));
      tr.addEventListener("input", updateBill);
      tr.addEventListener("change", updateBill);
      updateBill();
      tbody.appendChild(tr);
    });
    $("budget-total").textContent = "¥" + formatMoney(sum);
    renderBudgetCharts(t);
  }

  function seedBudgetByDays(t) {
    withUndo(() => {
      if (!t.budget) t.budget = [];
      const n = Math.max(
        1,
        (t.days && t.days.length) || dayCount(t.startDate, t.endDate) || 3
      );
      const perDayFood = 150;
      const perDayTicket = 80;
      for (let i = 0; i < n; i++) {
        t.budget.push({
          dayIndex: i,
          category: "餐饮",
          note: "D" + (i + 1) + " 餐饮预估",
          amount: perDayFood,
          currency: "CNY",
          paid: false,
          payer: "我",
        });
        t.budget.push({
          dayIndex: i,
          category: "门票",
          note: "D" + (i + 1) + " 门票预估",
          amount: perDayTicket,
          currency: "CNY",
          paid: false,
          payer: "我",
        });
      }
      t.budget.push({
        dayIndex: "",
        category: "交通",
        note: "城际 / 市内交通预估",
        amount: 400,
        currency: "CNY",
        paid: false,
        payer: "我",
      });
      t.budget.push({
        dayIndex: "",
        category: "住宿",
        note: "住宿预估",
        amount: 350 * Math.max(1, n - 1),
        currency: "CNY",
        paid: false,
        payer: "我",
      });
      touch(t);
    });
    renderBudget(t);
    renderOverview(t);
    renderSplit(t);
    toast("已按天数生成预算骨架，可改金额");
  }

  function renderPackSuggestions(t) {
    const box = $("pack-suggest-tags");
    const hint = $("pack-weather-hint");
    if (!box) return;
    const days = lastWeatherDays || t._weatherDays;
    if (!window.TravelPackSmart || !days) {
      box.innerHTML = "";
      if (hint) hint.textContent = "先到概览拉取天气，再点「按天气加建议」";
      return;
    }
    const flags = TravelPackSmart.analyzeWeather(days);
    const list = TravelPackSmart.suggestionsFromWeather(flags, t.style || "balanced");
    const reasons = [];
    if (flags.rain) reasons.push("有雨");
    if (flags.hot) reasons.push("偏热");
    if (flags.cold) reasons.push("偏冷");
    if (flags.snow) reasons.push("有雪");
    const citySet = [];
    days.forEach((d) => {
      if (d.city && !citySet.includes(d.city)) citySet.push(d.city);
    });
    if (hint) {
      const base = reasons.length
        ? "天气信号：" + reasons.join(" · ")
        : "天气平稳，仍可按偏好补充";
      hint.textContent =
        citySet.length > 1 ? base + "（综合 " + citySet.join("、") + "）" : base;
    }
    box.innerHTML = list
      .map((it) => {
        const exists = (t.pack || []).some((p) => p.name === it.name);
        return `<button type="button" class="suggest-tag${exists ? " added" : ""}" data-name="${escapeHtml(
          it.name
        )}" data-cat="${escapeHtml(it.cat)}" title="${escapeHtml(it.reason)}">${escapeHtml(
          it.name
        )} · ${escapeHtml(it.reason)}</button>`;
      })
      .join("");
    box.querySelectorAll(".suggest-tag:not(.added)").forEach((btn) => {
      btn.addEventListener("click", () => {
        if (!t.pack) t.pack = [];
        const name = btn.getAttribute("data-name");
        const cat = btn.getAttribute("data-cat");
        if (t.pack.some((p) => p.name === name)) return;
        withUndo(() => {
          t.pack.push({ name, cat, done: false });
          touch(t);
        });
        renderPack(t);
        renderOverview(t);
        renderPackSuggestions(t);
        hapticLight();
        toast("已加入行李：" + name);
      });
    });
  }

  function applyWeatherPack(t) {
    const days = lastWeatherDays || t._weatherDays;
    if (!days || !window.TravelPackSmart) {
      toast("请先在概览刷新天气");
      return;
    }
    const list = TravelPackSmart.suggestionsFromWeather(
      TravelPackSmart.analyzeWeather(days),
      t.style || "balanced"
    );
    if (!t.pack) t.pack = [];
    let added = 0;
    withUndo(() => {
      list.forEach((it) => {
        if (!t.pack.some((p) => p.name === it.name)) {
          t.pack.push({ name: it.name, cat: it.cat, done: false });
          added++;
        }
      });
      touch(t);
    });
    renderPack(t);
    renderOverview(t);
    renderPackSuggestions(t);
    toast(added ? `已按天气加入 ${added} 项` : "建议项都已在清单里");
  }

  function renderBubbles(t) {
    const stage = $("bubble-stage");
    stage.innerHTML = "";
    const members = ["我"].concat(t.companions || []);
    const unique = [...new Set(members.filter(Boolean))];
    if (!unique.length) {
      stage.innerHTML = '<span class="hint-text">泡泡还在睡觉</span>';
      return;
    }
    unique.forEach((name, idx) => {
      const b = document.createElement("div");
      b.className = "bubble";
      b.style.animationDelay = -idx * 0.7 + "s";
      b.textContent = name.length > 3 ? name.slice(0, 3) : name;
      b.title = name;
      if (name !== "我") {
        const x = document.createElement("button");
        x.type = "button";
        x.className = "bubble-x";
        x.textContent = "×";
        x.addEventListener("click", (e) => {
          e.stopPropagation();
          t.companions = (t.companions || []).filter((c) => c !== name);
          touch(t);
          renderBubbles(t);
          renderBudget(t);
          renderSplit(t);
          hapticLight();
        });
        b.appendChild(x);
      }
      stage.appendChild(b);
    });
  }

  function renderSplit(t) {
    renderBubbles(t);
    const box = $("split-result");
    const members = ["我"].concat(t.companions || []);
    const uniqueMembers = [...new Set(members.filter(Boolean))];
    if (uniqueMembers.length < 2) {
      box.innerHTML = '<div class="flow-arrow">至少两个泡泡，钱才知道往哪流。</div>';
      return;
    }
    const paid = {};
    uniqueMembers.forEach((m) => {
      paid[m] = 0;
    });
    let total = 0;
    (t.budget || []).forEach((b) => {
      const cny = toCNY(b.amount, b.currency);
      total += cny;
      const payer = b.payer && paid[b.payer] !== undefined ? b.payer : "我";
      if (paid[payer] === undefined) paid[payer] = 0;
      paid[payer] += cny;
    });
    if (total <= 0) {
      box.innerHTML = '<div class="flow-arrow">先去预算页「啵」一笔账。</div>';
      return;
    }
    const fair = total / uniqueMembers.length;
    const balance = {};
    uniqueMembers.forEach((m) => {
      balance[m] = (paid[m] || 0) - fair;
    });
    const debtors = uniqueMembers
      .filter((m) => balance[m] < -0.01)
      .map((m) => ({ m, v: -balance[m] }))
      .sort((a, b) => b.v - a.v);
    const creditors = uniqueMembers
      .filter((m) => balance[m] > 0.01)
      .map((m) => ({ m, v: balance[m] }))
      .sort((a, b) => b.v - a.v);

    const lines = [];
    lines.push(
      `<div class="flow-arrow">总池 <strong>¥${formatMoney(total)}</strong> · 人均 <strong>¥${formatMoney(
        fair
      )}</strong></div>`
    );
    uniqueMembers.forEach((m) => {
      lines.push(
        `<div class="flow-arrow">${escapeHtml(m)} 垫付 ¥${formatMoney(
          paid[m] || 0
        )} · 差额 ${balance[m] >= 0 ? "+" : ""}¥${formatMoney(balance[m])}</div>`
      );
    });

    let i = 0;
    let j = 0;
    const transfers = [];
    while (i < debtors.length && j < creditors.length) {
      const pay = Math.min(debtors[i].v, creditors[j].v);
      if (pay > 0.01) {
        transfers.push(
          `<div class="flow-arrow"><span>${escapeHtml(debtors[i].m)}</span> <span class="arrow">——→</span> <span>${escapeHtml(
            creditors[j].m
          )}</span>　<strong>¥${formatMoney(pay)}</strong></div>`
        );
      }
      debtors[i].v -= pay;
      creditors[j].v -= pay;
      if (debtors[i].v < 0.01) i++;
      if (creditors[j].v < 0.01) j++;
    }
    if (!transfers.length) {
      lines.push('<div class="flow-arrow">结清啦，啵一声。</div>');
    } else {
      lines.push('<div class="flow-arrow"><strong>流向</strong></div>');
      lines.push(...transfers);
    }
    box.innerHTML = lines.join("");
  }

  function renderPack(t) {
    renderPackSuggestions(t);
    const ul = $("pack-list");
    ul.innerHTML = "";
    (t.pack || []).forEach((p, i) => {
      const li = document.createElement("li");
      li.className = "pack-item" + (p.done ? " done" : "");
      const chk = document.createElement("input");
      chk.type = "checkbox";
      chk.checked = !!p.done;
      chk.addEventListener("change", () => {
        p.done = chk.checked;
        touch(t);
        renderPack(t);
        renderOverview(t);
        hapticLight();
      });
      const name = document.createElement("input");
      name.type = "text";
      name.className = "pack-name";
      name.value = p.name || "";
      name.placeholder = "物品";
      name.addEventListener("input", () => {
        p.name = name.value;
        touch(t);
      });
      const cat = document.createElement("select");
      ["证件", "衣物", "数码", "日用", "健康", "其他"].forEach((c) => {
        const o = document.createElement("option");
        o.value = c;
        o.textContent = c;
        if (p.cat === c) o.selected = true;
        cat.appendChild(o);
      });
      cat.addEventListener("change", () => {
        p.cat = cat.value;
        touch(t);
      });
      const del = document.createElement("button");
      del.type = "button";
      del.className = "btn-icon";
      del.textContent = "×";
      del.addEventListener("click", () => {
        t.pack.splice(i, 1);
        touch(t);
        renderPack(t);
        renderOverview(t);
      });
      li.append(chk, name, cat, del);
      ul.appendChild(li);
    });
  }

  function renderRates() {
    ["USD", "EUR", "JPY", "HKD"].forEach((c) => {
      const el = $("rate-" + c);
      if (el) el.value = state.rates[c];
    });
  }

  function renderAll() {
    renderTripList();
    showView();
    renderRates();
    const t = activeTrip();
    if (window.TravelSyncClient && TravelSyncClient.syncActiveWs) {
      TravelSyncClient.syncActiveWs(t);
    }
    if (!t) return;
    if (!t.companions) t.companions = [];
    renderOverview(t);
    renderDays(t);
    renderBudget(t);
    renderSplit(t);
    renderPack(t);
    // 摄影相关面板数据常驻刷新
    fillLightDaySelect(t);
    renderGear();
    updateLensUI();
  }

  // ---------- 摄影：光影 / 装备 / 镜头 / 搭子 ----------
  function fillLightDaySelect(t) {
    const sel = $("light-day-select");
    if (!sel) return;
    const prev = sel.value;
    sel.innerHTML = "";
    (t.days || []).forEach((d, i) => {
      const o = document.createElement("option");
      o.value = d.date || t.startDate || "";
      o.textContent = "D" + (i + 1) + (d.date ? " · " + d.date : "");
      o.dataset.dayIndex = String(i);
      sel.appendChild(o);
    });
    if (!sel.options.length && t.startDate) {
      const o = document.createElement("option");
      o.value = t.startDate;
      o.textContent = t.startDate;
      sel.appendChild(o);
    }
    if (prev) sel.value = prev;
  }

  async function refreshLightPanel() {
    const t = activeTrip();
    if (!t || !window.TravelAstro || !window.TravelMap) return;
    fillLightDaySelect(t);
    const dateStr = ($("light-day-select") && $("light-day-select").value) || t.startDate;
    if (!dateStr) {
      toast("请先设置日期");
      return;
    }
    // 光影按选中日的城市，否则首城
    let lightCity = primaryCity(t) || t.destination || "东京";
    const selDay = (t.days || []).find((d) => d.date === dateStr);
    if (selDay && selDay.city) lightCity = selDay.city;
    let latlng = TravelMap.cityCenter(lightCity);
    try {
      const pt = await TravelMap.geocode(lightCity, "");
      if (pt) latlng = pt;
    } catch (_) {}

    const events = TravelAstro.solarEvents(latlng[0], latlng[1], dateStr);
    lastAstro = events;
    renderMagicStrip(events);

    const atm = window.TravelPhotoExtra
      ? await TravelPhotoExtra.fetchPhotoAtmosphere(latlng[0], latlng[1], dateStr)
      : null;
    const box = $("light-atmosphere");
    if (box) {
      const fire = atm
        ? TravelPhotoExtra.fireCloudHint(atm.evening)
        : "云量数据不可用";
      const pol = TravelPhotoExtra
        ? TravelPhotoExtra.lightPollutionHint(lightCity)
        : { text: "" };
      const ev = (atm && atm.evening) || {};
      const month = Number(dateStr.slice(5, 7));
      const gal = TravelAstro.galaxySeasonTip(latlng[0], month);
      box.innerHTML = `
        <div class="atm-row">傍晚窗云量：总 ${ev.cloud != null ? ev.cloud + "%" : "—"} · 高云 ${
          ev.high != null ? ev.high + "%" : "—"
        } · 中 ${ev.mid != null ? ev.mid + "%" : "—"} · 低 ${
          ev.low != null ? ev.low + "%" : "—"
        }</div>
        <div class="atm-row">能见度（傍晚均）：${
          ev.vis != null ? Math.round(ev.vis / 1000) + " km" : "—"
        }</div>
        <div class="atm-row">火烧云判断：${escapeHtml(fire)}</div>
        <div class="atm-row">光污染提示：${escapeHtml(pol.text || "—")}</div>
        <div class="atm-row">银河季（规则提示·${escapeHtml(gal.level)}）：${escapeHtml(
          gal.text
        )}</div>
      `;
    }

    const safety = $("safety-box");
    if (safety && window.TravelPhotoExtra) {
      const hm = events ? TravelAstro.toMinutes(events.sunset) + 60 : 22 * 60;
      const hints = TravelPhotoExtra.safetyHints(lightCity, hm);
      safety.innerHTML = hints
        .map(
          (h) =>
            `<div class="safety-item ${escapeHtml(h.level)}">${escapeHtml(h.text)}</div>`
        )
        .join("");
    }
  }

  function renderMagicStrip(events) {
    const strip = $("magic-strip");
    const labels = $("magic-labels");
    if (!strip || !labels) return;
    strip.innerHTML = "";
    if (!events) {
      labels.innerHTML = '<span class="hint-text">无法计算该日太阳事件（可能极昼/极夜或日期无效）</span>';
      return;
    }
    const marks = [
      { d: events.sunrise, name: "日出 " + TravelAstro.fmtHM(events.sunrise) },
      { d: events.sunset, name: "日落 " + TravelAstro.fmtHM(events.sunset) },
    ];
    events.golden.forEach((g) => {
      marks.push({ d: g.start, name: g.name + " " + TravelAstro.fmtHM(g.start) });
    });
    events.blue.forEach((g) => {
      marks.push({ d: g.start, name: g.name + " " + TravelAstro.fmtHM(g.start) });
    });
    marks.forEach((m) => {
      const min = TravelAstro.toMinutes(m.d);
      const pct = (min / 1440) * 100;
      const tick = document.createElement("div");
      tick.className = "tick";
      tick.style.left = pct + "%";
      const lab = document.createElement("div");
      lab.className = "tick-label";
      lab.style.left = pct + "%";
      lab.textContent = TravelAstro.fmtHM(m.d);
      strip.appendChild(tick);
      strip.appendChild(lab);
    });
    labels.innerHTML = [
      ...events.golden.map(
        (g) =>
          `<span class="magic-chip golden">${escapeHtml(g.name)} ${TravelAstro.fmtHM(
            g.start
          )}–${TravelAstro.fmtHM(g.end)}</span>`
      ),
      ...events.blue.map(
        (g) =>
          `<span class="magic-chip blue">${escapeHtml(g.name)} ${TravelAstro.fmtHM(
            g.start
          )}–${TravelAstro.fmtHM(g.end)}</span>`
      ),
      `<span class="magic-chip">日出 ${TravelAstro.fmtHM(events.sunrise)}</span>`,
      `<span class="magic-chip">日落 ${TravelAstro.fmtHM(events.sunset)}</span>`,
    ].join("");
  }

  function snapAllToMagic() {
    const t = activeTrip();
    if (!t || !lastAstro || !window.TravelAstro) {
      toast("请先刷新光影时刻");
      return;
    }
    let n = 0;
    withUndo(() => {
      (t.days || []).forEach((day) => {
        (day.activities || []).forEach((act) => {
          // 优先吸附「拍摄向」站点；其余站点在一键时仍处理末站黄金窗
          const isShoot = /拍|摄|机位|铁塔|塔|夜景|星|银河|落日|日出/i.test(
            (act.place || "") + (act.note || "")
          );
          if (!isShoot) return;
          const r = TravelAstro.snapToMagicHour(act.time || "18:00", lastAstro, 45);
          if (r.snapped && r.hm !== act.time) {
            act.time = r.hm;
            if (act.note && !act.note.includes(r.label)) {
              act.note = (act.note ? act.note + " · " : "") + r.label;
            } else if (!act.note) {
              act.note = r.label + "机位";
            }
            n++;
          }
        });
      });
      // 更积极：每个 day 的最后一个有地点的活动吸附到傍晚黄金中点
      (t.days || []).forEach((day) => {
        const acts = day.activities || [];
        const last = [...acts].reverse().find((a) => (a.place || "").trim());
        if (!last || !lastAstro.golden[1]) return;
        const mid = Math.round(
          (TravelAstro.toMinutes(lastAstro.golden[1].start) +
            TravelAstro.toMinutes(lastAstro.golden[1].end)) /
            2
        );
        last.time = TravelAstro.minutesToHM(mid);
        n++;
      });
      touch(t);
    });
    shutterClick();
    renderDays(t);
    scheduleMapRefresh(true);
    toast(n ? `已吸附 ${n} 处光影时刻` : "没有可吸附的站点");
  }

  function renderGear() {
    const box = $("gear-list");
    if (!box || !window.TravelGear) return;
    if (!gearList.length) {
      gearList = TravelGear.DEFAULT_GEAR.map((g) => Object.assign({}, g, { on: true }));
    }
    box.innerHTML = "";
    gearList.forEach((g, i) => {
      const row = document.createElement("div");
      row.className = "gear-row";
      const on = document.createElement("input");
      on.type = "checkbox";
      on.checked = !!g.on;
      on.addEventListener("change", () => {
        g.on = on.checked;
        save();
        renderGearSummary();
        shutterClick();
      });
      const name = document.createElement("input");
      name.type = "text";
      name.value = g.name || "";
      name.addEventListener("input", () => {
        g.name = name.value;
        save();
      });
      const w = document.createElement("input");
      w.type = "number";
      w.title = "克";
      w.value = g.weight || 0;
      w.addEventListener("input", () => {
        g.weight = Number(w.value) || 0;
        save();
        renderGearSummary();
      });
      const wh = document.createElement("input");
      wh.type = "number";
      wh.title = "Wh";
      wh.value = g.wh || 0;
      wh.addEventListener("input", () => {
        g.wh = Number(wh.value) || 0;
        save();
        renderGearSummary();
      });
      const qty = document.createElement("input");
      qty.type = "number";
      qty.min = "1";
      qty.value = g.qty || 1;
      qty.addEventListener("input", () => {
        g.qty = Math.max(1, Number(qty.value) || 1);
        save();
        renderGearSummary();
      });
      const del = document.createElement("button");
      del.type = "button";
      del.className = "btn-icon";
      del.textContent = "×";
      del.addEventListener("click", () => {
        gearList.splice(i, 1);
        save();
        renderGear();
      });
      row.append(on, name, w, wh, qty, del);
      box.appendChild(row);
    });
    renderGearSummary();
  }

  function renderGearSummary() {
    if (!window.TravelGear) return;
    const s = TravelGear.summarize(gearList);
    const el = $("gear-summary");
    if (el) {
      el.textContent = `摄影包合计约 ${s.weightKg.toFixed(2)} kg · 电池 ${s.wh.toFixed(
        0
      )} Wh`;
    }
    const t = activeTrip();
    const airline = ($("airline-preset") && $("airline-preset").value) || "generic";
    const notes = TravelGear.complianceNotes(
      s.wh,
      s.hasDrone,
      t && t.destination,
      airline
    );
    const box = $("gear-compliance");
    if (box) {
      box.innerHTML = notes
        .map(
          (n) =>
            `<div class="safety-item ${escapeHtml(n.level)}">${escapeHtml(n.text)}</div>`
        )
        .join("");
    }
  }

  function updateLensUI() {
    if (!window.TravelGear) return;
    const sensor = ($("lens-sensor") && $("lens-sensor").value) || "full";
    const focal = Number($("lens-focal") && $("lens-focal").value) || 50;
    const r = TravelGear.fovHorizontal(focal, sensor);
    const wedge = $("fov-wedge");
    const label = $("fov-label");
    // 用 border 宽度近似 FOV（FOV 越大楔形越宽）
    const half = Math.min(120, Math.max(12, r.fovDeg * 1.1));
    if (wedge) {
      wedge.style.borderLeftWidth = half + "px";
      wedge.style.borderRightWidth = half + "px";
    }
    if (label) {
      label.textContent = `${focal}mm（等效 ${r.effFocal.toFixed(
        0
      )}mm）· 水平 FOV ≈ ${r.fovDeg.toFixed(1)}°`;
    }
    const dial = $("lens-time-dial");
    const read = $("lens-time-readout");
    if (dial && read && window.TravelAstro) {
      const hm = TravelAstro.minutesToHM(Number(dial.value) || 0);
      read.textContent = hm;
      const hint = $("sun-align-hint");
      if (hint && lastAstro) {
        const snap = TravelAstro.snapToMagicHour(hm, lastAstro, 25);
        hint.textContent = snap.snapped
          ? `拨轮 ${hm} 接近「${snap.label}」——适合挂在建筑尖顶的黄金/蓝调窗`
          : `拨轮 ${hm} · 刷新光影后可对照日出日落（非 AR 轨迹）`;
      }
    }
  }

  function renderBuddyBoard() {
    const box = $("buddy-board");
    if (!box || !window.TravelPhotoExtra) return;
    const all = TravelPhotoExtra.loadBuddies();
    if (!all.length) {
      box.innerHTML = '<p class="hint-text">搭子板为空，发布一张行程卡片试试。</p>';
      return;
    }
    box.innerHTML = all
      .slice()
      .reverse()
      .map(
        (b) => `<div class="buddy-card">
        <h4>${escapeHtml(b.name || "匿名")} · ${
          b.role === "model" ? "模特" : "摄影师"
        }</h4>
        <div class="buddy-meta">${escapeHtml(b.city || "")} · ${escapeHtml(
          b.start || ""
        )} ~ ${escapeHtml(b.end || "")}<br/>${escapeHtml(b.style || "")}</div>
      </div>`
      )
      .join("");
  }

  const TFP_TEXT = `【TFP / 互惠约拍协议 · 模板】
甲方（摄影师）：________    乙方（模特）：________
拍摄城市/日期：________
用途：作品集、社交媒体、非商业展览（商业使用需另行书面授权）
肖像权：乙方同意甲方在上述用途内使用肖像；甲方尊重乙方合理修改/下架请求。
费用：双方互惠，无劳务报酬；妆造交通自理（可另约）。
安全：双方有权随时中止不适拍摄；禁止未经同意的隐私内容传播。
签名：甲方______ 乙方______ 日期______
（本模板仅供参考，不构成法律意见。）`;

  function applyGenerated(base, gen) {
    Object.assign(base, {
      title: gen.title,
      destination: gen.destination,
      destinations: gen.destinations || [],
      routeMode: gen.routeMode || base.routeMode || "linear",
      startDate: gen.startDate,
      endDate: gen.endDate,
      style: gen.style,
      summary: gen.summary,
      notes: gen.notes,
      days: gen.days,
      budget: gen.budget,
      pack: gen.pack,
      updatedAt: Date.now(),
    });
    normalizeTrip(base);
  }

  /** 向导里点选的城市（顺序保序） */
  let wizPickList = [];

  function syncWizDestFromPicks() {
    const input = $("wiz-dest");
    const preview = $("wiz-dest-preview");
    const path = wizPickList.join(" → ");
    if (input && document.activeElement !== input) {
      // 不覆盖用户正在手写的内容时：仅当手写为空或与 picks 一致时同步
      const cur = (input.value || "").trim();
      if (!cur || cur === path || wizPickList.some((c) => cur === c)) {
        input.value = path;
      }
    } else if (input && !input.value.trim()) {
      input.value = path;
    }
    if (preview) {
      preview.textContent = wizPickList.length
        ? "已选：" +
          path +
          "（" +
          wizPickList.length +
          " 站，再点可重复途经；右键取消最后一次）"
        : "已选：— · 点城市连加站序，例 上海→金华→义乌→金华";
    }
    const grid = $("wiz-dest-pick");
    if (grid) {
      grid.querySelectorAll(".dest-pick-btn").forEach((btn) => {
        const c = btn.dataset.city;
        const n = wizPickList.filter((x) => x === c).length;
        const on = n > 0;
        btn.classList.toggle("is-on", on);
        btn.setAttribute("aria-pressed", on ? "true" : "false");
        btn.textContent = n > 1 ? c + " ×" + n : c;
      });
    }
  }

  function renderWizDestPick() {
    const grid = $("wiz-dest-pick");
    if (!grid) return;
    grid.innerHTML = "";
    knownCityPicks().forEach((city) => {
      const n = wizPickList.filter((x) => x === city).length;
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "dest-pick-btn" + (n > 0 ? " is-on" : "");
      btn.dataset.city = city;
      btn.textContent = n > 1 ? city + " ×" + n : city;
      btn.setAttribute("aria-pressed", n > 0 ? "true" : "false");
      btn.title = "左键追加；右键取消最后一次 " + city;
      btn.addEventListener("click", () => {
        // 始终追加，允许金华出现两次
        wizPickList.push(city);
        if ($("wiz-dest")) $("wiz-dest").value = wizPickList.join(" → ");
        syncWizDestFromPicks();
      });
      btn.addEventListener("contextmenu", (e) => {
        // 右键：删掉最后一次该城
        e.preventDefault();
        for (let i = wizPickList.length - 1; i >= 0; i--) {
          if (wizPickList[i] === city) {
            wizPickList.splice(i, 1);
            break;
          }
        }
        if ($("wiz-dest")) $("wiz-dest").value = wizPickList.join(" → ");
        syncWizDestFromPicks();
      });
      grid.appendChild(btn);
    });
    syncWizDestFromPicks();
  }

  function openWizard() {
    $("wizard-mask").classList.remove("hidden");
    $("wiz-start").value = fmtDate(new Date());
    if (state.moodStyle) $("wiz-style").value = state.moodStyle;
    wizPickList = [];
    if ($("wiz-dest")) $("wiz-dest").value = "";
    renderWizDestPick();
  }

  function closeWizard() {
    $("wizard-mask").classList.add("hidden");
  }

  function createFromWizard() {
    let dest = ($("wiz-dest") && $("wiz-dest").value.trim()) || "";
    if (!dest && wizPickList.length) dest = wizPickList.join(" → ");
    const days = Number($("wiz-days").value) || 3;
    const style = $("wiz-style").value;
    const start = $("wiz-start").value;
    const people = Math.max(1, Number($("wiz-people").value) || 1);
    const companionsRaw = $("wiz-companions").value.trim();
    const routeMode =
      ($("wiz-route-mode") && $("wiz-route-mode").value) || "linear";
    if (!dest && !wizPickList.length) {
      toast("请点选至少一个城市，或手写 东京→京都");
      return;
    }
    let destinations = wizPickList.slice();
    if (dest && window.TravelGenerator && TravelGenerator.parseDestinations) {
      const parsed = TravelGenerator.parseDestinations({ destination: dest }).filter(
        Boolean
      );
      if (parsed.length) destinations = parsed;
    } else if (dest && !destinations.length) {
      destinations = dest
        .split(/\s*[,，、\/|→～~]\s*|\s*->\s*|\s*到\s*|\s*至\s*/)
        .map((s) => s.trim())
        .filter(Boolean);
    }
    if (!destinations.length) {
      toast("请点选至少一个城市");
      return;
    }
    dest = destinations.join(" → ");
    const gen = TravelGenerator.generateItinerary({
      destination: dest,
      destinations,
      days,
      style,
      startDate: start || undefined,
      routeMode,
    });
    const t = emptyTrip();
    applyGenerated(t, gen);
    t.people = people;
    t.companions = companionsRaw
      ? companionsRaw
          .split(/[,，、]/)
          .map((s) => s.trim())
          .filter((s) => s && s !== "我")
      : [];
    (t.budget || []).forEach((b) => {
      b.payer = "我";
      b.currency = b.currency || "CNY";
    });
    state.trips.unshift(t);
    state.activeId = t.id;
    state.openDays = { 0: true };
    save();
    closeWizard();
    renderAll();
    switchTab("days");
    hapticOk();
    toast("旅程已生成");
  }

  function createBlank() {
    const t = emptyTrip();
    state.trips.unshift(t);
    state.activeId = t.id;
    state.openDays = { 0: true };
    save();
    renderAll();
    switchTab("overview");
    setConfigCollapsed(false, false);
    toast("空白画布");
  }

  function regenActive() {
    const t = activeTrip();
    if (!t) return;
    normalizeTrip(t);
    const dests = getDestinations(t);
    if (!dests.length && !t.destination) {
      toast("先添加至少一个目的地城市");
      return;
    }
    if (t.days && t.days.length && !confirm("重抽会覆盖当前日程模板，继续？")) return;
    const days = dayCount(t.startDate, t.endDate) || 3;
    const gen = TravelGenerator.generateItinerary({
      destination: t.destination,
      destinations: dests.length ? dests : undefined,
      days,
      style: t.style || "balanced",
      startDate: t.startDate,
      routeMode: t.routeMode || "linear",
    });
    const companions = t.companions || [];
    const people = t.people;
    const routeMode = t.routeMode || "linear";
    applyGenerated(t, gen);
    t.routeMode = routeMode;
    t.companions = companions;
    t.people = people;
    (t.budget || []).forEach((b) => {
      b.payer = b.payer || "我";
    });
    state.openDays = { 0: true };
    touch(t);
    if (window.TravelLottie) TravelLottie.playSuccessOverlay();
    renderAll();
    switchTab("days");
    hapticOk();
    setConfigCollapsed(true, false);
    toast("已重抽");
    scheduleMapRefresh(true);
  }

  function toggleTheme() {
    const cur = document.documentElement.getAttribute("data-theme") || "light";
    const next = cur === "dark" ? "light" : "dark";
    document.documentElement.setAttribute("data-theme", next);
    localStorage.setItem(THEME_KEY, next);
    hapticLight();
  }

  function isSidebarCollapsed() {
    return document.getElementById("app-shell")
      ? document.getElementById("app-shell").classList.contains("sidebar-collapsed")
      : false;
  }

  function setSidebarCollapsed(collapsed) {
    const shell = $("app-shell") || document.querySelector(".app");
    const fab = $("btn-sidebar-expand");
    const btn = $("btn-sidebar-collapse");
    if (!shell) return;
    shell.classList.toggle("sidebar-collapsed", !!collapsed);
    if (fab) fab.classList.toggle("hidden", !collapsed);
    if (btn) {
      btn.setAttribute("aria-expanded", collapsed ? "false" : "true");
      btn.title = collapsed ? "展开侧栏" : "收起侧栏";
    }
    try {
      localStorage.setItem(SIDEBAR_KEY, collapsed ? "1" : "0");
    } catch (_) {}
    // 布局变宽后刷新地图尺寸
    setTimeout(() => {
      if (window.TravelMap && TravelMap.invalidate) TravelMap.invalidate();
      scheduleMapRefresh(true);
    }, 300);
  }

  function toggleSidebar() {
    setSidebarCollapsed(!isSidebarCollapsed());
    hapticLight();
  }

  function downloadJson(obj, filename) {
    const text = JSON.stringify(obj, null, 2);
    if (window.TravelMobileNative && typeof TravelMobileNative.exportTextFile === "function") {
      TravelMobileNative.exportTextFile(filename, text, "application/json").catch((err) => {
        toast("备份已取消或失败：" + ((err && err.message) || "请重试"));
      });
      return;
    }
    const blob = new Blob([text], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1500);
  }

  function bindFields() {
    [
      ["trip-title", "title"],
      ["trip-start", "startDate"],
      ["trip-end", "endDate"],
      ["trip-summary", "summary"],
      ["trip-notes", "notes"],
    ].forEach(([id, key]) => {
      $(id).addEventListener("input", () => {
        const t = activeTrip();
        if (!t) return;
        t[key] = $(id).value;
        // 改出发日：按各站停留天数重算返回日
        if (key === "startDate" && (t.destinations || []).length) {
          syncTripDatesFromStayDays(t);
        }
        // 改返回日：在站点数>0 时按总日历天重新均分 stayDays（用户手调总长）
        if (key === "endDate" && (t.destinations || []).length) {
          const n = t.destinations.length;
          const total = dayCount(t.startDate, t.endDate) || n;
          t.stayDays = allocateDisplayDays(total, n);
        }
        touch(t);
        if (["title", "startDate"].includes(key)) renderTripList();
        if (key === "startDate" || key === "endDate") {
          renderOverview(t);
          renderDestChips(t);
        }
      });
    });
    $("trip-people").addEventListener("input", () => {
      const t = activeTrip();
      if (!t) return;
      t.people = Math.max(1, Number($("trip-people").value) || 1);
      touch(t);
    });
    $("trip-style").addEventListener("change", () => {
      const t = activeTrip();
      if (!t) return;
      t.style = $("trip-style").value;
      touch(t);
      renderTripList();
    });

    // AI 智能路线解析
    if ($("btn-route-ai-parse")) {
      $("btn-route-ai-parse").addEventListener("click", runRouteAiParse);
    }
    if ($("route-ai-input")) {
      $("route-ai-input").addEventListener("keydown", (e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          runRouteAiParse();
        }
      });
    }

    // 城市搜索选择器（摄影师推荐 / 周边快捷 数据源）
    bindCityPicker();

    // 灵感 pills：动态生成的 data-route / data-city 委托点击
    const pills = $("inspire-pills");
    if (pills) {
      pills.addEventListener("click", (e) => {
        const btn = e.target.closest(".inspire-pill");
        if (!btn) return;
        const t = ensureActiveTrip({ title: "智能路线" });
        if (btn.dataset.route) {
          const raw = btn.dataset.route;
          if ($("route-ai-input")) $("route-ai-input").value = raw;
          let dests = parseInput(raw).map(literalStationLabel).filter(Boolean);
          if (!dests.length) {
            dests = raw
              .split(/\s*→\s*|\s*->\s*/)
              .map((s) => literalStationLabel(s))
              .filter(Boolean);
          }
          if (dests.length) {
            setDestinations(t, dests);
            if (!t.title || t.title === "未命名旅程" || t.title === "智能路线") {
              t.title =
                dests.map(displayCityShort).slice(0, 4).join("→") + " 之旅";
            }
            touch(t);
            renderDestChips(t);
            renderTripList();
            renderOverview(t);
            weatherCacheKey = "";
            loadWeather(false);
            scheduleMapRefresh(true);
            toast("已套用灵感：" + dests.map(displayCityShort).join(" → "));
            hapticOk();
          } else {
            toast("未能解析该灵感路线");
          }
          return;
        }
        if (btn.dataset.city) {
          appendDestinationStop(t, btn.dataset.city);
        }
      });
    }
    document.querySelectorAll('input[name="route-mode"]').forEach((r) => {
      r.addEventListener("change", () => {
        const t = activeTrip();
        if (!t || !r.checked) return;
        t.routeMode = r.value === "loop" ? "loop" : "linear";
        touch(t);
        toast(
          t.routeMode === "loop"
            ? "环线模式：重抽日程时会回到起点城"
            : "线性模式：按城市顺序走完"
        );
      });
    });

    if ($("trip-mood")) {
      $("trip-mood").addEventListener("change", () => {
        const t = activeTrip();
        if (!t) return;
        t.mood = $("trip-mood").value;
        touch(t);
      });
    }
    document.querySelectorAll("#quick-tips input[data-tip]").forEach((inp) => {
      inp.addEventListener("change", () => {
        const t = activeTrip();
        if (!t) return;
        if (!t.tips) t.tips = {};
        t.tips[inp.getAttribute("data-tip")] = inp.checked;
        touch(t);
      });
    });
    ["USD", "EUR", "JPY", "HKD"].forEach((c) => {
      const el = $("rate-" + c);
      if (!el) return;
      el.addEventListener("input", () => {
        state.rates[c] = Number(el.value) || 0;
        save();
        const t = activeTrip();
        if (t) {
          renderBudget(t);
          renderOverview(t);
          renderSplit(t);
        }
      });
    });
  }

  function init() {
    load();
    bindFields();

    $("btn-new-trip").addEventListener("click", () => {
      $("mob-sidebar-backdrop").click();
      if (activeTrip()) {
        state.activeId = null;
        save();
        renderAll();
      }
      $("inspire-prompt").focus();
      toast("输入目的地和天数，生成行程");
    });
    $("btn-new-trip-empty"); // may not exist
    $("btn-blank-trip").addEventListener("click", createBlank);
    $("inspire-prompt").addEventListener("input", previewPlan);
    $("btn-inspire").addEventListener("click", runGacha);
    $("inspire-prompt").addEventListener("keydown", (e) => {
      if (e.key === "Enter" && !e.isComposing) runGacha();
    });

    document.querySelectorAll("#mood-chips .chip").forEach((chip) => {
      chip.addEventListener("click", () => {
        document.querySelectorAll("#mood-chips .chip").forEach((c) => c.classList.remove("active"));
        chip.classList.add("active");
        state.moodStyle = chip.dataset.style;
        hapticLight();
      });
    });

    $("wiz-cancel").addEventListener("click", closeWizard);
    $("wiz-ok").addEventListener("click", createFromWizard);
    $("wizard-mask").addEventListener("click", (e) => {
      if (e.target === $("wizard-mask")) closeWizard();
    });
    // long-press style: double-click brand open wizard
    const brand = document.querySelector(".brand");
    if (brand) brand.addEventListener("dblclick", openWizard);

    $("btn-theme").addEventListener("click", toggleTheme);

    // 左侧栏收起 / 展开
    if ($("btn-sidebar-collapse")) {
      $("btn-sidebar-collapse").addEventListener("click", (e) => {
        e.stopPropagation();
        if (window.innerWidth < 1100) $("mob-sidebar-backdrop").click();
        else setSidebarCollapsed(true);
        hapticLight();
      });
    }
    if ($("btn-sidebar-expand")) {
      $("btn-sidebar-expand").addEventListener("click", () => {
        setSidebarCollapsed(false);
        hapticLight();
      });
    }
    // 恢复上次侧栏状态
    try {
      if (localStorage.getItem(SIDEBAR_KEY) === "1") {
        setSidebarCollapsed(true);
      }
    } catch (_) {}
    // 快捷键 [ 切换侧栏
    document.addEventListener("keydown", (e) => {
      if (e.key !== "[" || e.ctrlKey || e.metaKey || e.altKey) return;
      const tag = (e.target && e.target.tagName) || "";
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      e.preventDefault();
      toggleSidebar();
    });
    $("edit-route").addEventListener("click", () => {
      if (document.body.classList.contains("mob-view-map")) switchTab("days");
      setConfigCollapsed(false, false);
      $("config-rail").scrollIntoView({ block: "start" });
      $("route-ai-input").focus({ preventScroll: true });
    });
    $("apply-route").addEventListener("click", () => {
      if (!getDestinations(activeTrip()).length && $("route-ai-input").value.trim()) {
        $("btn-route-ai-parse").click();
        return;
      }
      regenActive();
    });
    $("btn-regen").addEventListener("click", regenActive);
    $("btn-delete-trip").addEventListener("click", () => {
      const t = activeTrip();
      if (!t) return;
      if (!confirm("删除这段旅程？")) return;
      state.trips = state.trips.filter((x) => x.id !== t.id);
      state.activeId = state.trips[0] ? state.trips[0].id : null;
      save();
      renderAll();
      toast("已删除");
    });
    $("btn-export-all").addEventListener("click", () => {
      const jsonText =
        window.TravelExport && TravelExport.bundleToBackupJson
          ? TravelExport.bundleToBackupJson(state.trips, state.rates, gearList)
          : JSON.stringify(
              { version: 2, trips: state.trips, rates: state.rates, gearList },
              null,
              2
            );
      openExportPreview({
        title: "全量 JSON 备份（含器材库）",
        filename: "travel-all.json",
        mime: "application/json;charset=utf-8",
        content: jsonText,
        doneToast: "已导出完整备份（含器材库）",
      });
    });
    $("btn-export-one").addEventListener("click", () => {
      const t = activeTrip();
      if (!t) return;
      const safe = (t.title || "trip").replace(/[\\/:*?"<>|]/g, "_");
      openExportPreview({
        title: "单行程 JSON 备份",
        filename: safe + ".json",
        mime: "application/json;charset=utf-8",
        content: JSON.stringify({ trip: t }, null, 2),
        doneToast: "已导出 JSON 工程备份",
      });
    });
    $("btn-print").addEventListener("click", () => window.print());
    $("btn-import").addEventListener("click", () => $("import-file").click());
    $("import-file").addEventListener("change", (e) => {
      const f = e.target.files && e.target.files[0];
      if (!f) return;
      const importEpoch = accountEpoch;
      const reader = new FileReader();
      reader.onload = () => {
        if (importEpoch !== accountEpoch) return;
        try {
          const data = JSON.parse(reader.result);
          let trips = [];
          if (Array.isArray(data.trips)) trips = data.trips;
          else if (data.trip) trips = [data.trip];
          else if (Array.isArray(data.days)) trips = [data];
          if (data.rates && typeof data.rates === "object") {
            state.rates = Object.assign(state.rates, data.rates);
          }
          if (Array.isArray(data.gearList)) {
            const byKey = new Map();
            gearList.forEach((g, idx) => {
              const k = g && g.name ? `${g.name}|${g.weight || ""}` : "";
              if (k) byKey.set(k, idx);
            });
            data.gearList.forEach((g) => {
              if (!g || typeof g !== "object") return;
              const k = g.name ? `${g.name}|${g.weight || ""}` : "";
              const copy = Object.assign({}, g, { id: g.id || uid() });
              if (k && byKey.has(k)) {
                gearList[byKey.get(k)] = copy;
              } else {
                gearList.push(copy);
              }
            });
          }
          const usedIds = new Set(state.trips.map((x) => x && x.id).filter(Boolean));
          const imported = [];
          trips.forEach((rawTr) => {
            if (!rawTr || typeof rawTr !== "object") return;
            const tr = JSON.parse(JSON.stringify(rawTr));
            if (!tr.id || usedIds.has(tr.id)) {
              tr.id = uid();
            }
            usedIds.add(tr.id);
            state.trips.unshift(tr);
            imported.push(tr);
          });
          if (imported[0]) state.activeId = imported[0].id;
          save();
          renderAll();
          toast("导入成功（已防重复 ID）");
        } catch (err) {
          toast("导入失败：JSON 格式无效");
        }
      };
      reader.readAsText(f, "utf-8");
      e.target.value = "";
    });

    // 攻略识别导入
    bindGuideImportUI();

    document.querySelectorAll(".tab").forEach((tab) => {
      tab.addEventListener("click", () => {
        switchTab(tab.dataset.tab);
        hapticLight();
      });
    });

    $("btn-add-day").addEventListener("click", () => {
      const t = activeTrip();
      if (!t) return;
      if (!t.days) t.days = [];
      t.days.push({
        date: t.endDate || t.startDate || "",
        city: primaryCity(t) || "",
        title: "新的一天",
        activities: [{ time: "", place: "", note: "" }],
      });
      state.openDays[t.days.length - 1] = true;
      touch(t);
      renderDays(t);
      renderOverview(t);
    });

    $("btn-gen-days").addEventListener("click", () => {
      const t = activeTrip();
      if (!t) return;
      normalizeTrip(t);
      if ((getDestinations(t).length || t.destination) && window.TravelGenerator) {
        regenActive();
        return;
      }
      const n = dayCount(t.startDate, t.endDate);
      if (!n) {
        toast("补全日期");
        return;
      }
      const start = parseDate(t.startDate);
      const city0 = primaryCity(t);
      t.days = [];
      for (let i = 0; i < n; i++) {
        const d = new Date(start);
        d.setDate(d.getDate() + i);
        t.days.push({
          date: fmtDate(d),
          city: city0 || "",
          title: "D" + (i + 1),
          activities: [{ time: "09:00", place: "", note: "" }],
        });
      }
      state.openDays = { 0: true };
      touch(t);
      renderDays(t);
      renderOverview(t);
    });

    $("btn-add-budget").addEventListener("click", () => {
      const t = activeTrip();
      if (!t) return;
      if (!t.budget) t.budget = [];
      t.budget.push({
        dayIndex: "",
        category: "餐饮",
        note: "",
        amount: 0,
        currency: "CNY",
        paid: false,
        payer: "我",
      });
      touch(t);
      renderBudget(t);
      renderOverview(t);
      renderSplit(t);
      const last = $("budget-tbody").lastElementChild;
      const summary = last.querySelector(".bill-summary button");
      if (summary.offsetWidth) summary.click();
      last.querySelector('input[type="number"]').select();
      last.scrollIntoView({block: "center"});
      hapticLight();
    });

    const btnSeed = $("btn-seed-budget");
    if (btnSeed) {
      btnSeed.addEventListener("click", () => {
        const t = activeTrip();
        if (!t) return;
        seedBudgetByDays(t);
      });
    }

    const btnPackWx = $("btn-pack-weather");
    if (btnPackWx) {
      btnPackWx.addEventListener("click", () => {
        const t = activeTrip();
        if (!t) return;
        applyWeatherPack(t);
      });
    }

    $("btn-add-companion").addEventListener("click", () => {
      const t = activeTrip();
      if (!t) return;
      const name = $("companion-name").value.trim();
      if (!name) {
        toast("写个名字");
        return;
      }
      if (!t.companions) t.companions = [];
      if (t.companions.includes(name) || name === "我") {
        toast("已在场");
        return;
      }
      t.companions.push(name);
      $("companion-name").value = "";
      touch(t);
      renderSplit(t);
      renderBudget(t);
      hapticOk();
    });

    $("btn-add-pack").addEventListener("click", () => {
      const t = activeTrip();
      if (!t) return;
      if (!t.pack) t.pack = [];
      t.pack.push({ name: "", cat: "其他", done: false });
      touch(t);
      renderPack(t);
      renderOverview(t);
    });

    $("btn-pack-template").addEventListener("click", () => {
      const t = activeTrip();
      if (!t) return;
      if (!t.pack) t.pack = [];
      PACK_TEMPLATE.forEach((item) => {
        if (!t.pack.some((p) => p.name === item.name)) {
          t.pack.push({ name: item.name, cat: item.cat, done: false });
        }
      });
      touch(t);
      renderPack(t);
      renderOverview(t);
      toast("模板已铺上");
    });

    const btnMap = $("btn-refresh-map");
    if (btnMap) {
      btnMap.addEventListener("click", () => {
        scheduleMapRefresh(true);
        toast("正在刷新地图路线…");
      });
    }

    // 地图选点
    if ($("chk-map-pick")) {
      $("chk-map-pick").addEventListener("change", () => {
        const on = $("chk-map-pick").checked;
        if (on) {
          const t = activeTrip();
          fillMapPickDaySelect(t);
          if (!t || !t.days || !t.days.length) {
            toast("请先添加日程天再选点");
            $("chk-map-pick").checked = false;
            syncMapPickMode(false);
            return;
          }
          switchTab("days");
          toast("选点模式：点击地图添加站点");
        }
        syncMapPickMode(on);
        hapticLight();
      });
    }
    if ($("map-pick-day")) {
      $("map-pick-day").addEventListener("change", () => {
        const di = Number($("map-pick-day").value);
        // 切换目标日 → 只加载该日城市地图，更快
        if (Number.isFinite(di)) {
          scheduleMapRefresh(true, di, false, { cityOnly: true });
        }
        if ($("chk-map-pick") && $("chk-map-pick").checked) {
          toast(
            "当前城市/选点日：" +
              ($("map-pick-day").selectedOptions[0]
                ? $("map-pick-day").selectedOptions[0].textContent
                : "D" + (di + 1))
          );
        }
      });
    }
    window.addEventListener("travel-map-pin-moved", () => {
      const t = activeTrip();
      if (!t) return;
      // 仅选点模式下会触发有效拖动
      if (!$("chk-map-pick") || !$("chk-map-pick").checked) return;
      touch(t);
      updateRouteStats(t);
      toast("钉点位置已更新（选点模式）");
    });

    const btnOptAll = $("btn-optimize-all");
    if (btnOptAll) {
      btnOptAll.addEventListener("click", () => {
        const t = activeTrip();
        if (!t) return;
        optimizeAllDays(t);
      });
    }

    $("btn-undo").addEventListener("click", undo);

    $("btn-dup-trip").addEventListener("click", () => {
      const t = activeTrip();
      if (!t) return;
      withUndo(() => {
        const copy = JSON.parse(JSON.stringify(t));
        copy.id = uid();
        copy.title = (copy.title || "旅程") + " · 副本";
        copy.updatedAt = Date.now();
        state.trips.unshift(copy);
        state.activeId = copy.id;
        save();
      });
      renderAll();
      scheduleMapRefresh(true);
      loadWeather(true);
      toast("已复制整段行程");
    });

    if ($("btn-export-ics")) {
      $("btn-export-ics").addEventListener("click", () => {
        const t = activeTrip();
        if (!t || !window.TravelExport || !TravelExport.tripToIcs) {
          toast("导出模块未就绪");
          return;
        }
        if (!t.days || !t.days.length) {
          toast("没有可导出的日程天");
          return;
        }
        const safe = (t.title || "trip").replace(/[\\/:*?"<>|]/g, "_");
        openExportPreview({
          title: "系统日历 (.ics)",
          filename: safe + ".ics",
          mime: "text/calendar;charset=utf-8",
          content: TravelExport.tripToIcs(t),
          doneToast: "已导出日历 ICS",
        });
      });
    }

    if ($("btn-config-collapse")) {
      $("btn-config-collapse").addEventListener("click", () => {
        const bar = $("config-rail");
        const next = !(bar && bar.classList.contains("is-collapsed"));
        setConfigCollapsed(next);
        hapticLight();
      });
      try {
        if (localStorage.getItem(CONFIG_COLLAPSE_KEY) === "1") {
          setConfigCollapsed(true);
        }
      } catch (_) {}
    }

    if ($("map-focus-day")) {
      $("map-focus-day").addEventListener("change", () => {
        const v = $("map-focus-day").value;
        if (v === "all") {
          scheduleMapRefresh(true, undefined, false, {
            cityOnly: false,
            allDays: true,
            allowAll: true,
          });
          toast("地图显示全部日（跨城）");
        } else {
          scheduleMapRefresh(true, Number(v), false, { cityOnly: true });
          toast("仅加载 D" + (Number(v) + 1) + " 所在城市");
        }
      });
    }

    // 地图内地点搜索（POI / 道路 / 城市，偏置当前地图中心）
    async function runMapSearch() {
      const input = $("map-search-input");
      const box = $("map-search-results");
      if (!input || !box || !window.TravelMap || !TravelMap.searchPlaces) {
        toast("地图搜索未加载");
        return;
      }
      const q = input.value.trim();
      if (q.length < 1) {
        toast("请输入要搜索的地点，如：西湖、雷峰塔、外滩");
        return;
      }
      box.hidden = false;
      box.innerHTML =
        '<div class="map-search-item"><small>正在地图中搜索「' +
        escapeHtml(q) +
        "」…</small></div>";
      if (TravelMap.clearSearchMarkers) TravelMap.clearSearchMarkers();

      const t = activeTrip();
      // 搜索默认偏置「当前工作日」所在城市，避免全国扫
      const di =
        getWorkingDayIndex(t) != null
          ? getWorkingDayIndex(t)
          : Number($("map-pick-day") && $("map-pick-day").value) || 0;
      const bias =
        t && t.days && t.days[di]
          ? dayCityOf(t, t.days[di])
          : primaryCity(t) || "";

      let list = [];
      try {
        // 严格只搜当前城，不扫全国其它地区
        list = await TravelMap.searchPlaces(q, bias, {
          nearMap: true,
          cityOnly: true,
          cityLimit: true,
        });
      } catch (err) {
        console.warn(err);
      }
      mapSearchHit = null;
      if (!list.length) {
        box.innerHTML =
          '<div class="map-search-item"><small>在「' +
          escapeHtml(bias || "当前城") +
          "」未找到「" +
          escapeHtml(q) +
          "」。可换当前城关键词、切换「选点目标日」，或直接用地图「选点」模式点击定位。</small></div>";
        toast("未搜到相关地点 · 可换词或用地图选点");
        return;
      }

      function selectHit(hit, index) {
        mapSearchHit = hit;
        box.querySelectorAll(".map-search-item").forEach((el, j) => {
          el.classList.toggle("is-active", j === index);
        });
        TravelMap.flyTo(hit.lat, hit.lng, 16);
        toast("已定位：" + (hit.name || hit.label));
      }

      box.innerHTML = "";
      const tip = document.createElement("div");
      tip.className = "map-search-item";
      tip.innerHTML =
        "<small>找到 " +
        list.length +
        " 处 · 点列表或地图粉点定位 · 再点「加入当日」</small>";
      tip.style.cursor = "default";
      box.appendChild(tip);

      list.forEach((hit, i) => {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "map-search-item" + (i === 0 ? " is-active" : "");
        const typeBit = hit.type ? " · " + hit.type : "";
        btn.innerHTML =
          "<strong>" +
          (i + 1) +
          ". " +
          escapeHtml(hit.name || hit.label) +
          "</strong><small>" +
          escapeHtml(hit.label || "") +
          escapeHtml(typeBit) +
          "</small>";
        btn.addEventListener("click", () => selectHit(hit, i));
        box.appendChild(btn);
      });

      mapSearchHit = list[0];
      if (TravelMap.showSearchMarkers) {
        TravelMap.showSearchMarkers(list, (hit) => {
          const idx = list.indexOf(hit);
          selectHit(hit, idx >= 0 ? idx : 0);
        });
      } else {
        TravelMap.flyTo(list[0].lat, list[0].lng, 15);
      }
      toast("找到 " + list.length + " 个地点");
    }

    function addMapSearchHitToDay() {
      const t = activeTrip();
      if (!t) {
        toast("请先打开行程");
        return;
      }
      if (!mapSearchHit) {
        toast("请先搜索地点，并在结果里点选一项");
        return;
      }
      if (!t.days || !t.days.length) {
        toast("请先添加日程天");
        return;
      }
      let di = Number($("map-pick-day") && $("map-pick-day").value);
      if (!Number.isFinite(di) || di < 0 || di >= t.days.length) di = 0;
      const day = t.days[di];
      const hit = mapSearchHit;
      withUndo(() => {
        if (!day.activities) day.activities = [];
        day.activities.push({
          time: "",
          place: hit.name || hit.label,
          note: "地图搜索",
          lat: hit.lat,
          lng: hit.lng,
          _geoCity: dayCityOf(t, day) || "",
          _mapPinned: true,
        });
        touch(t);
      });
      state.openDays[di] = true;
      renderDays(t);
      renderOverview(t);
      if (TravelMap.clearSearchMarkers) TravelMap.clearSearchMarkers();
      scheduleMapRefresh(true, di);
      const box = $("map-search-results");
      if (box) box.hidden = true;
      hapticOk();
      toast("已加入 D" + (di + 1) + " · " + (hit.name || hit.label));
    }

    if ($("map-search-go")) {
      $("map-search-go").addEventListener("click", runMapSearch);
    }
    if ($("map-search-add")) {
      $("map-search-add").addEventListener("click", addMapSearchHitToDay);
    }
    if ($("map-amap-key") && window.TravelMap) {
      $("map-amap-key").addEventListener("click", () => {
        const curKey = TravelMap.getAmapKey ? TravelMap.getAmapKey() : "";
        const curSec = TravelMap.getSecurityCode
          ? TravelMap.getSecurityCode()
          : "";
        const nextKey = window.prompt(
          "高德「Web端(JS API)」Key\n控制台创建应用后添加 Key，类型选 Web端(JS API)。\n留空并确定可清除。",
          curKey || ""
        );
        if (nextKey == null) return;
        const nextSec = window.prompt(
          "安全密钥 securityJsCode（JS API 2.0 必填）\n在 Key 详情里查看/设置安全密钥，并配置域名白名单（127.0.0.1）。\n可留空（不推荐）。",
          curSec || ""
        );
        if (nextSec == null) return;
        if (TravelMap.setAmapKey) TravelMap.setAmapKey(nextKey, nextSec);
        try {
          localStorage.removeItem("travel_geo_cache_amap_v1");
          localStorage.removeItem("travel_geo_cache_v4");
          localStorage.removeItem("travel_geo_cache_v3");
        } catch (_) {}
        toast(
          nextKey && nextKey.trim()
            ? "已保存高德配置 · 刷新页面后生效更稳"
            : "已清除高德 Key"
        );
        // 尝试立即拉起地图
        if (TravelMap.ensureAmapSdk) {
          if (nextKey && nextKey.trim()) {
            TravelMap.ensureAmapSdk()
              .then(() => {
                TravelMap.ensureMap();
                scheduleMapRefresh(true);
                toast("高德地图已就绪");
              })
              .catch((e) => {
                console.warn(e);
                TravelMap.ensureMap();
                scheduleMapRefresh(true);
                toast("高德加载失败，已自动回退免 Key 开源地图");
              });
          } else {
            TravelMap.ensureMap();
            scheduleMapRefresh(true);
          }
        }
      });
    }

    if ($("map-search-input")) {
      $("map-search-input").addEventListener("keydown", (e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          runMapSearch();
        }
      });
      // 输入时短防抖自动搜（更像地图内搜索）
      let mapSearchTimer = null;
      $("map-search-input").addEventListener("input", () => {
        clearTimeout(mapSearchTimer);
        const q = $("map-search-input").value.trim();
        if (q.length < 2) {
          const box = $("map-search-results");
          if (box) {
            box.hidden = true;
            box.innerHTML = "";
          }
          if (window.TravelMap && TravelMap.clearSearchMarkers) {
            TravelMap.clearSearchMarkers();
          }
          mapSearchHit = null;
          return;
        }
        mapSearchTimer = setTimeout(runMapSearch, 550);
      });
    }

    $("btn-export-md").addEventListener("click", () => {
      const t = activeTrip();
      if (!t || !window.TravelExport) return;
      const safe = (t.title || "trip").replace(/[\\/:*?"<>|]/g, "_");
      openExportPreview({
        title: "Markdown 文档",
        filename: safe + ".md",
        mime: "text/markdown;charset=utf-8",
        content: TravelExport.tripToMarkdown(t),
        doneToast: "已导出 Markdown",
      });
    });

    $("btn-export-html").addEventListener("click", () => {
      const t = activeTrip();
      if (!t || !window.TravelExport) return;
      const safe = (t.title || "trip").replace(/[\\/:*?"<>|]/g, "_");
      openExportPreview({
        title: "手机离线路书 (HTML)",
        filename: safe + "-share.html",
        mime: "text/html;charset=utf-8",
        content: TravelExport.tripToShareHtml(t),
        isHtml: true,
        doneToast: "已导出手机离线路书，断网也可查",
      });
    });

    $("btn-export-editorial").addEventListener("click", () => {
      const t = activeTrip();
      if (!t || !window.TravelExport) return;
      let lightHtml = "";
      if (lastAstro && window.TravelAstro) {
        lightHtml = `<div class="light"><h3>Light Notes</h3>
          日出 ${TravelAstro.fmtHM(lastAstro.sunrise)} · 日落 ${TravelAstro.fmtHM(
          lastAstro.sunset
        )}</div>`;
      }
      const safe = (t.title || "trip").replace(/[\\/:*?"<>|]/g, "_");
      openExportPreview({
        title: "摄影志图文画报",
        filename: safe + "-editorial.html",
        mime: "text/html;charset=utf-8",
        content: TravelExport.tripToEditorialHtml(t, { lightHtml }),
        isHtml: true,
        onAfterDownload: () => shutterClick(),
        doneToast: "摄影志已导出",
      });
    });

    $("btn-copy-share").addEventListener("click", () => {
      const t = activeTrip();
      if (!t) return;
      copyShare(t);
    });

    // 摄影功能已常驻：进入行程时预加载光影
    if (activeTrip()) {
      setTimeout(() => refreshLightPanel(), 400);
    }

    if ($("btn-refresh-light")) {
      $("btn-refresh-light").addEventListener("click", () => refreshLightPanel());
    }
    if ($("light-day-select")) {
      $("light-day-select").addEventListener("change", () => refreshLightPanel());
    }
    if ($("btn-snap-magic")) {
      $("btn-snap-magic").addEventListener("click", () => snapAllToMagic());
    }
    if ($("btn-add-gear")) {
      $("btn-add-gear").addEventListener("click", () => {
        gearList.push({
          id: uid(),
          name: "新装备",
          cat: "其他",
          weight: 100,
          wh: 0,
          qty: 1,
          on: true,
        });
        save();
        renderGear();
        shutterClick();
      });
    }
    if ($("airline-preset")) {
      $("airline-preset").addEventListener("change", () => renderGearSummary());
    }
    if ($("chk-caution")) {
      $("chk-caution").addEventListener("change", () => {
        scheduleMapRefresh(true);
        toast(
          $("chk-caution").checked
            ? "已叠加示意安全圈（非真实热力图）"
            : "已关闭示意安全圈"
        );
      });
    }
    ["lens-sensor", "lens-focal", "lens-time-dial"].forEach((id) => {
      const el = $(id);
      if (!el) return;
      el.addEventListener("input", () => {
        updateLensUI();
        if (id === "lens-time-dial") hapticLight();
      });
    });

    if ($("btn-buddy-post")) {
      $("btn-buddy-post").addEventListener("click", () => {
        if (!window.TravelPhotoExtra) return;
        const card = {
          id: uid(),
          name: $("buddy-name").value.trim() || "匿名",
          role: $("buddy-role").value,
          city: $("buddy-city").value.trim(),
          style: $("buddy-style").value.trim(),
          start: $("buddy-start").value,
          end: $("buddy-end").value,
        };
        const all = TravelPhotoExtra.loadBuddies();
        all.push(card);
        TravelPhotoExtra.saveBuddies(all);
        renderBuddyBoard();
        shutterClick();
        toast("已发布到本地搭子板");
      });
    }
    if ($("btn-buddy-match")) {
      $("btn-buddy-match").addEventListener("click", () => {
        const t = activeTrip();
        if (!t || !window.TravelPhotoExtra) return;
        const hits = TravelPhotoExtra.matchBuddies(
          primaryCity(t) || t.destination,
          t.startDate,
          t.endDate,
          null
        );
        const box = $("buddy-board");
        if (!hits.length) {
          box.innerHTML =
            '<p class="hint-text">没有重合的本地卡片。可先发布或放宽城市名。</p>';
          return;
        }
        box.innerHTML = hits
          .map(
            (b) => `<div class="buddy-card">
            <h4>匹配 · ${escapeHtml(b.name)} · ${
              b.role === "model" ? "模特" : "摄影师"
            }</h4>
            <div class="buddy-meta">${escapeHtml(b.city)} · ${escapeHtml(
              b.start
            )}~${escapeHtml(b.end)}<br/>${escapeHtml(b.style || "")}</div>
          </div>`
          )
          .join("");
        toast("找到 " + hits.length + " 条重合");
      });
    }
    if ($("btn-tfp-copy")) {
      $("btn-tfp-copy").addEventListener("click", async () => {
        try {
          await navigator.clipboard.writeText(TFP_TEXT);
          toast("TFP 协议模板已复制");
        } catch (_) {
          toast("复制失败");
        }
      });
    }

    $("btn-help").addEventListener("click", () => {
      $("help-mask").classList.remove("hidden");
    });
    $("help-close").addEventListener("click", () => {
      $("help-mask").classList.add("hidden");
    });
    $("help-mask").addEventListener("click", (e) => {
      if (e.target === $("help-mask")) $("help-mask").classList.add("hidden");
    });

    document.querySelectorAll("[data-note-tpl]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const t = activeTrip();
        if (!t) return;
        const key = btn.getAttribute("data-note-tpl");
        const tpl = NOTE_TPL[key];
        if (!tpl) return;
        t.notes = (t.notes ? t.notes + "\n" : "") + tpl;
        $("trip-notes").value = t.notes;
        touch(t);
        toast("已插入模板");
      });
    });

    $("btn-add-remind").addEventListener("click", () => {
      const t = activeTrip();
      if (!t) return;
      const text = $("remind-input").value.trim();
      if (!text) {
        toast("写一句提醒");
        return;
      }
      if (!t.reminds) t.reminds = [];
      withUndo(() => {
        t.reminds.push({ text, done: false });
        touch(t);
      });
      $("remind-input").value = "";
      renderReminds(t);
      hapticLight();
    });
    $("remind-input").addEventListener("keydown", (e) => {
      if (e.key === "Enter") $("btn-add-remind").click();
    });

    $("btn-refresh-weather").addEventListener("click", () => {
      weatherCityCache = {};
      weatherCacheKey = "";
      loadWeather(true);
    });

    const search = $("trip-search");
    if (search) {
      search.addEventListener("input", () => {
        state.search = search.value;
        renderTripList();
      });
    }

    // 侧栏「灵感生成」双击打开精修向导
    $("btn-new-trip").addEventListener("dblclick", openWizard);

    // 日期变更后刷新天气
    $("trip-start").addEventListener("change", () => {
      weatherCacheKey = "";
      loadWeather(true);
    });
    $("trip-end").addEventListener("change", () => {
      weatherCacheKey = "";
      loadWeather(true);
    });

    document.addEventListener("keydown", (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key === "z") {
        const tag = (e.target && e.target.tagName) || "";
        if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
        e.preventDefault();
        undo();
      }
      if (e.key === "?" && !e.ctrlKey && !e.metaKey) {
        const tag = (e.target && e.target.tagName) || "";
        if (tag === "INPUT" || tag === "TEXTAREA") return;
        $("help-mask").classList.remove("hidden");
      }
      if (e.key === "Escape") {
        $("help-mask").classList.add("hidden");
        $("wizard-mask").classList.add("hidden");
        if ($("guide-import-mask")) $("guide-import-mask").classList.add("hidden");
        if ($("mob-more-mask")) $("mob-more-mask").classList.add("hidden");
      }
    });

    // 点击地图图钉时反向滚动高亮日程卡片
    document.addEventListener("travel-map-select-activity", (ev) => {
      const d = ev && ev.detail;
      if (!d) return;
      state.openDays[d.di] = true;
      const t = activeTrip();
      if (t) renderDays(t);
      setTimeout(() => {
        const targetRow = document.querySelector(`.act-row[data-day-index="${d.di}"][data-act-index="${d.ai}"]`);
        if (targetRow) {
          targetRow.scrollIntoView({ behavior: "smooth", block: "center" });
          targetRow.classList.add("is-spot-highlighted");
          setTimeout(() => targetRow.classList.remove("is-spot-highlighted"), 2000);
        }
      }, 60);
    });

    // 初始化多端协同客户端 & 城市攻略库按钮
    if (window.TravelSyncClient) {
      TravelSyncClient.init({
        toast,
        onRemoteTripSynced: (remoteTrip) => {
          const idx = state.trips.findIndex((x) => x.id === remoteTrip.id);
          if (idx >= 0) state.trips[idx] = remoteTrip;
          else state.trips.unshift(remoteTrip);
          if (!state.activeId) state.activeId = remoteTrip.id;
          save();
          renderAll();
        },
        onCloudTripsPulled: (cloudTrips) => {
          cloudTrips.forEach((ct) => {
            const idx = state.trips.findIndex((x) => x.id === ct.id);
            if (idx >= 0) {
              if ((ct.version || 0) >= (state.trips[idx].version || 0)) state.trips[idx] = ct;
            } else {
              state.trips.push(ct);
            }
          });
          if (!state.activeId && state.trips[0]) state.activeId = state.trips[0].id;
          save();
          renderAll();
        },
        onWsTripUpdated: () => {
          if (window.TravelSyncClient) TravelSyncClient.pullCloudTrips();
        },
        onWsSpotEvent: (msg) => {
          toast(`${(msg.actor && msg.actor.display_name) || "旅伴"} 更新了机位互动`);
        },
        onSwitchAccount: (targetAccountId) => switchAccountSpace(targetAccountId),
      });
      const tCur = activeTrip();
      if (tCur && tCur.id && TravelSyncClient.isLoggedIn()) {
        TravelSyncClient.connectTripWs(tCur.id);
      }
    }

    const bindOptionalBtn = (id, fn) => {
      const b = $(id);
      if (b) b.addEventListener("click", fn);
    };
    bindOptionalBtn("btn-collab-sync", () => {
      if (window.TravelSyncClient) TravelSyncClient.openCollabModal(activeTrip());
    });
    bindOptionalBtn("btn-account-avatar", () => {
      if (window.TravelSyncClient) TravelSyncClient.openCollabModal(activeTrip());
    });
    bindOptionalBtn("btn-collab-sync-sidebar", () => {
      if (window.TravelSyncClient) TravelSyncClient.openCollabModal(activeTrip());
    });
    bindOptionalBtn("btn-mob-sync", () => {
      if (window.TravelSyncClient) TravelSyncClient.openCollabModal(activeTrip());
    });
    bindOptionalBtn("btn-mob-drawer", () => {
      const shell = document.getElementById("app-shell");
      const bd = $("mob-sidebar-backdrop");
      if (shell) {
        const open = shell.classList.toggle("mob-sidebar-open");
        if (bd) bd.classList.toggle("hidden", !open);
      }
    });
    const mobBackdrop = $("mob-sidebar-backdrop");
    if (mobBackdrop) {
      mobBackdrop.addEventListener("click", () => {
        const shell = document.getElementById("app-shell");
        if (shell) shell.classList.remove("mob-sidebar-open");
        mobBackdrop.classList.add("hidden");
      });
    }
    if (window.TravelMobileNative && typeof TravelMobileNative.init === "function") {
      TravelMobileNative.init({ toast });
    }

    // PWA 安装快捷引导（Android/桌面 Chrome 自动捕获；iOS Safari 给轻量提示）
    let deferredPwaPrompt = null;
    const pwaBtn = $("btn-pwa-install");
    const isStandalone =
      (window.matchMedia && window.matchMedia("(display-mode: standalone)").matches) ||
      window.navigator.standalone === true;
    const isNativeApp = !!(window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform());
    const isIosSafari =
      !isStandalone &&
      !isNativeApp &&
      /iPhone|iPad|iPod/i.test(navigator.userAgent || "") &&
      !/CriOS|FxiOS/i.test(navigator.userAgent || "");

    if (pwaBtn && isIosSafari) {
      pwaBtn.classList.remove("hidden");
    }
    window.addEventListener("beforeinstallprompt", (ev) => {
      ev.preventDefault();
      deferredPwaPrompt = ev;
      if (pwaBtn && !isStandalone && !isNativeApp) pwaBtn.classList.remove("hidden");
    });
    window.addEventListener("appinstalled", () => {
      deferredPwaPrompt = null;
      if (pwaBtn) pwaBtn.classList.add("hidden");
      toast("已安装到主屏幕，可离线打开");
    });
    bindOptionalBtn("btn-pwa-install", async () => {
      if (deferredPwaPrompt) {
        deferredPwaPrompt.prompt();
        try {
          await deferredPwaPrompt.userChoice;
        } catch (_) {}
        deferredPwaPrompt = null;
        if (pwaBtn) pwaBtn.classList.add("hidden");
      } else if (isIosSafari) {
        toast("点 Safari 底部分享按钮「↑」→「添加到主屏幕」即可全屏使用");
      }
    });
    bindOptionalBtn("btn-city-intel", () => {
      if (!window.TravelIntelUI) return;
      TravelIntelUI.openIntelPanel(activeTrip(), {
        toast,
        onInsertToTrip: (card) => {
          const t = activeTrip();
          if (!t || !t.days || !t.days.length) {
            toast("请先打开或新建一个行程");
            return;
          }
          const di = getWorkingDayIndex(t);
          const content = card.content || {};
          t.days[di].activities.push({
            time: "",
            place: card.title,
            note: content.avoidTip || content.note || "",
            lat: content.lat,
            lng: content.lng,
            coordSystem: content.coordSystem || "wgs84",
            coordStatus: content.lat != null ? "verified" : "unresolved",
            intelMeta: {
              category: card.category,
              ticketInfo: content.ticketInfo || "",
              costEst: content.costEst || "",
              avoidTip: content.avoidTip || "",
              rainBackup: content.rainBackup || "",
              verified: card.verification_status === "verified",
            },
          });
          state.openDays[di] = true;
          touch(t);
          renderDays(t);
          scheduleMapRefresh(true, di);
          toast(`已插入 D${di + 1}：${card.title}`);
        },
      });
    });
    const settingsHooks = {
      toast,
      activeTrip,
      onAppearanceChanged: ({ autoCollapse }) => {
        if (autoCollapse) {
          const cur = activeTrip();
          if (cur && ((cur.destinations && cur.destinations.length) || (cur.days && cur.days.some((d) => d.activities && d.activities.length)))) {
            setConfigCollapsed(true);
          }
        }
      },
      onMapKeyChanged: (nextKey) => {
        try {
          localStorage.removeItem("travel_geo_cache_amap_v1");
          localStorage.removeItem("travel_geo_cache_v4");
          localStorage.removeItem("travel_geo_cache_v3");
        } catch (_) {}
        if (window.TravelMap) {
          if (nextKey && TravelMap.ensureAmapSdk) {
            TravelMap.ensureAmapSdk()
              .then(() => {
                TravelMap.ensureMap && TravelMap.ensureMap();
                scheduleMapRefresh(true);
              })
              .catch(() => {});
          } else {
            TravelMap.ensureMap && TravelMap.ensureMap();
            scheduleMapRefresh(true);
          }
        }
      },
      onDraftImported: (draft) => {
        draft.id = uid();
        state.trips.unshift(draft);
        state.activeId = draft.id;
        save();
        renderAll();
        toast("已导入 ChatGPT 路书");
      },
    };
    bindOptionalBtn("btn-ai-settings", () => {
      if (!window.TravelIntelUI) return;
      TravelIntelUI.openAiSettingsModal(settingsHooks);
    });
    bindOptionalBtn("btn-app-settings", () => {
      if (!window.TravelIntelUI) return;
      TravelIntelUI.openAppSettingsModal(settingsHooks, "appearance");
    });
    bindOptionalBtn("btn-app-settings-sidebar", () => {
      if (!window.TravelIntelUI) return;
      TravelIntelUI.openAppSettingsModal(settingsHooks, "appearance");
    });

    // 顶栏分组下拉菜单：导出与分享 / 更多
    const closeTopMenus = () => {
      ["export-menu-popover", "more-menu-popover"].forEach((id) => {
        const p = $(id);
        if (p) p.classList.add("hidden");
      });
      ["btn-export-menu", "btn-more-menu"].forEach((id) => {
        const b = $(id);
        if (b) b.setAttribute("aria-expanded", "false");
      });
    };
    const wireTopMenu = (btnId, popId) => {
      const btn = $(btnId);
      const pop = $(popId);
      if (!btn || !pop) return;
      btn.addEventListener("click", (ev) => {
        ev.stopPropagation();
        const willOpen = pop.classList.contains("hidden");
        closeTopMenus();
        if (willOpen) {
          pop.classList.remove("hidden");
          btn.setAttribute("aria-expanded", "true");
        }
      });
      pop.addEventListener("click", () => {
        setTimeout(closeTopMenus, 0);
      });
    };
    wireTopMenu("btn-export-menu", "export-menu-popover");
    wireTopMenu("btn-more-menu", "more-menu-popover");
    document.addEventListener("click", (ev) => {
      if (!ev.target.closest || !ev.target.closest(".top-menu-wrap")) closeTopMenus();
    });
    document.addEventListener("keydown", (ev) => {
      if (ev.key === "Escape") closeTopMenus();
    });
    if ($("chk-photo-only")) {
      $("chk-photo-only").addEventListener("change", () => scheduleMapRefresh(true));
    }
    if ($("chk-photo-rays")) {
      $("chk-photo-rays").addEventListener("change", () => {
        if (window.TravelMap && TravelMap.setShowPhotoRays) {
          TravelMap.setShowPhotoRays($("chk-photo-rays").checked);
        }
      });
    }

    // 离线状态指示 + Service Worker
    const pill = $("offline-pill");
    function syncOnlinePill() {
      if (!pill) return;
      if (!navigator.onLine) {
        pill.classList.add("show", "is-offline");
        pill.textContent = "离线 · 本地数据仍可用";
      } else {
        pill.classList.remove("is-offline");
        if (pill.dataset.sw === "1") {
          pill.classList.add("show");
          pill.textContent = "已缓存 · 可离线打开壳";
          setTimeout(() => pill.classList.remove("show"), 3200);
        } else {
          pill.classList.remove("show");
        }
      }
    }
    window.addEventListener("online", syncOnlinePill);
    window.addEventListener("offline", syncOnlinePill);
    const isCapShell = !!(
      window.__TAURI_INTERNALS__ ||
      window.__TAURI__ ||
      /(^|\.)tauri\.localhost$/i.test((window.location && window.location.hostname) || "") ||
      (window.Capacitor &&
        ((typeof window.Capacitor.isNativePlatform === "function" && window.Capacitor.isNativePlatform()) ||
          (window.Capacitor.platform && window.Capacitor.platform !== "web"))) ||
      /^capacitor:|^file:/i.test(window.location.protocol || "")
    );
    if ("serviceWorker" in navigator && !isCapShell && /^https?:$/i.test(window.location.protocol || "")) {
      navigator.serviceWorker
        .register("./sw.js")
        .then((reg) => {
          if (pill) pill.dataset.sw = "1";
          syncOnlinePill();
          // 有等待中的新壳时立刻激活，避免一直卡在旧「单目的地」缓存
          if (reg.waiting) reg.waiting.postMessage({ type: "SKIP_WAITING" });
          reg.update().catch(() => {});
        })
        .catch(() => {});
      navigator.serviceWorker.addEventListener("controllerchange", () => {
        // 新 SW 接管后刷新一次，确保多城 UI 生效
        if (sessionStorage.getItem("fluid_sw_reloaded") === "1") return;
        sessionStorage.setItem("fluid_sw_reloaded", "1");
        location.reload();
      });
    } else if (isCapShell && pill) {
      pill.dataset.sw = "1";
    }
    syncOnlinePill();

    renderAll();
    // 异步从 IndexedDB 校验/迁移大容量本地数据
    if (window.TravelLocalStore && TravelLocalStore.initAndLoad) {
      const myEpoch = accountEpoch;
      TravelLocalStore.initAndLoad(
        activeStorageKey(),
        (idbData) => {
          if (myEpoch !== accountEpoch) return;
          if (Array.isArray(idbData.trips)) {
            state.trips = idbData.trips.map((t) => normalizeTrip(t));
            state.activeId = idbData.activeId || (state.trips[0] && state.trips[0].id) || null;
          }
          if (idbData.rates) state.rates = Object.assign(state.rates, idbData.rates);
          if (Array.isArray(idbData.gearList) && idbData.gearList.length) gearList = idbData.gearList;
          renderAll();
        },
        { isCurrent: () => myEpoch === accountEpoch }
      ).catch(() => {});
    }
    // 灵感区默认按锚定城市渲染动态 pills（无行程时用上海）
    renderDestPickGrid(activeTrip());
    if (activeTrip()) {
      scheduleMapRefresh(true);
      loadWeather(true);
    }
  }

  document.addEventListener("DOMContentLoaded", init);
})();
