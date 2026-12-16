/**
 * 多端协同与云端同步客户端
 * - 账号注册/登录 (JWT) + 游客本地离线模式平滑兼容
 * - 离线 Outbox 编辑队列：断网暂存，联网自动回传
 * - 乐观锁 409 冲突解决弹窗 + 操作历史 (trip_revisions) 回滚
 * - 旅伴邀请/角色权限管理 + WebSocket 实时在线状态与变更广播
 */
(function (global) {
  "use strict";

  const TOKEN_KEY = "travel_auth_token_v1";
  const USER_KEY = "travel_auth_user_v1";
  const OUTBOX_KEY = "travel_sync_outbox_v1";
  const BACKEND_URL_KEY = "travel_backend_url_v1";
  const BACKEND_MODE_KEY = "travel_backend_mode_v1";
  const SESSION_ORIGIN_KEY = "travel_session_origin_v1";
  const LOCAL_PROFILE_KEY = "travel_local_profile_v1";

  const AVATAR_GRADIENTS = {
    sky: "linear-gradient(135deg, #60a5fa 0%, #3b82f6 55%, #2563eb 100%)",
    teal: "linear-gradient(135deg, #2dd4bf 0%, #0ea5e9 100%)",
    sunset: "linear-gradient(135deg, #fb923c 0%, #ec4899 100%)",
    violet: "linear-gradient(135deg, #a78bfa 0%, #6366f1 100%)",
    emerald: "linear-gradient(135deg, #34d399 0%, #059669 100%)",
  };

  let ws = null;
  let wsTripId = null;
  let wsOrigin = "";
  let onlineUsers = [];
  let syncTimer = null;
  let syncEpoch = 0;
  let syncPaused = false;
  let pinnedAccId = null;
  let hooksRef = {};

  function activeAccId() {
    if (pinnedAccId) return pinnedAccId;
    if (global.TravelLocalStore && global.TravelLocalStore.getActiveAccountId) {
      pinnedAccId = global.TravelLocalStore.getActiveAccountId() || "default";
      return pinnedAccId;
    }
    return "default";
  }

  function scopedKey(baseKey, accId) {
    const id = accId || activeAccId();
    return id === "default" ? baseKey : baseKey + "::" + id;
  }

  function escapeHtml(s) {
    return String(s || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function getToken(accId) {
    try {
      return localStorage.getItem(scopedKey(TOKEN_KEY, accId)) || "";
    } catch (_) {
      return "";
    }
  }

  function getUser(accId) {
    try {
      return JSON.parse(localStorage.getItem(scopedKey(USER_KEY, accId)) || "null");
    } catch (_) {
      return null;
    }
  }

  function setSession(token, user, boundOrigin, accId) {
    const targetAcc = accId || activeAccId();
    try {
      if (token) {
        localStorage.setItem(scopedKey(TOKEN_KEY, targetAcc), token);
        const curOrigin = boundOrigin || getEffectiveOriginKey(getBackendConfig(targetAcc));
        if (curOrigin) localStorage.setItem(scopedKey(SESSION_ORIGIN_KEY, targetAcc), curOrigin);
      } else {
        localStorage.removeItem(scopedKey(TOKEN_KEY, targetAcc));
        localStorage.removeItem(scopedKey(SESSION_ORIGIN_KEY, targetAcc));
      }
      if (user) localStorage.setItem(scopedKey(USER_KEY, targetAcc), JSON.stringify(user));
      else localStorage.removeItem(scopedKey(USER_KEY, targetAcc));
    } catch (_) {}
  }

  function getSessionOrigin(accId) {
    try {
      return localStorage.getItem(scopedKey(SESSION_ORIGIN_KEY, accId)) || "";
    } catch (_) {
      return "";
    }
  }

  function isLoggedIn() {
    return !!getToken();
  }

  function isCapacitorNative() {
    if (typeof window === "undefined") return false;
    if (window.__FLUID_DESKTOP_OFFLINE__) return true;
    if (
      window.__TAURI_INTERNALS__ ||
      window.__TAURI__ ||
      /(^|\.)tauri\.localhost$/i.test((window.location && window.location.hostname) || "")
    ) {
      return true;
    }
    const cap = window.Capacitor;
    if (cap) {
      if (typeof cap.isNativePlatform === "function") {
        try {
          if (cap.isNativePlatform()) return true;
        } catch (_) {}
      }
      if (cap.platform && cap.platform !== "web") return true;
    }
    return /^capacitor:|^file:/i.test(window.location.protocol || "");
  }

  function normalizeBackendUrl(raw) {
    let val = String(raw || "").trim().replace(/\/+$/, "");
    if (!val || /[\s"'<>\\]/.test(val)) return "";
    if (!/^https?:\/\//i.test(val)) {
      val = /^(localhost|127\.0\.0\.1|\d{1,3}(?:\.\d{1,3}){3})(:\d+)?$/i.test(val)
        ? "http://" + val
        : "https://" + val;
    }
    try {
      const u = new URL(val);
      if (!/^https?:$/.test(u.protocol)) return "";
      if (!/^[a-zA-Z0-9.-]+$/.test(u.hostname) && !/^\[[0-9a-fA-F:]+\]$/.test(u.hostname)) {
        return "";
      }
      return u.origin;
    } catch (_) {
      return "";
    }
  }

  function getEffectiveOriginKey(cfg) {
    if (!cfg || !cfg.enabled) return "";
    if (cfg.activeOrigin) return cfg.activeOrigin;
    if (cfg.sameOriginHttp && typeof window !== "undefined" && window.location) {
      return window.location.origin || "";
    }
    return "";
  }

  function getBackendConfig(accId) {
    const targetAcc = accId || activeAccId();
    let mode = "offline";
    let customUrl = "";
    try {
      mode = localStorage.getItem(scopedKey(BACKEND_MODE_KEY, targetAcc)) || "offline";
      customUrl = normalizeBackendUrl(localStorage.getItem(scopedKey(BACKEND_URL_KEY, targetAcc)) || "");
    } catch (_) {}
    const nativeShell = isCapacitorNative();
    const sameOriginHttp =
      typeof window !== "undefined" &&
      !nativeShell &&
      /^https?:$/.test(window.location.protocol || "");

    if (mode === "offline") {
      return { mode: "offline", customUrl, activeOrigin: "", isNativeShell: nativeShell, sameOriginHttp, enabled: false };
    }
    if (customUrl) {
      return { mode: mode === "custom" ? "custom" : "auto", customUrl, activeOrigin: customUrl, isNativeShell: nativeShell, sameOriginHttp, enabled: true };
    }
    if (sameOriginHttp) {
      return { mode: "auto", customUrl: "", activeOrigin: "", isNativeShell: false, sameOriginHttp: true, enabled: true };
    }
    return { mode: "auto", customUrl: "", activeOrigin: "", isNativeShell: nativeShell, sameOriginHttp: false, enabled: false };
  }

  function hasBackendOrigin() {
    return getBackendConfig().enabled;
  }

  function resolveApiUrl(path) {
    const p = String(path || "");
    if (/^https?:\/\//i.test(p)) return p;
    const cfg = getBackendConfig();
    if (cfg.activeOrigin) {
      return cfg.activeOrigin + (p.startsWith("/") ? p : "/" + p);
    }
    return p;
  }

  function setBackendConfig(next) {
    next = next || {};
    const targetAcc = activeAccId();
    const prevCfg = getBackendConfig(targetAcc);
    const prevSessionOrigin = getSessionOrigin(targetAcc) || getEffectiveOriginKey(prevCfg);
    try {
      if (next.mode === "offline") {
        localStorage.setItem(scopedKey(BACKEND_MODE_KEY, targetAcc), "offline");
      } else if (next.mode === "custom") {
        localStorage.setItem(scopedKey(BACKEND_MODE_KEY, targetAcc), "custom");
      } else {
        localStorage.setItem(scopedKey(BACKEND_MODE_KEY, targetAcc), "auto");
      }
      if (Object.prototype.hasOwnProperty.call(next, "url")) {
        const norm = normalizeBackendUrl(next.url);
        if (norm) localStorage.setItem(scopedKey(BACKEND_URL_KEY, targetAcc), norm);
        else localStorage.removeItem(scopedKey(BACKEND_URL_KEY, targetAcc));
      }
    } catch (_) {}
    const cfg = getBackendConfig(targetAcc);
    const nextOrigin = getEffectiveOriginKey(cfg);

    // 切换到了不同服务器时，清理当前账号的旧服务器会话凭据，避免 Token/待传数据跨服发送
    if (cfg.enabled && prevSessionOrigin && nextOrigin && nextOrigin !== prevSessionOrigin) {
      disconnectWs(false);
      setSession("", null, "", targetAcc);
    } else if (!cfg.enabled) {
      disconnectWs(false);
    } else if (isLoggedIn() && navigator.onLine) {
      if (wsOrigin && wsOrigin !== nextOrigin) disconnectWs(false);
      flushOutbox().catch(() => {});
      if (wsDesiredTripId) connectTripWs(wsDesiredTripId);
    }
    updateStatusBadge();
    return cfg;
  }

  async function testBackendConnection(rawUrl) {
    const targetOrigin = rawUrl ? normalizeBackendUrl(rawUrl) : getBackendConfig().activeOrigin;
    if (rawUrl && !targetOrigin) {
      return { ok: false, detail: "地址格式无效，请输入 http(s)://IP或域名[:端口]" };
    }
    const base = targetOrigin || (getBackendConfig().sameOriginHttp ? "" : "");
    if (!targetOrigin && !getBackendConfig().sameOriginHttp) {
      return { ok: false, detail: "请先输入后端服务地址" };
    }
    const url = (base || "") + "/api/health";
    const ctrl = typeof AbortController !== "undefined" ? new AbortController() : null;
    const timer = ctrl ? setTimeout(() => ctrl.abort(), 5000) : null;
    try {
      const res = await fetch(url, { method: "GET", signal: ctrl ? ctrl.signal : undefined });
      if (timer) clearTimeout(timer);
      let data = null;
      try {
        data = await res.json();
      } catch (_) {}
      if (res.ok && data && data.service === "fluid-travel") {
        return { ok: true, origin: targetOrigin || window.location.origin, detail: "连接成功 · Fluid Travel 服务在线" };
      }
      return { ok: false, detail: `服务响应异常 (${res.status})` };
    } catch (err) {
      if (timer) clearTimeout(timer);
      return { ok: false, detail: (err && err.message) || "无法连接到后端（请检查地址、端口与防火墙）" };
    }
  }

  async function apiFetch(path, opts) {
    opts = opts || {};
    const reqEpoch = syncEpoch;
    const reqAccId = activeAccId();
    const curOrigin = getEffectiveOriginKey(getBackendConfig(reqAccId));
    if (opts.expectedOrigin !== undefined && opts.expectedOrigin !== curOrigin) {
      return { ok: false, status: 0, aborted: true, data: { detail: "后端地址已变更，已取消跨服请求" } };
    }
    if (!hasBackendOrigin() && !/^https?:\/\//i.test(String(path || ""))) {
      return { ok: false, status: 0, offline: true, data: { detail: "当前为离线单机模式，未连接后端服务" } };
    }
    const headers = Object.assign({ "Content-Type": "application/json" }, opts.headers || {});
    const tok = getToken(reqAccId);
    if (tok) headers.Authorization = "Bearer " + tok;
    const fetchOpts = Object.assign({ redirect: "error" }, opts, { headers });
    delete fetchOpts.expectedOrigin;
    const res = await fetch(resolveApiUrl(path), fetchOpts);
    if (reqEpoch !== syncEpoch || reqAccId !== activeAccId()) {
      return { ok: false, status: 0, aborted: true, data: { detail: "账号已切换，已丢弃旧请求响应" } };
    }
    let data = null;
    try {
      data = await res.json();
    } catch (_) {
      data = null;
    }
    if (reqEpoch !== syncEpoch || reqAccId !== activeAccId()) {
      return { ok: false, status: 0, aborted: true, data: { detail: "账号已切换，已丢弃旧请求响应" } };
    }
    return { ok: res.ok, status: res.status, data };
  }

  function loadOutbox(accId) {
    try {
      return JSON.parse(localStorage.getItem(scopedKey(OUTBOX_KEY, accId)) || "[]");
    } catch (_) {
      return [];
    }
  }

  function saveOutbox(list, accId) {
    try {
      localStorage.setItem(scopedKey(OUTBOX_KEY, accId), JSON.stringify(list || []));
    } catch (_) {}
  }

  function queueTripSync(trip) {
    if (syncPaused || !trip || !trip.id || !isLoggedIn()) return;
    const accId = activeAccId();
    const u = getUser(accId);
    const userId = u ? String(u.id || u.username || "") : "";
    const cfg = getBackendConfig(accId);
    const origin = getEffectiveOriginKey(cfg) || getSessionOrigin(accId);
    const outbox = loadOutbox(accId).filter(
      (x) => !(x.tripId === trip.id && (x.origin || origin) === origin && (x.userId || "") === userId)
    );
    outbox.push({
      tripId: trip.id,
      origin,
      userId,
      baseVersion: trip.version || null,
      payload: JSON.parse(JSON.stringify(trip)),
      at: Date.now(),
    });
    saveOutbox(outbox, accId);
    if (!cfg.enabled) {
      updateStatusBadge();
      return;
    }
    if (syncTimer) clearTimeout(syncTimer);
    syncTimer = setTimeout(() => {
      flushOutbox().catch(() => {});
    }, 1200);
  }

  async function syncSingleTrip(entry) {
    const trip = entry.payload;
    if (!trip || !trip.id) return { ok: false };
    const expectedOrigin = entry.origin || getEffectiveOriginKey(getBackendConfig());
    // Try PUT first if version exists; if 404 create via POST
    let res;
    if (entry.baseVersion != null) {
      res = await apiFetch(`/api/trips/${encodeURIComponent(trip.id)}`, {
        method: "PUT",
        expectedOrigin,
        body: JSON.stringify({
          id: trip.id,
          title: trip.title,
          payload: trip,
          base_version: entry.baseVersion,
          summary: "同步编辑",
        }),
      });
      if (res.status === 404) {
        res = await apiFetch("/api/trips", {
          method: "POST",
          expectedOrigin,
          body: JSON.stringify({ id: trip.id, title: trip.title, payload: trip, summary: "首次上传" }),
        });
      }
    } else {
      res = await apiFetch("/api/trips", {
        method: "POST",
        expectedOrigin,
        body: JSON.stringify({ id: trip.id, title: trip.title, payload: trip, summary: "首次上传" }),
      });
    }

    if (res.status === 409 && res.data) {
      if (expectedOrigin !== getEffectiveOriginKey(getBackendConfig())) {
        return { ok: false, aborted: true };
      }
      openConflictModal(res.data, trip);
      return { ok: false, conflict: true };
    }
    if (res.ok && res.data && res.data.payload) {
      if (expectedOrigin !== getEffectiveOriginKey(getBackendConfig())) {
        return { ok: false, aborted: true };
      }
      // Only overwrite local state if no newer local edits entered outbox during the request
      const latest = loadOutbox().find((x) => x.tripId === trip.id && (x.origin || expectedOrigin) === expectedOrigin);
      if (!latest || latest.at <= entry.at) {
        if (hooksRef.onRemoteTripSynced) hooksRef.onRemoteTripSynced(res.data.payload);
      }
      return { ok: true, data: res.data, syncedAt: entry.at };
    }
    return { ok: false, error: (res.data && res.data.detail) || "同步失败" };
  }

  async function flushOutbox() {
    if (syncPaused) return { flushed: 0 };
    const reqEpoch = syncEpoch;
    const reqAccId = activeAccId();
    if (!isLoggedIn(reqAccId) || !navigator.onLine || !hasBackendOrigin()) return { flushed: 0 };
    const cfg = getBackendConfig(reqAccId);
    const currentOrigin = getEffectiveOriginKey(cfg);
    if (!currentOrigin) return { flushed: 0 };
    const curUser = getUser(reqAccId);
    const currentUserId = curUser ? String(curUser.id || curUser.username || "") : "";
    if (!currentUserId) return { flushed: 0 };
    const snapshot = loadOutbox(reqAccId)
      .filter((x) => {
        const originMatch = x.origin === currentOrigin || (!x.origin && !cfg.customUrl && cfg.sameOriginHttp);
        const userMatch = !!x.userId && x.userId === currentUserId;
        return originMatch && userMatch;
      })
      .map((x) => (x.origin ? x : Object.assign({}, x, { origin: currentOrigin })));
    if (!snapshot.length) return { flushed: 0 };
    let flushed = 0;
    for (const item of snapshot) {
      if (syncPaused || reqEpoch !== syncEpoch || reqAccId !== activeAccId()) break;
      if (getEffectiveOriginKey(getBackendConfig(reqAccId)) !== item.origin) break;
      try {
        const r = await syncSingleTrip(item);
        if (syncPaused || reqEpoch !== syncEpoch || reqAccId !== activeAccId()) break;
        if (r.ok) {
          flushed++;
          const cur = loadOutbox(reqAccId).filter(
            (x) =>
              !(
                x.tripId === item.tripId &&
                (x.origin || currentOrigin) === item.origin &&
                (x.userId || "") === (item.userId || "") &&
                x.at <= item.at
              )
          );
          saveOutbox(cur, reqAccId);
        }
      } catch (_) {}
    }
    if (reqEpoch === syncEpoch && reqAccId === activeAccId()) updateStatusBadge();
    return { flushed, remaining: loadOutbox(reqAccId).length };
  }

  async function pullCloudTrips() {
    if (syncPaused) return [];
    const reqEpoch = syncEpoch;
    const reqAccId = activeAccId();
    if (!isLoggedIn() || !hasBackendOrigin()) return [];
    const reqOrigin = getEffectiveOriginKey(getBackendConfig(reqAccId));
    const res = await apiFetch("/api/trips", { method: "GET", expectedOrigin: reqOrigin });
    if (reqEpoch !== syncEpoch || reqAccId !== activeAccId()) return [];
    if (reqOrigin !== getEffectiveOriginKey(getBackendConfig(reqAccId))) return [];
    if (!res.ok || !res.data || !Array.isArray(res.data.trips)) return [];
    const payloads = res.data.trips.map((t) => t.payload).filter(Boolean);
    if (hooksRef.onCloudTripsPulled) hooksRef.onCloudTripsPulled(payloads);
    return payloads;
  }

  let wsDesiredTripId = null;
  let wsReconnectTimer = null;

  function connectTripWs(tripId) {
    if (syncPaused) return;
    wsDesiredTripId = tripId || null;
    const cfg = getBackendConfig();
    if (!tripId || !isLoggedIn() || !cfg.enabled) {
      disconnectWs(false);
      return;
    }
    const targetOrigin = getEffectiveOriginKey(cfg);
    if (ws && wsTripId === tripId && wsOrigin === targetOrigin && ws.readyState <= 1) return;
    disconnectWs(false);
    let wsBase = "";
    if (cfg.activeOrigin) {
      wsBase = cfg.activeOrigin.replace(/^https:/i, "wss:").replace(/^http:/i, "ws:");
    } else {
      const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
      wsBase = `${proto}//${window.location.host}`;
    }
    const wsEpoch = syncEpoch;
    const url = `${wsBase}/ws/trips/${encodeURIComponent(tripId)}?token=${encodeURIComponent(getToken())}`;
    try {
      ws = new WebSocket(url);
      wsTripId = tripId;
      wsOrigin = targetOrigin;
      ws.onmessage = (ev) => {
        if (wsEpoch !== syncEpoch) return;
        try {
          const msg = JSON.parse(ev.data);
          if (msg.type === "presence") {
            onlineUsers = msg.online_users || [];
            updateStatusBadge();
          } else if (
            (msg.type === "trip_patched" || msg.type === "revision_created") &&
            hooksRef.onWsTripUpdated
          ) {
            hooksRef.onWsTripUpdated(msg);
          } else if ((msg.type === "spot_voted" || msg.type === "spot_commented") && hooksRef.onWsSpotEvent) {
            hooksRef.onWsSpotEvent(msg);
          }
        } catch (_) {}
      };
      ws.onclose = () => {
        if (wsEpoch !== syncEpoch) return;
        onlineUsers = [];
        updateStatusBadge();
        if (wsDesiredTripId && wsDesiredTripId === tripId && isLoggedIn() && navigator.onLine) {
          if (wsReconnectTimer) clearTimeout(wsReconnectTimer);
          wsReconnectTimer = setTimeout(() => {
            if (wsEpoch === syncEpoch && wsDesiredTripId === tripId && isLoggedIn()) connectTripWs(tripId);
          }, 3500);
        }
      };
    } catch (_) {}
  }

  function disconnectWs(clearDesired) {
    if (clearDesired !== false) wsDesiredTripId = null;
    if (wsReconnectTimer) {
      clearTimeout(wsReconnectTimer);
      wsReconnectTimer = null;
    }
    if (ws) {
      try {
        ws.close();
      } catch (_) {}
    }
    ws = null;
    wsTripId = null;
    wsOrigin = "";
    onlineUsers = [];
  }

  function syncActiveWs(trip) {
    if (!trip || !trip.id || !trip.version || !isLoggedIn()) {
      disconnectWs(true);
      return;
    }
    connectTripWs(trip.id);
  }

  function sendWsEvent(type, data) {
    if (!ws || ws.readyState !== 1) return;
    try {
      ws.send(JSON.stringify({ type, data: data || {} }));
    } catch (_) {}
  }

  function getLocalProfile() {
    try {
      const p = JSON.parse(localStorage.getItem(LOCAL_PROFILE_KEY) || "{}") || {};
      return {
        nickname: String(p.nickname || "").trim(),
        avatarColor: AVATAR_GRADIENTS[p.avatarColor] ? p.avatarColor : "sky",
      };
    } catch (_) {
      return { nickname: "", avatarColor: "sky" };
    }
  }

  function setLocalProfile(next) {
    next = next || {};
    const cur = getLocalProfile();
    const merged = {
      nickname: Object.prototype.hasOwnProperty.call(next, "nickname")
        ? String(next.nickname || "").trim().slice(0, 24)
        : cur.nickname,
      avatarColor: AVATAR_GRADIENTS[next.avatarColor] ? next.avatarColor : cur.avatarColor,
    };
    try {
      localStorage.setItem(LOCAL_PROFILE_KEY, JSON.stringify(merged));
    } catch (_) {}
    updateStatusBadge();
    return merged;
  }

  function pauseSyncForSwitch() {
    syncPaused = true;
    syncEpoch++;
    if (syncTimer) {
      clearTimeout(syncTimer);
      syncTimer = null;
    }
    disconnectWs(true);
  }

  function resumeSyncAfterSwitch(nextAccId) {
    syncPaused = false;
    if (nextAccId) pinnedAccId = nextAccId;
    else if (global.TravelLocalStore && global.TravelLocalStore.getActiveAccountId) {
      pinnedAccId = global.TravelLocalStore.getActiveAccountId() || "default";
    }
    updateStatusBadge();
    if (isLoggedIn() && navigator.onLine && hasBackendOrigin()) {
      flushOutbox().catch(() => {});
    }
  }

  function notifyAccountSwitched(nextAccId) {
    pauseSyncForSwitch();
    resumeSyncAfterSwitch(nextAccId);
  }

  function updateAccountAvatarUI() {
    if (typeof document === "undefined") return;
    const btn = document.getElementById("btn-account-avatar");
    const glyph = document.getElementById("account-avatar-glyph");
    const nameEl = document.getElementById("account-brand-name");
    const subEl = document.getElementById("account-brand-sub");
    const u = getUser();
    const activeAcc =
      global.TravelLocalStore && global.TravelLocalStore.getActiveAccount
        ? global.TravelLocalStore.getActiveAccount()
        : null;
    const lp = getLocalProfile();
    const cfg = getBackendConfig();
    const accColor = (activeAcc && activeAcc.avatarColor) || lp.avatarColor || "sky";
    const accName = (activeAcc && activeAcc.displayName) || lp.nickname || "";
    const displayName = (u && (u.display_name || u.username)) || (accName && accName !== "默认空间" ? accName : "");
    const logged = !!(u || (activeAcc && (activeAcc.id !== "default" || (accName && accName !== "默认空间"))));
    if (btn) {
      btn.classList.toggle("is-logged", logged);
      btn.style.background = AVATAR_GRADIENTS[accColor] || AVATAR_GRADIENTS.sky;
    }
    if (glyph) {
      glyph.textContent = displayName ? Array.from(displayName)[0].toUpperCase() : "旅";
    }
    if (nameEl) {
      nameEl.textContent = displayName || (activeAcc && activeAcc.displayName) || "旅途";
    }
    if (subEl) {
      if (u) {
        subEl.textContent = cfg.enabled ? "云端账号 · 已连接" : "云端账号 · 离线";
      } else if (activeAcc && (activeAcc.id !== "default" || (accName && accName !== "默认空间"))) {
        subEl.textContent = activeAcc.pinHash ? "🔒 本地空间 · 已加锁" : "本地空间 · 已登录";
      } else {
        subEl.textContent = "点击头像切换 / 登录账号";
      }
    }
  }

  function updateStatusBadge() {
    if (typeof document === "undefined") return;
    updateAccountAvatarUI();
    const cfg = getBackendConfig();
    const u = getUser();
    const pending = loadOutbox().length;
    let label = "本地游客";
    if (!cfg.enabled) {
      label = pending ? `云同步 · 待传${pending}` : "云同步";
    } else if (!u) {
      label = cfg.customUrl ? "云同步 · 未登录" : "云同步（未登录）";
    } else {
      const onlineTxt = onlineUsers.length > 1 ? ` · ${onlineUsers.length}人协同` : "";
      const queueTxt = pending ? ` · 待传${pending}` : "";
      label = `云同步 · ${u.display_name || u.username}${onlineTxt}${queueTxt}`;
    }
    ["sync-status-badge", "mobile-sync-badge", "sidebar-sync-badge"].forEach((id) => {
      const el = document.getElementById(id);
      if (el) el.textContent = label;
    });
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

  function openConflictModal(conflictRes, localTrip) {
    const mask = ensureModal("sync-conflict-mask", "检测到多人编辑版本冲突");
    const slot = mask.querySelector(".modal-body-slot");
    const conflicts = conflictRes.conflicts || [];
    slot.innerHTML =
      `<p class="modal-desc">服务端当前版本 v${conflictRes.current_version}，本地基于 v${conflictRes.base_version || "?"}。冲突项：${conflicts.length} 处。</p>` +
      `<div class="conflict-list">${conflicts
        .map((c) => `<div class="conflict-item">${c.scope === "day" ? `第 ${(c.day_index || 0) + 1} 天` : `字段 ${c.key}`} 存在并发修改</div>`)
        .join("")}</div>` +
      `<div class="modal-actions">` +
      `<button type="button" class="btn btn-ghost" id="cf-use-server">采用云端最新</button>` +
      `<button type="button" class="btn btn-primary" id="cf-force-local">以本机为准覆盖</button>` +
      `</div>`;
    mask.classList.remove("hidden");

    slot.querySelector("#cf-use-server").onclick = () => {
      if (conflictRes.server_payload && hooksRef.onRemoteTripSynced) {
        hooksRef.onRemoteTripSynced(conflictRes.server_payload);
      }
      saveOutbox(loadOutbox().filter((x) => x.tripId !== localTrip.id));
      mask.classList.add("hidden");
      hooksRef.toast && hooksRef.toast("已采用云端最新版本");
    };
    slot.querySelector("#cf-force-local").onclick = async () => {
      const r = await apiFetch(`/api/trips/${encodeURIComponent(localTrip.id)}`, {
        method: "PUT",
        body: JSON.stringify({
          id: localTrip.id,
          title: localTrip.title,
          payload: localTrip,
          force_overwrite: true,
          summary: "冲突解决：保留本机版本",
        }),
      });
      if (r.ok && r.data && r.data.payload && hooksRef.onRemoteTripSynced) {
        hooksRef.onRemoteTripSynced(r.data.payload);
        saveOutbox(loadOutbox().filter((x) => x.tripId !== localTrip.id));
        hooksRef.toast && hooksRef.toast("已覆盖同步至云端");
      }
      mask.classList.add("hidden");
    };
  }

  function renderLocalProfileCardHtml() {
    const store = global.TravelLocalStore;
    const reg = store && store.getRegistry ? store.getRegistry() : { activeAccountId: "default", accounts: [] };
    const activeAcc = reg.accounts.find((a) => a.id === reg.activeAccountId) || { id: "default", displayName: "默认空间", avatarColor: "sky" };
    const u = getUser();
    const colorBtns = Object.keys(AVATAR_GRADIENTS)
      .map(
        (k) =>
          `<button type="button" class="avatar-color-chip ${activeAcc.avatarColor === k ? "active" : ""}" data-av-color="${k}" style="background:${AVATAR_GRADIENTS[k]}" title="${k}"></button>`
      )
      .join("");

    const spaceRows = reg.accounts
      .map((acc) => {
        const isCur = acc.id === activeAcc.id;
        const grad = AVATAR_GRADIENTS[acc.avatarColor] || AVATAR_GRADIENTS.sky;
        const initial = escapeHtml(Array.from(acc.displayName || "旅")[0].toUpperCase());
        const cloudUser = getUser(acc.id);
        const sub = cloudUser
          ? `绑定云账号：${escapeHtml(cloudUser.display_name || cloudUser.username)}`
          : acc.pinHash
          ? "🔒 已设本机 PIN 锁 · 独立行程库"
          : "独立本地行程库";
        return (
          `<div class="acc-space-row ${isCur ? "is-active" : ""}">` +
          `<span class="acc-space-ava" style="background:${grad}">${initial}</span>` +
          `<div class="acc-space-info"><strong>${escapeHtml(acc.displayName)}</strong><span>${sub}</span></div>` +
          (isCur
            ? `<span class="badge">当前使用</span>`
            : `<button type="button" class="btn btn-primary btn-sm acc-switch-btn" data-acc-id="${escapeHtml(acc.id)}">切换</button>`) +
          (acc.id !== "default" && !isCur
            ? `<button type="button" class="btn btn-ghost btn-sm acc-del-btn" data-acc-id="${escapeHtml(acc.id)}" title="删除该本地空间">删除</button>`
            : "") +
          `</div>`
        );
      })
      .join("");

    return (
      `<div class="collab-conn-card">` +
      `<div class="collab-conn-head">` +
      `<span class="collab-conn-title">👤 多账号独立空间（离线可用 · 行程/装备/云同步按账号隔离）</span>` +
      `<span class="hint-text">${u ? "云端：" + escapeHtml(u.display_name || u.username) : escapeHtml(activeAcc.displayName)}</span>` +
      `</div>` +
      `<div class="acc-space-list">${spaceRows}</div>` +
      `<div class="collab-conn-row" style="margin-top:8px;">` +
      `<input id="local-profile-nick" placeholder="当前空间昵称" />` +
      `<input id="local-profile-pin" type="password" placeholder="${activeAcc.pinHash ? "留空则清除 PIN 锁，或输入新 PIN" : "可选：设置切换 PIN 码"}" />` +
      `<div class="avatar-color-row">${colorBtns}</div>` +
      `<button type="button" class="btn btn-primary btn-sm" id="btn-save-local-profile">保存当前空间</button>` +
      `</div>` +
      `<div class="collab-conn-row" style="margin-top:8px;">` +
      `<input id="new-acc-nick" placeholder="新建独立空间昵称（如：家庭旅行 / 摄影小号）" />` +
      `<input id="new-acc-pin" type="password" placeholder="可选：新空间 PIN 码" />` +
      `<button type="button" class="btn btn-ghost btn-sm" id="btn-create-local-acc">+ 新建并切换</button>` +
      `</div>` +
      `</div>`
    );
  }

  function wireLocalProfileCard(slot, trip) {
    const store = global.TravelLocalStore;
    const activeAcc = store && store.getActiveAccount ? store.getActiveAccount() : null;
    const nickIn = slot.querySelector("#local-profile-nick");
    if (nickIn && activeAcc) nickIn.value = activeAcc.displayName || "";

    slot.querySelectorAll("[data-av-color]").forEach((btn) => {
      btn.onclick = async () => {
        const col = btn.getAttribute("data-av-color");
        if (store && store.updateAccountMeta && activeAcc) {
          await store.updateAccountMeta(activeAcc.id, { avatarColor: col });
        }
        setLocalProfile({ avatarColor: col });
        slot.querySelectorAll("[data-av-color]").forEach((x) => x.classList.toggle("active", x === btn));
      };
    });

    const saveBtn = slot.querySelector("#btn-save-local-profile");
    if (saveBtn) {
      saveBtn.onclick = async () => {
        const nick = nickIn ? nickIn.value.trim() : "";
        const pinIn = slot.querySelector("#local-profile-pin");
        const pinVal = pinIn ? pinIn.value.trim() : "";
        if (!nick) {
          hooksRef.toast && hooksRef.toast("请先输入昵称");
          return;
        }
        if (store && store.updateAccountMeta && activeAcc) {
          await store.updateAccountMeta(activeAcc.id, { displayName: nick, pin: pinVal });
        }
        setLocalProfile({ nickname: nick });
        hooksRef.toast && hooksRef.toast("已保存当前账号空间：" + nick);
        openCollabModal(trip);
      };
    }

    const createBtn = slot.querySelector("#btn-create-local-acc");
    if (createBtn) {
      createBtn.onclick = async () => {
        const newNick = (slot.querySelector("#new-acc-nick") && slot.querySelector("#new-acc-nick").value.trim()) || "";
        const newPin = (slot.querySelector("#new-acc-pin") && slot.querySelector("#new-acc-pin").value.trim()) || "";
        if (!newNick) {
          hooksRef.toast && hooksRef.toast("请输入新账号空间昵称");
          return;
        }
        if (store && store.createLocalAccount) {
          const created = await store.createLocalAccount({ displayName: newNick, avatarColor: "teal", pin: newPin });
          if (hooksRef.onSwitchAccount) {
            const switched = await hooksRef.onSwitchAccount(created.id);
            if (switched) openCollabModal(null);
          }
        }
      };
    }

    slot.querySelectorAll(".acc-switch-btn").forEach((btn) => {
      btn.onclick = async () => {
        const targetId = btn.getAttribute("data-acc-id");
        if (hooksRef.onSwitchAccount) {
          const ok = await hooksRef.onSwitchAccount(targetId);
          if (ok) openCollabModal(null);
        }
      };
    });

    slot.querySelectorAll(".acc-del-btn").forEach((btn) => {
      btn.onclick = () => {
        const targetId = btn.getAttribute("data-acc-id");
        if (store && store.deleteLocalAccount && store.deleteLocalAccount(targetId)) {
          hooksRef.toast && hooksRef.toast("已删除该本地账号空间");
          openCollabModal(trip);
        }
      };
    });
  }

  function renderConnectionCardHtml() {
    const cfg = getBackendConfig();
    const statusText = !cfg.enabled
      ? cfg.mode === "offline"
        ? "当前为「默认单机」模式：所有行程、机位与导出均保存在本机；添加云同步接口后即可跨端同步。"
        : "当前尚未配置云同步接口：默认单机运行，随时可填入 NAS / 云端服务地址开启云同步。"
      : cfg.activeOrigin
      ? `当前已配置云同步接口：${cfg.activeOrigin}`
      : `当前已连接同源后端：${typeof window !== "undefined" ? window.location.origin : ""}`;
    const httpWarn =
      cfg.enabled && /^http:\/\//i.test(cfg.activeOrigin || "")
        ? `<p class="hint-text">提示：当前为局域网明文 HTTP 连接，请仅在受信任 Wi-Fi 下使用。</p>`
        : "";

    return (
      `<div class="collab-conn-card">` +
      `<div class="collab-conn-head">` +
      `<span class="collab-conn-title">云同步接口设置（默认单机 · 配置后同步）</span>` +
      `<div class="collab-mode-pills">` +
      `<button type="button" class="btn btn-sm ${!cfg.enabled ? "btn-primary" : "btn-ghost"}" id="btn-mode-offline">单机模式</button>` +
      `<button type="button" class="btn btn-sm ${cfg.enabled ? "btn-primary" : "btn-ghost"}" id="btn-mode-online">启用云同步</button>` +
      `</div></div>` +
      `<p class="hint-text collab-conn-status" id="conn-status-text">${escapeHtml(statusText)}</p>` +
      httpWarn +
      `<div class="collab-conn-row">` +
      `<input id="backend-url-input" placeholder="${cfg.sameOriginHttp ? "留空则用当前网址，或填 http://192.168.x.x:8765 / https://..." : "填电脑局域网或云端地址，如 https://... 或 http://192.168.1.10:8765"}" />` +
      `<button type="button" class="btn btn-ghost btn-sm" id="btn-conn-test">测速连接</button>` +
      `<button type="button" class="btn btn-primary btn-sm" id="btn-conn-save">应用</button>` +
      `</div>` +
      `<p class="hint-text" id="conn-test-msg"></p>` +
      `</div>`
    );
  }

  function wireConnectionCard(slot, trip) {
    const offBtn = slot.querySelector("#btn-mode-offline");
    const onBtn = slot.querySelector("#btn-mode-online");
    const urlInput = slot.querySelector("#backend-url-input");
    const testBtn = slot.querySelector("#btn-conn-test");
    const saveBtn = slot.querySelector("#btn-conn-save");
    const msg = slot.querySelector("#conn-test-msg");
    if (urlInput) {
      urlInput.value = getBackendConfig().customUrl || "";
    }

    if (offBtn) {
      offBtn.onclick = () => {
        setBackendConfig({ mode: "offline" });
        hooksRef.toast && hooksRef.toast("已切换为纯离线单机模式");
        openCollabModal(trip);
      };
    }
    if (onBtn) {
      onBtn.onclick = () => {
        const raw = urlInput ? urlInput.value.trim() : "";
        setBackendConfig({ mode: raw ? "custom" : "auto", url: raw });
        if (hasBackendOrigin()) {
          hooksRef.toast && hooksRef.toast("已切换为连接后端模式");
        }
        openCollabModal(trip);
      };
    }
    if (testBtn) {
      testBtn.onclick = async () => {
        const raw = urlInput ? urlInput.value.trim() : "";
        msg.textContent = "正在检测 /api/health …";
        const r = await testBackendConnection(raw);
        msg.textContent = r.ok ? `✓ ${r.detail} (${r.origin})` : `✕ ${r.detail}`;
      };
    }
    if (saveBtn) {
      saveBtn.onclick = async () => {
        const raw = urlInput ? urlInput.value.trim() : "";
        if (raw && !normalizeBackendUrl(raw)) {
          msg.textContent = "✕ 地址格式无效，例如 http://192.168.1.10:8765";
          return;
        }
        setBackendConfig({ mode: raw ? "custom" : "auto", url: raw });
        if (hasBackendOrigin() && isLoggedIn() && navigator.onLine) {
          await flushOutbox().catch(() => {});
          await pullCloudTrips().catch(() => {});
        }
        hooksRef.toast && hooksRef.toast(raw ? "已应用后端地址" : "已恢复默认后端连接");
        openCollabModal(trip);
      };
    }
  }

  async function openCollabModal(trip) {
    const mask = ensureModal("collab-sync-mask", "账号登录与云同步设置");
    const slot = mask.querySelector(".modal-body-slot");
    const user = getUser();
    const profileHtml = renderLocalProfileCardHtml();
    const connHtml = renderConnectionCardHtml();
    const cfg = getBackendConfig();

    if (!cfg.enabled) {
      slot.innerHTML =
        profileHtml +
        connHtml +
        `<div class="collab-offline-note">` +
        `<p class="modal-desc">当前正在使用<strong>本地离线存储</strong>。行程编辑、SunCalc 摄影机位、器材清单、单文件离线路书导出均可 0 网络直接使用。</p>` +
        `<p class="hint-text">若需多台手机/电脑实时同步：配置上方云同步接口并启用后，即可注册/登录云端账号进行跨端同步。</p>` +
        `</div>`;
      mask.classList.remove("hidden");
      wireLocalProfileCard(slot, trip);
      wireConnectionCard(slot, trip);
      return;
    }

    if (!isLoggedIn()) {
      slot.innerHTML =
        profileHtml +
        connHtml +
        `<p class="modal-desc">登录云端账号后可跨端云同步、多人实时协作、查看操作历史并回滚。</p>` +
        `<div class="collab-auth-grid">` +
        `<input id="auth-user" placeholder="用户名或邮箱" />` +
        `<input id="auth-pwd" type="password" placeholder="密码（注册至少6位）" />` +
        `<input id="auth-nick" placeholder="昵称（注册可选）" />` +
        `</div>` +
        `<div class="modal-actions">` +
        `<button type="button" class="btn btn-ghost" id="btn-do-register">注册并登录</button>` +
        `<button type="button" class="btn btn-primary" id="btn-do-login">登录</button>` +
        `</div><p class="hint-text" id="auth-msg"></p>`;
      mask.classList.remove("hidden");
      wireLocalProfileCard(slot, trip);
      wireConnectionCard(slot, trip);

      const handleAuth = async (isReg) => {
        const username = slot.querySelector("#auth-user").value.trim();
        const password = slot.querySelector("#auth-pwd").value;
        const display_name = slot.querySelector("#auth-nick").value.trim();
        const msg = slot.querySelector("#auth-msg");
        const reqEpoch = syncEpoch;
        const reqAccId = activeAccId();
        const requestOrigin = getEffectiveOriginKey(getBackendConfig(reqAccId));
        const res = await apiFetch(isReg ? "/api/auth/register" : "/api/auth/login", {
          method: "POST",
          expectedOrigin: requestOrigin,
          body: JSON.stringify(isReg ? { username, password, display_name } : { username, password }),
        });
        if (reqEpoch !== syncEpoch || reqAccId !== activeAccId() || requestOrigin !== getEffectiveOriginKey(getBackendConfig(reqAccId))) {
          msg.textContent = "账号或服务器已切换，请重新登录";
          return;
        }
        if (!res.ok) {
          msg.textContent = (res.data && res.data.detail) || "请求失败";
          return;
        }
        syncEpoch++;
        const loginEpoch = syncEpoch;
        setSession(res.data.access_token, res.data.user, requestOrigin, reqAccId);
        updateStatusBadge();
        await pullCloudTrips();
        if (loginEpoch !== syncEpoch || reqAccId !== activeAccId()) return;
        if (trip) {
          queueTripSync(trip);
          if (trip.version) connectTripWs(trip.id);
        }
        openCollabModal(trip);
      };
      slot.querySelector("#btn-do-login").onclick = () => handleAuth(false);
      slot.querySelector("#btn-do-register").onclick = () => handleAuth(true);
      return;
    }

    slot.innerHTML =
      profileHtml +
      connHtml +
      `<div class="collab-user-bar">当前云端账号：<strong>${escapeHtml(user ? (user.display_name || user.username) : "")}</strong> · ` +
      `<button type="button" class="btn btn-ghost btn-sm" id="btn-sync-now">立即双向同步</button> ` +
      `<button type="button" class="btn btn-ghost btn-sm" id="btn-do-logout">退出登录</button></div>` +
      `<div class="collab-join-bar"><input id="inv-accept-tok" placeholder="粘贴好友邀请码加入行程…" /><button type="button" class="btn btn-primary btn-sm" id="btn-inv-accept">加入</button></div>` +
      `<div id="collab-trip-sec" class="collab-trip-sec">加载行程协同信息…</div>`;
    mask.classList.remove("hidden");
    wireLocalProfileCard(slot, trip);
    wireConnectionCard(slot, trip);

    slot.querySelector("#btn-do-logout").onclick = () => {
      syncEpoch++;
      setSession("", null);
      disconnectWs(true);
      updateStatusBadge();
      openCollabModal(trip);
    };
    slot.querySelector("#btn-sync-now").onclick = async () => {
      if (trip) queueTripSync(trip);
      await flushOutbox();
      await pullCloudTrips();
      hooksRef.toast && hooksRef.toast("云端同步完成");
      openCollabModal(trip);
    };
    slot.querySelector("#btn-inv-accept").onclick = async () => {
      const tok = slot.querySelector("#inv-accept-tok").value.trim();
      if (!tok) return;
      const r = await apiFetch(`/api/invites/${encodeURIComponent(tok)}/accept`, { method: "POST" });
      if (!r.ok) {
        hooksRef.toast && hooksRef.toast((r.data && r.data.detail) || "邀请无效");
        return;
      }
      await pullCloudTrips();
      if (r.data && r.data.trip_id) connectTripWs(r.data.trip_id);
      hooksRef.toast && hooksRef.toast("已加入协作行程");
      mask.classList.add("hidden");
    };

    const sec = slot.querySelector("#collab-trip-sec");
    if (!trip || !trip.id) {
      sec.innerHTML = "<p class='hint-text'>打开一个行程后可邀请旅伴与回溯历史版本。</p>";
      return;
    }

    const [memRes, revRes] = await Promise.all([
      apiFetch(`/api/trips/${encodeURIComponent(trip.id)}/members`, { method: "GET" }),
      apiFetch(`/api/trips/${encodeURIComponent(trip.id)}/revisions`, { method: "GET" }),
    ]);

    if (!memRes.ok) {
      sec.innerHTML =
        `<p class="hint-text">当前行程尚未上传到云端。<button type="button" class="btn btn-primary btn-sm" id="btn-upload-first">上传本行程到云端</button></p>`;
      sec.querySelector("#btn-upload-first").onclick = async () => {
        await syncSingleTrip({ payload: trip, baseVersion: null });
        connectTripWs(trip.id);
        openCollabModal(trip);
      };
      return;
    }

    const members = (memRes.data && memRes.data.members) || [];
    const revs = (revRes.data && revRes.data.revisions) || [];
    sec.innerHTML =
      `<h4>旅伴与权限（${members.length} 人 · 在线 ${onlineUsers.length}）</h4>` +
      `<div class="collab-inv-create"><select id="inv-role"><option value="editor">可编辑 (editor)</option><option value="viewer">仅查看 (viewer)</option></select><button type="button" class="btn btn-ghost btn-sm" id="btn-gen-inv">生成邀请码</button><span id="inv-out" class="muted"></span></div>` +
      `<ul class="collab-mem-list">${members
        .map((m) => `<li><strong>${m.display_name || m.username}</strong> <span class="badge">${m.role}</span></li>`)
        .join("")}</ul>` +
      `<h4>操作历史（最近 ${revs.length} 条）</h4>` +
      `<ul class="collab-rev-list">${revs
        .slice(0, 12)
        .map(
          (rv) =>
            `<li><span>v${rv.version} · ${rv.actor_name} · ${rv.summary}</span>` +
            `<button type="button" class="btn btn-ghost btn-sm rev-restore" data-rev="${rv.id}">回滚</button></li>`
        )
        .join("")}</ul>`;

    sec.querySelector("#btn-gen-inv").onclick = async () => {
      const role = sec.querySelector("#inv-role").value;
      const ir = await apiFetch(`/api/trips/${encodeURIComponent(trip.id)}/invites`, {
        method: "POST",
        body: JSON.stringify({ role }),
      });
      if (ir.ok && ir.data) {
        sec.querySelector("#inv-out").textContent = "邀请码: " + ir.data.token;
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(ir.data.token).catch(() => {});
        }
        hooksRef.toast && hooksRef.toast("已生成并尝试复制邀请码");
      } else {
        hooksRef.toast && hooksRef.toast((ir.data && ir.data.detail) || "无权生成邀请");
      }
    };

    sec.querySelectorAll(".rev-restore").forEach((btn) => {
      btn.onclick = async () => {
        const revId = btn.dataset.rev;
        const rr = await apiFetch(`/api/trips/${encodeURIComponent(trip.id)}/revisions/${encodeURIComponent(revId)}/restore`, {
          method: "POST",
        });
        if (rr.ok && rr.data && rr.data.payload && hooksRef.onRemoteTripSynced) {
          hooksRef.onRemoteTripSynced(rr.data.payload);
          sendWsEvent("revision_created", { version: rr.data.version });
          hooksRef.toast && hooksRef.toast(`已回滚至历史版本 (现 v${rr.data.version})`);
          mask.classList.add("hidden");
        }
      };
    });
  }

  function init(hooks) {
    hooksRef = hooks || {};
    if (typeof window !== "undefined") {
      window.addEventListener("online", () => {
        flushOutbox().catch(() => {});
      });
      if (isLoggedIn() && navigator.onLine) {
        flushOutbox().catch(() => {});
      }
      updateStatusBadge();
    }
  }

  global.TravelSyncClient = {
    init,
    isLoggedIn,
    getUser,
    getToken,
    hasBackendOrigin,
    getBackendConfig,
    setBackendConfig,
    resolveApiUrl,
    testBackendConnection,
    apiFetch,
    queueTripSync,
    flushOutbox,
    pullCloudTrips,
    connectTripWs,
    disconnectWs,
    syncActiveWs,
    sendWsEvent,
    openCollabModal,
    openConflictModal,
    updateStatusBadge,
    pauseSyncForSwitch,
    resumeSyncAfterSwitch,
    notifyAccountSwitched,
  };
})(typeof window !== "undefined" ? window : globalThis);
