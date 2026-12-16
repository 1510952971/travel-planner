/**
 * 攻略识别导入 · 链接 / 文本 / 图片 / PDF / 表格 → 行程草稿
 * - 本地规则解析（无需 API，覆盖常见中文攻略格式）
 * - 可选 SpaceXAI (xAI) 提升乱序文本 / 识图能力（localStorage: travel_xai_api_key）
 */
(function (global) {
  "use strict";

  const XAI_KEY_STORAGE = "travel_xai_api_key";
  const AI_CFG_STORAGE = "travel_ai_config_v1";

  const AI_PROVIDERS = {
    openai: { label: "OpenAI / ChatGPT", protocol: "openai", baseUrl: "https://api.openai.com/v1", model: "gpt-4o-mini", requiresKey: true },
    deepseek: { label: "DeepSeek 深度求索", protocol: "openai", baseUrl: "https://api.deepseek.com/v1", model: "deepseek-chat", requiresKey: true },
    anthropic: { label: "Anthropic Claude", protocol: "anthropic", baseUrl: "https://api.anthropic.com/v1", model: "claude-3-5-sonnet-latest", requiresKey: true },
    gemini: { label: "Google Gemini", protocol: "gemini", baseUrl: "https://generativelanguage.googleapis.com/v1beta", model: "gemini-2.5-flash", requiresKey: true },
    qwen: { label: "阿里通义千问 Qwen", protocol: "openai", baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1", model: "qwen-plus", requiresKey: true },
    glm: { label: "智谱 GLM", protocol: "openai", baseUrl: "https://open.bigmodel.cn/api/paas/v4", model: "glm-4-flash", requiresKey: true },
    moonshot: { label: "Moonshot Kimi", protocol: "openai", baseUrl: "https://api.moonshot.cn/v1", model: "moonshot-v1-8k", requiresKey: true },
    xai: { label: "xAI Grok", protocol: "openai", baseUrl: "https://api.x.ai/v1", model: "grok-2-latest", requiresKey: true },
    ollama: { label: "本地 Ollama（免 Key）", protocol: "openai", baseUrl: "http://127.0.0.1:11434/v1", model: "qwen2.5:7b", requiresKey: false },
    custom: { label: "自定义兼容中转 (OneAPI/OpenRouter 等)", protocol: "openai", baseUrl: "", model: "gpt-4o-mini", requiresKey: true },
  };

  function getProviderMeta(id) {
    return AI_PROVIDERS[id] || AI_PROVIDERS.openai;
  }

  const CN_NUM = {
    零: 0,
    〇: 0,
    一: 1,
    二: 2,
    两: 2,
    三: 3,
    四: 4,
    五: 5,
    六: 6,
    七: 7,
    八: 8,
    九: 9,
    十: 10,
  };

  function _endpointScopeKey(provider, baseUrl) {
    let origin = "";
    try {
      origin = baseUrl ? new URL(baseUrl).origin : "";
    } catch (_) {
      origin = String(baseUrl || "").trim();
    }
    return String(provider || "openai") + "::" + origin;
  }

  function getApiKey() {
    return getAiConfig().apiKey || "";
  }

  function setApiKey(key) {
    const cur = getAiConfig();
    const trimmed = key ? String(key).trim() : "";
    setAiConfig({ provider: cur.provider, baseUrl: cur.baseUrl, apiKey: trimmed });
    if (!trimmed && cur.provider === "xai") {
      try {
        localStorage.removeItem(XAI_KEY_STORAGE);
      } catch (_) {}
    }
  }

  function getAiConfig() {
    let cfg = {};
    try {
      cfg = JSON.parse(localStorage.getItem(AI_CFG_STORAGE) || "{}") || {};
    } catch (_) {
      cfg = {};
    }
    let legacyXaiKey = "";
    try {
      legacyXaiKey = (localStorage.getItem(XAI_KEY_STORAGE) || "").trim();
    } catch (_) {}

    const provider = cfg.provider || (legacyXaiKey ? "xai" : "openai");
    const meta = getProviderMeta(provider);
    const baseUrl = String(cfg.baseUrl != null && cfg.baseUrl !== "" ? cfg.baseUrl : meta.baseUrl || "").replace(/\/+$/, "");
    const model = String(cfg.model || meta.model || "").trim();
    const protocol = cfg.protocol || meta.protocol || "openai";

    const keysByEndpoint =
      cfg.keysByEndpoint && typeof cfg.keysByEndpoint === "object"
        ? Object.assign({}, cfg.keysByEndpoint)
        : {};
    const keysByProvider =
      cfg.keysByProvider && typeof cfg.keysByProvider === "object"
        ? Object.assign({}, cfg.keysByProvider)
        : {};

    const xaiDefaultScope = _endpointScopeKey("xai", AI_PROVIDERS.xai.baseUrl);
    if (legacyXaiKey && !keysByEndpoint[xaiDefaultScope]) keysByEndpoint[xaiDefaultScope] = legacyXaiKey;
    if (legacyXaiKey && !keysByProvider.xai) keysByProvider.xai = legacyXaiKey;

    const scopeKey = _endpointScopeKey(provider, baseUrl);
    const apiKey = String(keysByEndpoint[scopeKey] || "").trim();

    return {
      provider,
      protocol,
      baseUrl,
      model,
      apiKey,
      keysByProvider,
      keysByEndpoint,
      requiresKey: meta.requiresKey !== false,
      useBackend: cfg.useBackend !== false,
    };
  }

  function setAiConfig(next) {
    next = next || {};
    const prev = getAiConfig();
    const provider = next.provider || prev.provider || "openai";
    const meta = getProviderMeta(provider);
    const baseUrl = String(
      Object.prototype.hasOwnProperty.call(next, "baseUrl") ? next.baseUrl : provider !== prev.provider ? meta.baseUrl : prev.baseUrl
    )
      .trim()
      .replace(/\/+$/, "");
    const keysByEndpoint = Object.assign({}, prev.keysByEndpoint || {});
    const keysByProvider = Object.assign({}, prev.keysByProvider || {});
    const scopeKey = _endpointScopeKey(provider, baseUrl);

    if (Object.prototype.hasOwnProperty.call(next, "apiKey")) {
      const k = String(next.apiKey || "").trim();
      if (k) {
        keysByEndpoint[scopeKey] = k;
        keysByProvider[provider] = k;
      } else {
        delete keysByEndpoint[scopeKey];
        delete keysByProvider[provider];
        if (provider === "xai") {
          try {
            localStorage.removeItem(XAI_KEY_STORAGE);
          } catch (_) {}
        }
      }
    }
    const model = String(
      Object.prototype.hasOwnProperty.call(next, "model") && next.model
        ? next.model
        : provider !== prev.provider
        ? meta.model
        : prev.model || meta.model
    ).trim();
    const protocol = next.protocol || (provider !== prev.provider ? meta.protocol : prev.protocol) || "openai";
    const stored = {
      provider,
      protocol,
      baseUrl,
      model,
      keysByProvider,
      keysByEndpoint,
      useBackend: Object.prototype.hasOwnProperty.call(next, "useBackend") ? !!next.useBackend : prev.useBackend,
    };
    try {
      localStorage.setItem(AI_CFG_STORAGE, JSON.stringify(stored));
    } catch (_) {}
    return getAiConfig();
  }

  function hasAiConfigured() {
    const c = getAiConfig();
    if (!c.baseUrl || !c.model) return false;
    return c.requiresKey === false || !!c.apiKey;
  }

  function buildChatGptPrompt(rawText) {
    return EXTRACT_SCHEMA_HINT + "\n\n以下是我整理的攻略内容，请严格按上述 JSON 结构输出：\n" + String(rawText || "").slice(0, 12000);
  }

  function cnDayToNum(s) {
    s = String(s || "").trim();
    if (/^\d+$/.test(s)) return parseInt(s, 10);
    if (s === "十") return 10;
    if (s.length === 1 && CN_NUM[s] != null) return CN_NUM[s];
    if (s.startsWith("十") && s.length === 2) return 10 + (CN_NUM[s[1]] || 0);
    if (s.endsWith("十") && s.length === 2) return (CN_NUM[s[0]] || 0) * 10;
    if (s.length === 3 && s[1] === "十") {
      return (CN_NUM[s[0]] || 0) * 10 + (CN_NUM[s[2]] || 0);
    }
    return NaN;
  }

  function normalizeTime(raw) {
    if (!raw) return "";
    let s = String(raw).trim().replace(/[：.]/g, ":");
    const m = s.match(/^(\d{1,2}):(\d{2})/);
    if (!m) return "";
    const h = Math.min(23, parseInt(m[1], 10));
    const min = Math.min(59, parseInt(m[2], 10));
    return String(h).padStart(2, "0") + ":" + String(min).padStart(2, "0");
  }

  function stripMd(s) {
    return String(s || "")
      .replace(/!\[[^\]]*\]\([^)]+\)/g, "")
      .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
      .replace(/[*_~`#>]+/g, "")
      .replace(/\s+/g, " ")
      .trim();
  }

  function isDayHeader(line) {
    const t = line.trim();
    // Day 1 / D1 / DAY01 / 第1天 / 第一天 / Day1 东京 / Day1：京都
    let m = t.match(
      /^(?:#{1,4}\s*)?(?:第\s*([一二三四五六七八九十百零〇两\d]+)\s*天|Day\s*0*(\d+)|D\s*0*(\d+)|DAY\s*0*(\d+))(?:\s*[:：\-—|｜]?\s*(.*))?$/i
    );
    if (m) {
      const n = m[1] != null ? cnDayToNum(m[1]) : parseInt(m[2] || m[3] || m[4], 10);
      if (!Number.isFinite(n) || n < 1 || n > 60) return null;
      // 避免把「D850 相机」等误判为 Day（无空格且后缀不像标题时）
      const rest = (m[5] || "").trim();
      if (!rest && /^d\d{3,}$/i.test(t.replace(/\s/g, ""))) return null;
      return { day: n, title: stripMd(rest) };
    }
    // 1月3日 / 2024-05-01 单独成行时也当新一天
    m = t.match(
      /^(?:#{1,4}\s*)?(?:(\d{4})[年/\-.])?(\d{1,2})[月/\-.](\d{1,2})日?(?:\s*[:：\-—|｜]?\s*(.*))?$/
    );
    if (m && t.length < 48) {
      const y = m[1] ? parseInt(m[1], 10) : new Date().getFullYear();
      const mo = String(parseInt(m[2], 10)).padStart(2, "0");
      const d = String(parseInt(m[3], 10)).padStart(2, "0");
      return {
        day: null,
        date: y + "-" + mo + "-" + d,
        title: stripMd(m[4] || ""),
      };
    }
    return null;
  }

  function parseActivityLine(line) {
    let t = line.trim();
    if (!t || t.length > 280) return null;
    // 跳过明显非行程
    if (/^(https?:|www\.|备注|tips?|注意|小贴士|预算|费用|交通|酒店|住宿推荐)/i.test(t)) {
      // 允许「酒店·某某」作为地点
      if (!/酒店[·・\s]/.test(t) && !/^住宿[:：]/.test(t)) {
        if (/^(https?:|www\.)/i.test(t)) return null;
        if (/^(备注|tips?|注意|小贴士)[:：]/i.test(t)) {
          return { time: "", place: "", note: stripMd(t.replace(/^[^:：]+[:：]\s*/, "")) };
        }
        if (/^(预算|费用)[:：]/i.test(t)) return null;
      }
    }

    t = t.replace(/^[-*•·▪▸►○●]\s+/, "").replace(/^\d+[\.、\)]\s+/, "");

    // 时间段 09:00-10:30 地点
    let m = t.match(
      /^(\d{1,2}[:：.]\d{2})\s*[-~～—–至到]\s*(\d{1,2}[:：.]\d{2})\s*[:：\s|｜]?\s*(.+)$/
    );
    if (m) {
      const placeNote = splitPlaceNote(m[3]);
      return {
        time: normalizeTime(m[1]),
        place: placeNote.place,
        note: placeNote.note || ("至 " + normalizeTime(m[2])),
      };
    }

    // 09:00 地点 / 09:00：地点
    m = t.match(/^(\d{1,2}[:：.]\d{2})\s*[:：\s|｜]?\s*(.+)$/);
    if (m) {
      const placeNote = splitPlaceNote(m[2]);
      return { time: normalizeTime(m[1]), place: placeNote.place, note: placeNote.note };
    }

    // 上午 / 下午 / 晚上
    m = t.match(/^(清晨|早上|上午|中午|午后|下午|傍晚|晚上|夜晚|深夜)\s*[:：]?\s*(.*)$/);
    if (m) {
      const slot = {
        清晨: "07:00",
        早上: "08:00",
        上午: "09:30",
        中午: "12:00",
        午后: "13:30",
        下午: "14:30",
        傍晚: "17:30",
        晚上: "19:00",
        夜晚: "20:00",
        深夜: "22:00",
      };
      const rest = stripMd(m[2] || m[1]);
      if (!m[2]) {
        return { time: slot[m[1]] || "", place: m[1], note: "" };
      }
      const placeNote = splitPlaceNote(rest);
      return {
        time: slot[m[1]] || "",
        place: placeNote.place || m[1],
        note: placeNote.note,
      };
    }

    // 普通地点行（有意义的短句）
    const cleaned = stripMd(t);
    if (cleaned.length >= 2 && cleaned.length <= 80 && !/^[|｜]/.test(cleaned)) {
      // 表格分隔线
      if (/^[-:|｜\s]+$/.test(cleaned)) return null;
      const placeNote = splitPlaceNote(cleaned);
      if (placeNote.place) return { time: "", place: placeNote.place, note: placeNote.note };
    }
    return null;
  }

  function splitPlaceNote(raw) {
    let s = stripMd(raw);
    // 地点 — 备注 / 地点（备注） / 地点，备注
    let m = s.match(/^(.+?)\s*[—–\-－]\s+(.+)$/);
    if (m) return { place: m[1].trim(), note: m[2].trim() };
    m = s.match(/^(.+?)[（(](.+?)[）)]\s*$/);
    if (m && m[1].length >= 2) return { place: m[1].trim(), note: m[2].trim() };
    m = s.match(/^(.+?)[，,]\s*(.+)$/);
    if (m && m[1].length >= 2 && m[1].length <= 40 && m[2].length <= 60) {
      // 避免把「东京，京都」拆成地点+备注
      if (!/^(吃|住|玩|看|拍|买|体验|建议|推荐|门票|免费|需|可)/.test(m[2])) {
        // 若后半像城市名则不当备注
        if (m[2].length <= 6 && !/[的了吗呢]/.test(m[2])) {
          return { place: s, note: "" };
        }
      }
      return { place: m[1].trim(), note: m[2].trim() };
    }
    return { place: s, note: "" };
  }

  /** 解析 Markdown / 纯文本攻略 */
  function parseGuideText(text) {
    const raw = String(text || "").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
    if (!raw.trim()) {
      return { title: "", destinations: [], days: [], summary: "", source: "empty" };
    }

    // 已是 JSON：严格 Schema 校验并保留结构
    const trimmed = raw.trim();
    if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
      let j;
      try {
        j = JSON.parse(trimmed);
      } catch (e) {
        throw new Error("JSON 语法无效: " + (e && e.message ? e.message : String(e)));
      }
      return normalizeImportedJson(j);
    }

    // 表格优先
    if (looksLikeTable(raw)) {
      const tab = parseTableGuide(raw);
      if (tab.days.length) return tab;
    }

    const lines = raw.split("\n");
    let title = "";
    const days = [];
    let cur = null;
    const cityHits = [];
    let summaryLines = [];

    // 标题：首个 # 或前几行短句
    for (let i = 0; i < Math.min(lines.length, 8); i++) {
      const L = lines[i].trim();
      const hm = L.match(/^#\s+(.+)/);
      if (hm) {
        title = stripMd(hm[1]);
        break;
      }
    }
    if (!title) {
      const first = lines.find((l) => {
        const t = l.trim();
        return t && !isDayHeader(t) && t.length >= 4 && t.length <= 40 && !/^https?:/i.test(t);
      });
      if (first && !parseActivityLine(first.trim())) {
        title = stripMd(first);
      }
    }

    lines.forEach((line) => {
      const t = line.trim();
      if (!t) return;
      if (/^#{1,2}\s+/.test(t) && !isDayHeader(t)) {
        // 二级标题若不像 day 可当摘要
        if (!title) title = stripMd(t.replace(/^#+\s*/, ""));
        return;
      }

      const dh = isDayHeader(t);
      if (dh) {
        cur = {
          day: dh.day,
          date: dh.date || "",
          title: dh.title || (dh.day ? "D" + dh.day : dh.date || "行程日"),
          city: "",
          activities: [],
          note: "",
        };
        // 从标题抽城市
        const cityGuess = guessCityFromText(dh.title || t);
        if (cityGuess) cur.city = cityGuess;
        days.push(cur);
        return;
      }

      if (!cur) {
        // 尚未遇到 Day：只收集摘要 / 城市，不把标题行误当行程点
        // 仅当行带明确时间或时段时，才开启虚拟 D1
        const looksTimed =
          /^\d{1,2}[:：.]\d{2}/.test(t) ||
          /^(清晨|早上|上午|中午|午后|下午|傍晚|晚上|夜晚|深夜)\s*[:：]?/.test(t) ||
          /^[-*•·]\s+/.test(t);
        if (looksTimed) {
          const act0 = parseActivityLine(t);
          if (act0 && act0.place) {
            cur = {
              day: 1,
              date: "",
              title: "D1",
              city: "",
              activities: [],
              note: "",
            };
            days.push(cur);
            cur.activities.push(act0);
          }
        } else if (summaryLines.length < 6 && t.length >= 4) {
          summaryLines.push(stripMd(t));
        }
        const c = guessCityFromText(t);
        if (c) cityHits.push(c);
        return;
      }

      // 当日城市行
      const cityLine = t.match(/^(?:城市|所在|当日|住宿城市)\s*[:：]\s*(.+)$/i);
      if (cityLine) {
        cur.city = stripMd(cityLine[1]);
        return;
      }

      const act = parseActivityLine(t);
      if (act && (act.place || act.note)) {
        if (act.place) cur.activities.push(act);
        else if (act.note) cur.note = (cur.note ? cur.note + "；" : "") + act.note;
        return;
      }

      // 备注段落
      if (/^(备注|tips?|小贴士|注意)/i.test(t) || t.startsWith(">")) {
        const note = stripMd(t.replace(/^>\s*/, "").replace(/^[^:：]+[:：]\s*/, ""));
        if (note) cur.note = (cur.note ? cur.note + "；" : "") + note;
      }
    });

    // 无 Day 标题但有大量列表项：按空行或每 N 条切天
    if (!days.length) {
      const acts = [];
      lines.forEach((line) => {
        const act = parseActivityLine(line.trim());
        if (act && act.place) acts.push(act);
      });
      if (acts.length) {
        const per = acts.length <= 6 ? acts.length : Math.ceil(acts.length / Math.ceil(acts.length / 5));
        let di = 0;
        for (let i = 0; i < acts.length; i += per) {
          di++;
          days.push({
            day: di,
            date: "",
            title: "D" + di,
            city: "",
            activities: acts.slice(i, i + per),
            note: "",
          });
        }
      }
    }

    // 补 day 序号
    days.forEach((d, i) => {
      if (d.day == null || !Number.isFinite(d.day)) d.day = i + 1;
      if (!d.title) d.title = "D" + d.day;
    });

    // 目的地
    let destinations = unique(
      days
        .map((d) => d.city)
        .concat(cityHits)
        .concat(extractCitiesFromText(raw))
        .filter(Boolean)
    );

    // 丢掉完全空的天
    const filled = days.filter((d) => (d.activities && d.activities.length) || d.note || d.city);
    const finalDays = filled.length ? filled : days;

    if (!title) {
      if (summaryLines[0] && summaryLines[0].length <= 40) {
        title = summaryLines[0];
      } else {
        title =
          (destinations.slice(0, 3).join("→") || "攻略") +
          (finalDays.length ? " " + finalDays.length + "日" : "") +
          "行程";
      }
    }

    return {
      title: title.slice(0, 80),
      destinations,
      days: finalDays,
      summary: summaryLines.join(" ").slice(0, 400),
      source: "text",
      confidence: finalDays.some((d) => d.activities && d.activities.length) ? 0.78 : 0.35,
    };
  }

  function looksLikeTable(text) {
    const lines = text.split("\n").filter((l) => l.trim());
    if (lines.length < 2) return false;
    const pipe = lines.filter((l) => (l.match(/\|/g) || []).length >= 2).length;
    if (pipe >= 2) return true;
    const commas = lines.filter((l) => (l.match(/,/g) || []).length >= 2).length;
    if (commas >= 3 && commas / lines.length > 0.5) return true;
    const tabs = lines.filter((l) => l.includes("\t")).length;
    return tabs >= 2;
  }

  function parseTableGuide(text) {
    const lines = text.split("\n").map((l) => l.trim()).filter(Boolean);
    let rows = [];
    if (lines.some((l) => l.includes("|"))) {
      lines.forEach((l) => {
        if (/^[-:|｜\s]+$/.test(l)) return;
        const cells = l
          .replace(/^\|/, "")
          .replace(/\|$/, "")
          .split("|")
          .map((c) => stripMd(c));
        if (cells.length >= 2) rows.push(cells);
      });
    } else if (lines.some((l) => l.includes("\t"))) {
      rows = lines.map((l) => l.split("\t").map((c) => c.trim()));
    } else {
      rows = lines.map((l) => l.split(",").map((c) => c.trim()));
    }
    if (rows.length < 2) {
      return { title: "", destinations: [], days: [], summary: "", source: "table" };
    }

    const header = rows[0].map((h) => h.toLowerCase());
    const isHeader = header.some((h) =>
      /day|日期|时间|地点|景点|行程|place|time|note|备注|活动/.test(h)
    );
    const data = isHeader ? rows.slice(1) : rows;
    const col = mapColumns(isHeader ? rows[0] : null, data[0] && data[0].length);

    const dayMap = new Map();
    data.forEach((cells) => {
      const dayKey =
        (col.day >= 0 ? cells[col.day] : "") ||
        (col.date >= 0 ? cells[col.date] : "") ||
        "1";
      const dh = isDayHeader(String(dayKey)) || { day: parseInt(dayKey, 10) || dayKey };
      const key = String(dh.day != null ? dh.day : dayKey);
      if (!dayMap.has(key)) {
        dayMap.set(key, {
          day: typeof dh.day === "number" ? dh.day : dayMap.size + 1,
          date: dh.date || (col.date >= 0 ? normalizeDateCell(cells[col.date]) : ""),
          title: "D" + (typeof dh.day === "number" ? dh.day : dayMap.size + 1),
          city: col.city >= 0 ? cells[col.city] || "" : "",
          activities: [],
          note: "",
        });
      }
      const day = dayMap.get(key);
      const time = col.time >= 0 ? normalizeTime(cells[col.time]) : "";
      const place = col.place >= 0 ? cells[col.place] : cells[1] || cells[0] || "";
      const note = col.note >= 0 ? cells[col.note] : "";
      if (place) day.activities.push({ time, place: stripMd(place), note: stripMd(note || "") });
    });

    const days = Array.from(dayMap.values());
    days.forEach((d, i) => {
      d.day = i + 1;
      if (!d.title) d.title = "D" + d.day;
    });
    return {
      title: "表格导入行程",
      destinations: unique(days.map((d) => d.city).filter(Boolean)),
      days,
      summary: "",
      source: "table",
      confidence: 0.8,
    };
  }

  function mapColumns(header, width) {
    const col = { day: -1, date: -1, time: -1, place: -1, note: -1, city: -1 };
    if (!header) {
      // day, time, place, note 默认
      if (width >= 4) {
        col.day = 0;
        col.time = 1;
        col.place = 2;
        col.note = 3;
      } else if (width === 3) {
        col.day = 0;
        col.time = 1;
        col.place = 2;
      } else {
        col.place = 0;
        col.time = width > 1 ? 1 : -1;
      }
      return col;
    }
    header.forEach((h, i) => {
      const x = String(h).toLowerCase();
      if (col.day < 0 && /day|天|日程|第.+天/.test(x)) col.day = i;
      else if (col.date < 0 && /日期|date/.test(x)) col.date = i;
      else if (col.time < 0 && /时间|time|时刻/.test(x)) col.time = i;
      else if (col.place < 0 && /地点|景点|场所|place|poi|行程|活动|内容/.test(x)) col.place = i;
      else if (col.note < 0 && /备注|说明|note|tips?|描述/.test(x)) col.note = i;
      else if (col.city < 0 && /城市|city|目的地/.test(x)) col.city = i;
    });
    if (col.place < 0) col.place = Math.min(2, width - 1);
    return col;
  }

  function normalizeDateCell(s) {
    const t = String(s || "").trim();
    const m = t.match(/(\d{4})[-\/.年](\d{1,2})[-\/.月](\d{1,2})/);
    if (m) {
      return (
        m[1] +
        "-" +
        String(parseInt(m[2], 10)).padStart(2, "0") +
        "-" +
        String(parseInt(m[3], 10)).padStart(2, "0")
      );
    }
    return "";
  }

  function unique(arr) {
    const out = [];
    (arr || []).forEach((x) => {
      const s = String(x || "").trim();
      if (s && !out.includes(s)) out.push(s);
    });
    return out;
  }

  const CITY_SEED = [
    "东京",
    "京都",
    "大阪",
    "奈良",
    "札幌",
    "冲绳",
    "首尔",
    "釜山",
    "济州",
    "曼谷",
    "清迈",
    "新加坡",
    "吉隆坡",
    "巴厘岛",
    "巴黎",
    "伦敦",
    "罗马",
    "纽约",
    "洛杉矶",
    "悉尼",
    "墨尔本",
    "上海",
    "北京",
    "杭州",
    "苏州",
    "南京",
    "成都",
    "重庆",
    "西安",
    "厦门",
    "青岛",
    "大连",
    "丽江",
    "大理",
    "昆明",
    "桂林",
    "阳朔",
    "三亚",
    "广州",
    "深圳",
    "珠海",
    "长沙",
    "武汉",
    "郑州",
    "天津",
    "哈尔滨",
    "长春",
    "沈阳",
    "乌鲁木齐",
    "拉萨",
    "敦煌",
    "张掖",
    "西宁",
    "银川",
    "呼和浩特",
    "香港",
    "澳门",
    "台北",
    "高雄",
    "金华",
    "义乌",
    "宁波",
    "无锡",
    "扬州",
    "黄山",
    "景德镇",
    "凤凰",
    "张家界",
    "九寨沟",
    "稻城",
    "香格里拉",
  ];

  function guessCityFromText(text) {
    const t = String(text || "");
    for (let i = 0; i < CITY_SEED.length; i++) {
      if (t.includes(CITY_SEED[i])) return CITY_SEED[i];
    }
    if (global.TravelCityCatalog && TravelCityCatalog.normalizeLabel) {
      const lab = TravelCityCatalog.normalizeLabel(t);
      if (lab && lab.length <= 12) return lab;
    }
    return "";
  }

  function extractCitiesFromText(text) {
    const found = [];
    CITY_SEED.forEach((c) => {
      if (text.includes(c)) found.push(c);
    });
    return found;
  }

  function parseXmlTagText(xml, tag) {
    const m = xml.match(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)<\\/${tag}>`, "i"));
    if (!m) return "";
    return m[1]
      .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
      .replace(/<[^>]+>/g, " ")
      .replace(/&amp;/g, "&")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&quot;/g, '"')
      .replace(/\s+/g, " ")
      .trim();
  }

  function _isValidCoord(lat, lng) {
    return (
      Number.isFinite(lat) &&
      Number.isFinite(lng) &&
      lat >= -90 &&
      lat <= 90 &&
      lng >= -180 &&
      lng <= 180
    );
  }

  function parseGpxText(xmlText) {
    const text = String(xmlText || "");
    const title = parseXmlTagText(text, "name") || "GPX 轨迹导入";
    const acts = [];
    // 支持成对标签与自闭合标签 (<wpt .../>)
    const wptRe = /<(wpt|trkpt|rtept)\b([^>]*?)(?:\/>|>([\s\S]*?)<\/\1>)/gi;
    let m;
    while ((m = wptRe.exec(text)) !== null) {
      const attrs = m[2] || "";
      const body = m[3] || "";
      const latM = attrs.match(/\blat\s*=\s*["']([^"']+)["']/i);
      const lonM = attrs.match(/\blon\s*=\s*["']([^"']+)["']/i);
      if (!latM || !lonM) continue;
      const lat = Number(latM[1]);
      const lng = Number(lonM[1]);
      if (!_isValidCoord(lat, lng)) continue;
      const name = parseXmlTagText(body, "name") || `${m[1].toUpperCase()} ${acts.length + 1}`;
      const desc = parseXmlTagText(body, "desc") || parseXmlTagText(body, "cmt");
      const timeStr = parseXmlTagText(body, "time");
      const tm = timeStr.match(/T(\d{2}:\d{2})/);
      acts.push({
        time: tm ? tm[1] : "",
        place: name,
        note: desc || "",
        lat,
        lng,
        coordSystem: "wgs84",
        coordStatus: "verified",
        _mapPinned: true,
      });
    }
    return {
      title,
      destinations: [],
      days: [{ day: 1, date: "", title: "D1 轨迹点位", city: "", note: "", activities: acts }],
      summary: `从 GPX 导入 ${acts.length} 个点位`,
      source: "gpx",
      confidence: acts.length ? 0.92 : 0.2,
    };
  }

  function parseKmlText(xmlText) {
    const text = String(xmlText || "");
    const docName = parseXmlTagText(text, "name") || "KML 收藏点导入";
    const acts = [];
    const pmRe = /<Placemark\b[^>]*>([\s\S]*?)<\/Placemark>/gi;
    let m;
    while ((m = pmRe.exec(text)) !== null) {
      const body = m[1] || "";
      const name = parseXmlTagText(body, "name") || `点位 ${acts.length + 1}`;
      const desc = parseXmlTagText(body, "description");
      const hasLine = /<LineString\b/i.test(body) && !/<Point\b/i.test(body);
      const coordRaw = parseXmlTagText(body, "coordinates");
      if (!coordRaw) continue;
      const tuples = coordRaw.trim().split(/\s+/);
      const limit = hasLine ? tuples.length : 1;
      for (let ti = 0; ti < limit; ti++) {
        const parts = tuples[ti].split(",");
        if (parts.length < 2) continue;
        const lngRaw = parts[0].trim();
        const latRaw = parts[1].trim();
        if (!lngRaw || !latRaw) continue;
        const lng = Number(lngRaw);
        const lat = Number(latRaw);
        if (!_isValidCoord(lat, lng)) continue;
        acts.push({
          time: "",
          place: hasLine ? `${name} #${ti + 1}` : name,
          note: desc || "",
          lat,
          lng,
          coordSystem: "wgs84",
          coordStatus: "verified",
          _mapPinned: true,
        });
      }
    }
    return {
      title: docName,
      destinations: [],
      days: [{ day: 1, date: "", title: "D1 KML 点位", city: "", note: "", activities: acts }],
      summary: `从 KML 导入 ${acts.length} 个地点`,
      source: "kml",
      confidence: acts.length ? 0.92 : 0.2,
    };
  }

  function normalizeImportedJson(j) {
    if (!j || typeof j !== "object" || Array.isArray(j)) {
      throw new Error("JSON 顶层必须是合法行程对象");
    }
    const bundleGear = Array.isArray(j.gearList) ? j.gearList.slice() : undefined;
    if (j.trip && typeof j.trip === "object") j = j.trip;
    if (Array.isArray(j.trips) && j.trips[0]) j = j.trips[0];
    if (!j || typeof j !== "object" || !Array.isArray(j.days)) {
      throw new Error("JSON 缺少合法的 days 数组");
    }
    if (j.days.some((d) => !d || typeof d !== "object" || Array.isArray(d))) {
      throw new Error("JSON days 数组中包含无效的日程项");
    }

    const normCoord = (v) => (v != null && v !== "" && Number.isFinite(Number(v)) ? Number(v) : undefined);

    return {
      title: String(j.title || "导入行程"),
      destinations: Array.isArray(j.destinations)
        ? j.destinations.map((x) => String(x || "").trim()).filter(Boolean)
        : j.destination
        ? [String(j.destination).trim()]
        : [],
      stayDays: Array.isArray(j.stayDays) ? j.stayDays.map((n) => Math.max(1, Number(n) || 1)) : undefined,
      routeMode: j.routeMode === "loop" ? "loop" : "linear",
      days: j.days.map((d, i) => ({
        day: i + 1,
        date: String((d && d.date) || ""),
        title: String((d && d.title) || "D" + (i + 1)),
        city: String((d && d.city) || ""),
        activities: (Array.isArray(d && d.activities) ? d.activities : []).map((a) => {
          const lat = normCoord(a && a.lat);
          const lng = normCoord(a && a.lng);
          const out = {
            time: normalizeTime(a && a.time) || String((a && a.time) || ""),
            place: String((a && a.place) || ""),
            note: String((a && a.note) || ""),
          };
          if (lat !== undefined && lng !== undefined && _isValidCoord(lat, lng)) {
            out.lat = lat;
            out.lng = lng;
            out.coordSystem = (a && a.coordSystem) || "wgs84";
            out.coordStatus = (a && a.coordStatus) || (a && a._mapPinned ? "manual" : "verified");
          } else if (a && a.coordStatus) {
            out.coordStatus = String(a.coordStatus);
          }
          if (a && a._mapPinned) out._mapPinned = true;
          if (a && a._geoCity) out._geoCity = String(a._geoCity);
          if (a && (a.isPhotoSpot || a.isPhoto)) out.isPhotoSpot = true;
          if (a && a.photoSpot && typeof a.photoSpot === "object") out.photoSpot = Object.assign({}, a.photoSpot);
          if (a && a.intelMeta && typeof a.intelMeta === "object") out.intelMeta = Object.assign({}, a.intelMeta);
          return out;
        }),
        note: String((d && d.note) || ""),
      })),
      summary: String(j.summary || ""),
      notes: String(j.notes || ""),
      tips: j.tips && typeof j.tips === "object" ? Object.assign({}, j.tips) : {},
      companions: Array.isArray(j.companions) ? j.companions.map(String) : [],
      budget: Array.isArray(j.budget) ? j.budget.slice() : [],
      pack: Array.isArray(j.pack) ? j.pack.slice() : [],
      reminds: Array.isArray(j.reminds) ? j.reminds.slice() : [],
      _gearList: bundleGear,
      source: "json",
      confidence: 0.98,
      style: j.style,
      people: j.people,
      startDate: j.startDate,
      endDate: j.endDate,
    };
  }

  /** 解析结果 → 应用行程对象（不写 id，由 app 分配） */
  function toTripDraft(parsed, opts) {
    opts = opts || {};
    const today = new Date();
    const fmt = (d) =>
      d.getFullYear() +
      "-" +
      String(d.getMonth() + 1).padStart(2, "0") +
      "-" +
      String(d.getDate()).padStart(2, "0");

    const dayCount = Math.max(1, (parsed.days && parsed.days.length) || 1);
    let startDate = parsed.startDate || opts.startDate || fmt(today);
    let endDate = parsed.endDate;
    if (!endDate) {
      const end = new Date(startDate + "T00:00:00");
      if (!Number.isNaN(end.getTime())) {
        end.setDate(end.getDate() + dayCount - 1);
        endDate = fmt(end);
      } else {
        endDate = startDate;
      }
    }

    const destinations = unique(parsed.destinations || []);
    const days = (parsed.days || []).map((d, i) => {
      let date = d.date || "";
      if (!date && startDate) {
        const base = new Date(startDate + "T00:00:00");
        if (!Number.isNaN(base.getTime())) {
          base.setDate(base.getDate() + i);
          date = fmt(base);
        }
      }
      return {
        date,
        city: d.city || destinations[Math.min(i, destinations.length - 1)] || destinations[0] || "",
        title: d.title || "D" + (i + 1),
        note: d.note || "",
        activities: (d.activities || [])
          .filter((a) => a && (a.place || a.note || (a.lat != null && a.lng != null) || a.coordStatus))
          .map((a) => {
            const act = {
              time: a.time || "",
              place: a.place || "",
              note: a.note || "",
            };
            if (a.lat != null && a.lng != null && _isValidCoord(Number(a.lat), Number(a.lng))) {
              act.lat = Number(a.lat);
              act.lng = Number(a.lng);
              act.coordSystem = a.coordSystem || "wgs84";
              act.coordStatus = a.coordStatus || (a._mapPinned ? "manual" : "verified");
            } else if (a.coordStatus) {
              act.coordStatus = a.coordStatus;
            }
            if (a._mapPinned) act._mapPinned = true;
            if (a._geoCity) act._geoCity = a._geoCity;
            if (a.isPhotoSpot) act.isPhotoSpot = true;
            if (a.photoSpot) act.photoSpot = Object.assign({}, a.photoSpot);
            if (a.intelMeta) act.intelMeta = Object.assign({}, a.intelMeta);
            return act;
          }),
      };
    });

    days.forEach((d) => {
      if (!d.activities.length) d.activities.push({ time: "", place: "", note: "" });
    });

    const stayDays = Array.isArray(parsed.stayDays) && parsed.stayDays.length === destinations.length
      ? parsed.stayDays.slice()
      : destinations.map(() =>
          destinations.length ? Math.max(1, Math.round(dayCount / destinations.length)) : 1
        );

    return {
      title: parsed.title || "攻略导入",
      destination: destinations.join(" → "),
      destinations,
      stayDays,
      routeMode: parsed.routeMode || "linear",
      startDate,
      endDate,
      people: parsed.people || 1,
      style: parsed.style || "balanced",
      companions: Array.isArray(parsed.companions) ? parsed.companions.slice() : [],
      summary: parsed.summary || "由攻略识别导入",
      notes: parsed.notes || "",
      tips: parsed.tips && typeof parsed.tips === "object" ? Object.assign({}, parsed.tips) : {},
      days,
      budget: Array.isArray(parsed.budget) ? parsed.budget.slice() : [],
      pack: Array.isArray(parsed.pack) ? parsed.pack.slice() : [],
      reminds: Array.isArray(parsed.reminds) ? parsed.reminds.slice() : [],
      _importMeta: {
        source: parsed.source,
        confidence: parsed.confidence,
        rawPreview: (parsed._rawPreview || "").slice(0, 200),
      },
    };
  }

  /** 拉取网页正文（跨域：优先 jina reader） */
  async function fetchUrlText(url, onProgress) {
    const u = String(url || "").trim();
    if (!/^https?:\/\//i.test(u)) throw new Error("请输入以 http:// 或 https:// 开头的链接");
    const report = (m) => onProgress && onProgress(m);

    // 1) jina.ai 阅读器（返回可读 Markdown，多数情况可跨域）
    report("正在抓取链接正文…");
    try {
      const jina = "https://r.jina.ai/" + u;
      const res = await fetch(jina, {
        headers: { Accept: "text/plain, text/markdown, */*" },
      });
      if (res.ok) {
        const text = await res.text();
        if (text && text.trim().length > 80) {
          report("链接正文已获取");
          return text;
        }
      }
    } catch (_) {}

    // 2) allorigins
    report("备用通道抓取中…");
    try {
      const proxy = "https://api.allorigins.win/raw?url=" + encodeURIComponent(u);
      const res = await fetch(proxy);
      if (res.ok) {
        const html = await res.text();
        const text = htmlToText(html);
        if (text.trim().length > 40) {
          report("链接正文已获取（备用）");
          return text;
        }
      }
    } catch (_) {}

    // 3) 直接 fetch（仅同域或允许 CORS 时）
    try {
      const res = await fetch(u);
      if (res.ok) {
        const html = await res.text();
        return htmlToText(html);
      }
    } catch (_) {}

    throw new Error("无法跨域读取该链接。请复制攻略正文粘贴到「文本」页，或导出 PDF/图片后再导入。");
  }

  function htmlToText(html) {
    try {
      const doc = new DOMParser().parseFromString(html, "text/html");
      doc.querySelectorAll("script,style,nav,footer,iframe,noscript").forEach((el) => el.remove());
      const main = doc.querySelector("article,main,.post,.content,.article") || doc.body;
      return (main && main.innerText) || "";
    } catch (_) {
      return String(html || "")
        .replace(/<script[\s\S]*?<\/script>/gi, "")
        .replace(/<style[\s\S]*?<\/style>/gi, "")
        .replace(/<[^>]+>/g, "\n")
        .replace(/\n{3,}/g, "\n\n");
    }
  }

  /** 动态加载 pdf.js 并抽文本 */
  function loadScript(src) {
    return new Promise((resolve, reject) => {
      if (document.querySelector('script[src="' + src + '"]')) {
        resolve();
        return;
      }
      const s = document.createElement("script");
      s.src = src;
      s.onload = () => resolve();
      s.onerror = () => reject(new Error("脚本加载失败: " + src));
      document.head.appendChild(s);
    });
  }

  async function extractPdfText(file, onProgress) {
    const report = (m) => onProgress && onProgress(m);
    report("加载 PDF 引擎…");
    const cdn = "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js";
    const worker = "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js";
    await loadScript(cdn);
    if (!global.pdfjsLib) throw new Error("PDF 引擎未就绪");
    global.pdfjsLib.GlobalWorkerOptions.workerSrc = worker;

    report("解析 PDF…");
    const buf = await file.arrayBuffer();
    const pdf = await global.pdfjsLib.getDocument({ data: buf }).promise;
    const maxPages = Math.min(pdf.numPages, 40);
    const parts = [];
    for (let i = 1; i <= maxPages; i++) {
      report("读取 PDF 第 " + i + "/" + maxPages + " 页…");
      const page = await pdf.getPage(i);
      const content = await page.getTextContent();
      const text = content.items.map((it) => it.str).join(" ");
      parts.push(text);
    }
    return parts.join("\n");
  }

  function fileToDataUrl(file) {
    return new Promise((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => resolve(r.result);
      r.onerror = () => reject(new Error("文件读取失败"));
      r.readAsDataURL(file);
    });
  }

  function fileToText(file) {
    return new Promise((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => resolve(String(r.result || ""));
      r.onerror = () => reject(new Error("文件读取失败"));
      r.readAsText(file, "utf-8");
    });
  }

  function _splitDataUrl(url) {
    const m = String(url || "").match(/^data:([^;]+);base64,(.+)$/);
    return m ? { mediaType: m[1], data: m[2] } : null;
  }

  async function callAiChat(messages, opts) {
    const cfg = getAiConfig();
    const model = (opts && opts.model) || cfg.model;
    if (!cfg.baseUrl || !model) throw new Error("请先在「应用设置 → AI 大模型」填写 Base URL 与模型 ID");
    if (cfg.requiresKey !== false && !cfg.apiKey) {
      throw new Error("请先配置当前模型的 API Key（或切换为本地 Ollama 免 Key）");
    }

    // 优先尝试受信任同源/本地回环后端网关
    const sync = global.TravelSyncClient;
    const canUseBackend =
      cfg.useBackend &&
      sync &&
      typeof sync.hasBackendOrigin === "function" &&
      sync.hasBackendOrigin();
    if (canUseBackend) {
      try {
        const bCfg = sync.getBackendConfig ? sync.getBackendConfig() : null;
        const isTrustedGateway =
          bCfg &&
          ((bCfg.sameOriginHttp && !bCfg.customUrl) ||
            /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(bCfg.activeOrigin || ""));
        if (isTrustedGateway) {
          const gwUrl = sync.resolveApiUrl ? sync.resolveApiUrl("/api/ai/chat-proxy") : "/api/ai/chat-proxy";
          const gwRes = await fetch(gwUrl, {
            method: "POST",
            redirect: "error",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              provider: cfg.provider,
              protocol: cfg.protocol || "openai",
              base_url: cfg.baseUrl,
              model,
              api_key: cfg.apiKey || "ollama",
              messages,
            }),
          });
          if (gwRes.ok) {
            const gwData = await gwRes.json();
            if (gwData && gwData.content) return gwData.content;
          }
        }
      } catch (_) {}
    }

    const proto = cfg.protocol || "openai";
    if (proto === "anthropic") {
      const sysParts = [];
      const anthMsgs = [];
      for (const m of messages || []) {
        if (m.role === "system") {
          sysParts.push(typeof m.content === "string" ? m.content : JSON.stringify(m.content));
        } else if (Array.isArray(m.content)) {
          const blocks = [];
          for (const part of m.content) {
            if (part.type === "text") {
              blocks.push({ type: "text", text: part.text });
            } else if (part.type === "image_url" && part.image_url && part.image_url.url) {
              const img = _splitDataUrl(part.image_url.url);
              if (img) blocks.push({ type: "image", source: { type: "base64", media_type: img.mediaType, data: img.data } });
            }
          }
          anthMsgs.push({ role: m.role === "assistant" ? "assistant" : "user", content: blocks });
        } else {
          anthMsgs.push({ role: m.role === "assistant" ? "assistant" : "user", content: String(m.content || "") });
        }
      }
      const res = await fetch(cfg.baseUrl + "/messages", {
        method: "POST",
        redirect: "error",
        headers: {
          "Content-Type": "application/json",
          "x-api-key": cfg.apiKey,
          "anthropic-version": "2023-06-01",
          "anthropic-dangerous-direct-browser-access": "true",
        },
        body: JSON.stringify({
          model,
          max_tokens: 4096,
          temperature: 0.2,
          system: sysParts.join("\n") || undefined,
          messages: anthMsgs,
        }),
      });
      if (!res.ok) {
        const errText = await res.text().catch(() => "");
        throw new Error("Claude 请求失败 (" + res.status + ") " + errText.slice(0, 120));
      }
      const data = await res.json();
      const text = (data.content || []).filter((b) => b && b.type === "text").map((b) => b.text).join("\n");
      if (!text) throw new Error("Claude 无返回内容");
      return text;
    }

    if (proto === "gemini") {
      const sysParts = [];
      const contents = [];
      for (const m of messages || []) {
        if (m.role === "system") {
          sysParts.push({ text: typeof m.content === "string" ? m.content : JSON.stringify(m.content) });
        } else if (Array.isArray(m.content)) {
          const parts = [];
          for (const part of m.content) {
            if (part.type === "text") {
              parts.push({ text: part.text });
            } else if (part.type === "image_url" && part.image_url && part.image_url.url) {
              const img = _splitDataUrl(part.image_url.url);
              if (img) parts.push({ inlineData: { mimeType: img.mediaType, data: img.data } });
            }
          }
          contents.push({ role: m.role === "assistant" ? "model" : "user", parts });
        } else {
          contents.push({ role: m.role === "assistant" ? "model" : "user", parts: [{ text: String(m.content || "") }] });
        }
      }
      const url = `${cfg.baseUrl}/models/${encodeURIComponent(model)}:generateContent`;
      const res = await fetch(url, {
        method: "POST",
        redirect: "error",
        headers: {
          "Content-Type": "application/json",
          "x-goog-api-key": cfg.apiKey,
        },
        body: JSON.stringify({
          systemInstruction: sysParts.length ? { parts: sysParts } : undefined,
          contents,
          generationConfig: { temperature: 0.2 },
        }),
      });
      if (!res.ok) {
        const errText = await res.text().catch(() => "");
        throw new Error("Gemini 请求失败 (" + res.status + ") " + errText.slice(0, 120));
      }
      const data = await res.json();
      const parts = (data.candidates && data.candidates[0] && data.candidates[0].content && data.candidates[0].content.parts) || [];
      const text = parts.map((p) => p.text || "").join("\n");
      if (!text) throw new Error("Gemini 无返回内容");
      return text;
    }

    // OpenAI / DeepSeek / 通义 / 智谱 / Kimi / Grok / Ollama / 兼容中转
    const headers = { "Content-Type": "application/json" };
    if (cfg.apiKey) headers.Authorization = "Bearer " + cfg.apiKey;
    const res = await fetch(cfg.baseUrl + "/chat/completions", {
      method: "POST",
      redirect: "error",
      headers,
      body: JSON.stringify({
        model,
        temperature: 0.2,
        messages,
      }),
    });
    if (!res.ok) {
      const errText = await res.text().catch(() => "");
      throw new Error("AI 请求失败 (" + res.status + ") " + errText.slice(0, 120));
    }
    const data = await res.json();
    const content =
      data.choices &&
      data.choices[0] &&
      data.choices[0].message &&
      data.choices[0].message.content;
    if (!content) throw new Error("AI 无返回内容");
    return content;
  }

  const EXTRACT_SCHEMA_HINT = `你是旅行攻略结构化助手。从用户提供的攻略内容中提取行程，只输出 JSON（不要 markdown 代码围栏），格式：
{
  "title": "行程标题",
  "destinations": ["城市1","城市2"],
  "summary": "一句话摘要",
  "days": [
    {
      "title": "D1 标题",
      "date": "YYYY-MM-DD或空",
      "city": "城市",
      "note": "当日备注",
      "activities": [{
        "time":"HH:MM或空",
        "place":"地点",
        "note":"备注",
        "intelMeta":{"category":"spot|food|stay|ticket|avoid","ticketInfo":"门票/预约","costEst":"人均/费用","avoidTip":"避坑提示","rainBackup":"雨天备选"}
      }]
    }
  ]
}
规则：保留原地点名；时间用24小时制；无则空字符串；days 按顺序；不要编造未出现的景点。`;

  function parseAiJson(content) {
    let s = String(content || "").trim();
    const fence = s.match(/```(?:json)?\s*([\s\S]*?)```/i);
    if (fence) s = fence[1].trim();
    const start = s.indexOf("{");
    const end = s.lastIndexOf("}");
    if (start >= 0 && end > start) s = s.slice(start, end + 1);
    const obj = JSON.parse(s);
    if (!obj || typeof obj !== "object" || !Array.isArray(obj.days)) {
      throw new Error("AI 输出缺少合法的 days 数组");
    }
    const parsed = {
      title: String(obj.title || "AI 识别行程"),
      destinations: Array.isArray(obj.destinations)
        ? obj.destinations.map((x) => String(x || "").trim()).filter(Boolean)
        : [],
      summary: String(obj.summary || ""),
      days: obj.days.map((d, i) => ({
        day: i + 1,
        date: String((d && d.date) || ""),
        title: String((d && d.title) || "D" + (i + 1)),
        city: String((d && d.city) || ""),
        note: String((d && d.note) || ""),
        activities: (Array.isArray(d && d.activities) ? d.activities : []).map((a) => ({
          time: normalizeTime(a && a.time) || String((a && a.time) || ""),
          place: String((a && a.place) || ""),
          note: String((a && a.note) || ""),
          intelMeta: a && a.intelMeta && typeof a.intelMeta === "object" ? Object.assign({}, a.intelMeta) : undefined,
        })),
      })),
      source: "ai",
      confidence: 0.88,
    };
    return parsed;
  }

  async function enhanceWithAi(text, onProgress) {
    if (!hasAiConfigured()) return null;
    onProgress && onProgress("AI 结构化解析中…");
    const content = await callAiChat([
      { role: "system", content: EXTRACT_SCHEMA_HINT },
      { role: "user", content: String(text).slice(0, 28000) },
    ]);
    return parseAiJson(content);
  }

  async function recognizeImageWithAi(dataUrl, onProgress) {
    if (!hasAiConfigured()) throw new Error("识图需要配置 AI Key（支持 OpenAI / Claude / Gemini / xAI 等）");
    onProgress && onProgress("AI 识图中…");
    const content = await callAiChat([
      { role: "system", content: EXTRACT_SCHEMA_HINT },
      {
        role: "user",
        content: [
          {
            type: "image_url",
            image_url: { url: dataUrl, detail: "high" },
          },
          {
            type: "text",
            text: "请识别这张旅游攻略/行程表图片中的日程与地点，输出 JSON。",
          },
        ],
      },
    ]);
    return parseAiJson(content);
  }

  /**
   * 统一入口
   * @param {{ type: 'text'|'url'|'file', text?: string, url?: string, file?: File, useAi?: boolean }} input
   */
  async function recognize(input, onProgress) {
    const report = (m) => onProgress && onProgress(m);
    let text = "";
    let parsed = null;
    const useAi = !!(input && input.useAi !== false && hasAiConfigured());

    if (input.type === "url") {
      text = await fetchUrlText(input.url, report);
    } else if (input.type === "text") {
      text = input.text || "";
      if (/<gpx\b/i.test(text)) {
        parsed = parseGpxText(text);
        parsed._rawPreview = text.slice(0, 500);
        return parsed;
      }
      if (/<kml\b/i.test(text)) {
        parsed = parseKmlText(text);
        parsed._rawPreview = text.slice(0, 500);
        return parsed;
      }
    } else if (input.type === "file" && input.file) {
      const file = input.file;
      const name = (file.name || "").toLowerCase();
      const mime = file.type || "";

      if (mime === "application/json" || name.endsWith(".json")) {
        text = await fileToText(file);
        parsed = parseGuideText(text);
        parsed._rawPreview = text.slice(0, 500);
        return parsed;
      }
      if (name.endsWith(".gpx") || mime.includes("gpx")) {
        text = await fileToText(file);
        parsed = parseGpxText(text);
        parsed._rawPreview = text.slice(0, 500);
        return parsed;
      }
      if (name.endsWith(".kml") || mime.includes("kml")) {
        text = await fileToText(file);
        parsed = parseKmlText(text);
        parsed._rawPreview = text.slice(0, 500);
        return parsed;
      }

      if (
        mime === "application/pdf" ||
        name.endsWith(".pdf")
      ) {
        text = await extractPdfText(file, report);
      } else if (
        mime.startsWith("image/") ||
        /\.(png|jpe?g|webp|gif|bmp)$/i.test(name)
      ) {
        report("读取图片…");
        const dataUrl = await fileToDataUrl(file);
        if (useAi) {
          parsed = await recognizeImageWithAi(dataUrl, report);
          parsed._rawPreview = "[image]";
          return parsed;
        }
        throw new Error(
          "图片识别需要 AI Key。可在弹窗底部填写 xAI Key，或把攻略文字复制到「粘贴文本」页。"
        );
      } else if (
        mime.includes("csv") ||
        name.endsWith(".csv") ||
        name.endsWith(".tsv") ||
        name.endsWith(".md") ||
        name.endsWith(".txt") ||
        mime.startsWith("text/")
      ) {
        text = await fileToText(file);
      } else {
        // 尝试当文本读
        text = await fileToText(file);
      }
    } else {
      throw new Error("无效输入");
    }

    if (!text || !String(text).trim()) throw new Error("没有可识别的内容");

    report("本地规则解析中…");
    parsed = parseGuideText(text);
    parsed._rawPreview = text.slice(0, 500);

    const thin =
      !parsed.days.length ||
      parsed.days.every((d) => !d.activities || !d.activities.length) ||
      parsed.confidence < 0.5;

    if (useAi && (thin || input.forceAi)) {
      try {
        const ai = await enhanceWithAi(text, report);
        if (ai && ai.days && ai.days.length) {
          ai._rawPreview = text.slice(0, 500);
          // 合并目的地
          if (!ai.destinations.length && parsed.destinations.length) {
            ai.destinations = parsed.destinations;
          }
          if (!ai.title && parsed.title) ai.title = parsed.title;
          return ai;
        }
      } catch (e) {
        if (thin) throw e;
        // 本地结果可用则降级
        parsed._aiError = e.message || String(e);
      }
    }

    return parsed;
  }

  function previewHtml(parsed) {
    if (!parsed) return "<p class='hint-text'>暂无预览</p>";
    const days = parsed.days || [];
    let h = "";
    h +=
      "<div class='guide-preview-meta'><strong>" +
      escapeHtml(parsed.title || "未命名") +
      "</strong>";
    if (parsed.destinations && parsed.destinations.length) {
      h +=
        " <span class='muted'>· " +
        escapeHtml(parsed.destinations.join(" → ")) +
        "</span>";
    }
    h +=
      " <span class='guide-conf' title='识别置信度'>≈" +
      Math.round((parsed.confidence || 0.5) * 100) +
      "%</span></div>";
    if (!days.length) {
      h += "<p class='hint-text'>未识别到日程天，请检查内容格式或开启 AI 增强。</p>";
      return h;
    }
    h += "<div class='guide-preview-days'>";
    days.forEach((d, i) => {
      h += "<div class='guide-preview-day'>";
      h +=
        "<div class='guide-preview-day-h'>D" +
        (i + 1) +
        " " +
        escapeHtml(d.title || "") +
        (d.city ? " · " + escapeHtml(d.city) : "") +
        (d.date ? " · " + escapeHtml(d.date) : "") +
        "</div>";
      h += "<ul>";
      (d.activities || []).forEach((a) => {
        h +=
          "<li>" +
          (a.time ? "<time>" + escapeHtml(a.time) + "</time> " : "") +
          escapeHtml(a.place || "") +
          (a.note ? " <em>" + escapeHtml(a.note) + "</em>" : "") +
          "</li>";
      });
      h += "</ul></div>";
    });
    h += "</div>";
    return h;
  }

  function escapeHtml(s) {
    return String(s || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  global.TravelGuideImport = {
    XAI_KEY_STORAGE,
    AI_CFG_STORAGE,
    AI_PROVIDERS,
    getProviderMeta,
    getApiKey,
    setApiKey,
    getAiConfig,
    setAiConfig,
    hasAiConfigured,
    buildChatGptPrompt,
    parseGuideText,
    parseAiJson,
    parseGpxText,
    parseKmlText,
    toTripDraft,
    recognize,
    previewHtml,
    fetchUrlText,
  };
})(typeof window !== "undefined" ? window : globalThis);
