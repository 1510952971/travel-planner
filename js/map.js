/**
 * 行程地图 · 双引擎（默认 Leaflet + OSM/Carto 免 Key 可用；可选高德 JS API v2.0 增强）
 * - 统一对外规范坐标系：WGS-84（act.coordSystem = "wgs84"）
 * - 高德渲染与回传自动做 WGS-84 <-> GCJ-02 转换
 * - 严格禁止地理编码未命中时写入城市中心伪坐标（未命中标为 coordStatus = "unresolved"）
 */
(function (global) {
  "use strict";

  const GEO_CACHE_KEY = "travel_geo_cache_v4";
  const KEY_LS = "travel_amap_js_key";
  const SEC_LS = "travel_amap_security_code";
  const MAP_PREFS_LS = "travel_map_prefs_v1";

  function getMapPrefs() {
    let prefs = {};
    try {
      prefs = JSON.parse(localStorage.getItem(MAP_PREFS_LS) || "{}") || {};
    } catch (_) {
      prefs = {};
    }
    return {
      basemap: ["carto", "osm", "geoq", "esri"].includes(prefs.basemap) ? prefs.basemap : "carto",
      navApp: ["all", "amap", "baidu", "google"].includes(prefs.navApp) ? prefs.navApp : "all",
      geocodeSource: ["auto", "photon", "amap"].includes(prefs.geocodeSource) ? prefs.geocodeSource : "auto",
    };
  }

  function setMapPrefs(next) {
    const merged = Object.assign(getMapPrefs(), next || {});
    try {
      localStorage.setItem(MAP_PREFS_LS, JSON.stringify(merged));
    } catch (_) {}
    if (map && mapEngine === "leaflet" && typeof map.remove === "function") {
      try {
        map.remove();
      } catch (_) {}
      map = null;
      mapEngine = null;
      ensureMap();
    }
    return merged;
  }

  const CITY_CENTER = {
    东京: [35.6812, 139.7671],
    京都: [35.0116, 135.7681],
    大阪: [34.6937, 135.5023],
    上海: [31.2304, 121.4737],
    北京: [39.9042, 116.4074],
    成都: [30.5728, 104.0668],
    重庆: [29.563, 106.5516],
    杭州: [30.2741, 120.1551],
    金华: [29.0789, 119.6474],
    义乌: [29.3068, 120.075],
    宁波: [29.8683, 121.544],
    苏州: [31.2989, 120.5853],
    南京: [32.0603, 118.7969],
    西安: [34.3416, 108.9398],
    厦门: [24.4798, 118.0894],
    香港: [22.3193, 114.1694],
    台北: [25.033, 121.5654],
    丽江: [26.855, 100.227],
    大理: [25.6065, 100.2676],
    武汉: [30.5928, 114.3055],
    广州: [23.1291, 113.2644],
    深圳: [22.5431, 114.0579],
    青岛: [36.0671, 120.3826],
    三亚: [18.2528, 109.5119],
    巴黎: [48.8566, 2.3522],
    巴塞罗那: [41.3874, 2.1686],
    罗马: [41.9028, 12.4964],
    伦敦: [51.5072, -0.1276],
    纽约: [40.7128, -74.006],
  };

  const CAUTION_ZONES = {
    巴黎: [{ lat: 48.853, lng: 2.349, r: 900, note: "部分景区入口注意随身物（示意）" }],
    巴塞罗那: [{ lat: 41.3809, lng: 2.173, r: 800, note: "游客密集区注意防盗（示意）" }],
    罗马: [{ lat: 41.8902, lng: 12.4922, r: 700, note: "景点周边注意随身包（示意）" }],
    东京: [{ lat: 35.6938, lng: 139.7034, r: 500, note: "夜间人杂，器材勿露白（示意）" }],
    上海: [{ lat: 31.2304, lng: 121.4737, r: 600, note: "大客流区域注意防遗忘（示意）" }],
  };

  const MAX_CITY_RADIUS_KM = 180;
  const DAY_COLORS = [
    "#3b82f6",
    "#0ea5e9",
    "#6366f1",
    "#f59e0b",
    "#10b981",
    "#8b5cf6",
    "#ef4444",
  ];

  let map = null;
  /** @type {"leaflet"|"amap"|null} */
  let mapEngine = null;
  let mapElId = "trip-map";
  let lastSignature = "";
  let pickModeOn = false;
  let pickClickHandler = null;
  let renderSeq = 0;

  // Leaflet 图层句柄
  let lfLayerGroup = null;
  let lfSearchGroup = null;
  let lfCautionGroup = null;

  // AMap 覆盖物句柄
  let amapOverlays = [];
  let amapSearchOverlays = [];
  let amapLoadPromise = null;

  const geocodeInflight = Object.create(null);
  const geocodeMem = Object.create(null);

  let markerRegistry = Object.create(null);
  let showPhotoRays = true;
  let lastRenderedTrip = null;
  let lastRenderedOpts = {};

  function _destPoint(lat, lng, bearingDeg, km) {
    const R = 6371;
    const rad = Math.PI / 180;
    const br = Number(bearingDeg) * rad;
    const d = km / R;
    const lat1 = Number(lat) * rad;
    const lng1 = Number(lng) * rad;
    const lat2 = Math.asin(
      Math.sin(lat1) * Math.cos(d) + Math.cos(lat1) * Math.sin(d) * Math.cos(br)
    );
    const lng2 =
      lng1 +
      Math.atan2(
        Math.sin(br) * Math.sin(d) * Math.cos(lat1),
        Math.cos(d) - Math.sin(lat1) * Math.sin(lat2)
      );
    return [lat2 / rad, lng2 / rad];
  }

  function highlightActivity(di, ai, active) {
    const entry = markerRegistry[di + ":" + ai];
    if (!entry) return;
    if (entry.el) entry.el.classList.toggle("is-hovered", !!active);
    if (entry.marker && entry.marker.setZIndexOffset) {
      try {
        entry.marker.setZIndexOffset(active ? 900 : 0);
      } catch (_) {}
    }
  }

  function focusActivity(di, ai) {
    const entry = markerRegistry[di + ":" + ai];
    if (!entry || !entry.pt) return false;
    flyTo(entry.pt[0], entry.pt[1], 16);
    if (entry.marker && entry.marker.openPopup) {
      try {
        entry.marker.openPopup();
      } catch (_) {}
    }
    highlightActivity(di, ai, true);
    return true;
  }

  function setShowPhotoRays(flag) {
    showPhotoRays = !!flag;
    if (lastRenderedTrip) {
      renderTripMap(
        lastRenderedTrip,
        Object.assign({}, lastRenderedOpts, { force: true, keepView: true })
      );
    }
  }

  function geo() {
    return global.TravelGeo || {};
  }

  function cfg() {
    return global.AMAP_CONFIG || {};
  }

  function getAmapKey() {
    try {
      return (
        String(cfg().key || "").trim() ||
        localStorage.getItem(KEY_LS) ||
        String(global.AMAP_WEB_KEY || "").trim() ||
        ""
      );
    } catch (_) {
      return String(cfg().key || global.AMAP_WEB_KEY || "").trim();
    }
  }

  function getSecurityCode() {
    try {
      return (
        String(cfg().securityJsCode || "").trim() ||
        localStorage.getItem(SEC_LS) ||
        ""
      );
    } catch (_) {
      return String(cfg().securityJsCode || "").trim();
    }
  }

  function hasAmapKey() {
    return !!getAmapKey();
  }

  function setAmapKey(key, securityJsCode) {
    const k = String(key || "").trim();
    const s =
      securityJsCode != null
        ? String(securityJsCode).trim()
        : getSecurityCode();
    try {
      if (k) localStorage.setItem(KEY_LS, k);
      else localStorage.removeItem(KEY_LS);
      if (s) localStorage.setItem(SEC_LS, s);
      else if (securityJsCode != null) localStorage.removeItem(SEC_LS);
    } catch (_) {}
    if (!global.AMAP_CONFIG) global.AMAP_CONFIG = {};
    global.AMAP_CONFIG.key = k;
    if (securityJsCode != null) global.AMAP_CONFIG.securityJsCode = s;
    destroy();
    amapLoadPromise = null;
    return k;
  }

  function setAmapKeyCompat(key) {
    return setAmapKey(key, undefined);
  }

  function getEngineMode() {
    return mapEngine || (hasAmapKey() && global.AMap ? "amap" : "leaflet");
  }

  function isFiniteCoord(lat, lng) {
    if (lat == null || lng == null || lat === "" || lng === "") return false;
    const la = Number(lat);
    const ln = Number(lng);
    if (!Number.isFinite(la) || !Number.isFinite(ln)) return false;
    if (la < -90 || la > 90 || ln < -180 || ln > 180) return false;
    return !(Math.abs(la) < 1e-7 && Math.abs(ln) < 1e-7);
  }

  function toWgs84(lat, lng, fromSystem) {
    if (!isFiniteCoord(lat, lng)) return null;
    const la = Number(lat);
    const ln = Number(lng);
    if (geo().normalizeCoords) {
      return geo().normalizeCoords(la, ln, fromSystem || "wgs84", "wgs84");
    }
    return [la, ln];
  }

  function toGcj02(lat, lng, fromSystem) {
    if (!isFiniteCoord(lat, lng)) return null;
    const la = Number(lat);
    const ln = Number(lng);
    if (geo().normalizeCoords) {
      return geo().normalizeCoords(la, ln, fromSystem || "wgs84", "gcj02");
    }
    return [la, ln];
  }

  function loadCache() {
    try {
      return JSON.parse(localStorage.getItem(GEO_CACHE_KEY) || "{}");
    } catch (_) {
      return {};
    }
  }

  function saveCache(cache) {
    try {
      localStorage.setItem(GEO_CACHE_KEY, JSON.stringify(cache));
    } catch (_) {}
  }

  function escapeHtml(s) {
    return String(s || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function primaryCityName(dest) {
    const d = String(dest || "").trim();
    if (!d) return "";
    const first = d
      .split(/\s*[,，、\/|→～~]\s*|\s*->\s*|\s*到\s*|\s*至\s*/)[0]
      .trim();
    if (global.TravelCityCatalog && global.TravelCityCatalog.resolvePlace) {
      const r = global.TravelCityCatalog.resolvePlace(first);
      if (r && r.label) return r.label;
    }
    if (CITY_CENTER[first]) return first;
    for (const k of Object.keys(CITY_CENTER)) {
      if (first === k || first.includes(k) || k.includes(first)) return k;
    }
    return first || d;
  }

  /** 查询已知城市中心，未知返回 null */
  function knownCityCenter(dest) {
    const name = primaryCityName(dest);
    if (!name) return null;
    if (global.TravelCityCatalog && global.TravelCityCatalog.centerOf) {
      const c =
        global.TravelCityCatalog.centerOf(name) ||
        global.TravelCityCatalog.centerOf(dest);
      if (c) return c.slice();
    }
    const short =
      (global.TravelCityCatalog && global.TravelCityCatalog.cityKey
        ? global.TravelCityCatalog.cityKey(name)
        : name) || name;
    if (CITY_CENTER[short]) return CITY_CENTER[short].slice();
    if (CITY_CENTER[name]) return CITY_CENTER[name].slice();
    for (const k of Object.keys(CITY_CENTER)) {
      if (name.includes(k) || short.includes(k)) return CITY_CENTER[k].slice();
    }
    return null;
  }

  /** 对外保持 [lat, lng] 同步返回（仅用于视口/天气默认偏置，绝不用于写入活动点位） */
  function cityCenter(dest) {
    return knownCityCenter(dest) || [31.2304, 121.4737];
  }

  function cityKeyForAmap(biasCity) {
    if (!biasCity) return "全国";
    if (global.TravelCityCatalog && global.TravelCityCatalog.cityKey) {
      return global.TravelCityCatalog.cityKey(biasCity) || "全国";
    }
    const p = primaryCityName(biasCity);
    return (p && p.split("·").pop()) || "全国";
  }

  function haversineKm(a, b) {
    if (geo().haversineKm) return geo().haversineKm(a, b);
    if (!a || !b) return 1e9;
    const R = 6371;
    const toRad = (d) => (d * Math.PI) / 180;
    const dLat = toRad(b[0] - a[0]);
    const dLng = toRad(b[1] - a[1]);
    const h =
      Math.sin(dLat / 2) ** 2 +
      Math.cos(toRad(a[0])) * Math.cos(toRad(b[0])) * Math.sin(dLng / 2) ** 2;
    return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
  }

  function nearCity(pt, city) {
    if (!pt || !city) return true;
    const base = knownCityCenter(city);
    // 未知城市不以默认上海误判
    if (!base) return true;
    return haversineKm(pt, base) <= MAX_CITY_RADIUS_KM;
  }

  function cleanPlaceName(place) {
    return String(place || "")
      .split(/[·•|／/]/)[0]
      .replace(/特色餐厅|小吃街|酒店出发|地铁|休息|回酒店|正餐.*/g, "")
      .replace(/^城际移动[：:].*$/g, "")
      .replace(/^环线收官.*$/g, "")
      .replace(/^返程.*$/g, "")
      .trim();
  }

  function isNonPoiPlace(place) {
    const p = String(place || "").trim();
    return (
      !p ||
      p.length < 2 ||
      /城际移动|环线收官|返程准备|酒店出发|休息\s*\/|回酒店|正餐|集合/.test(p)
    );
  }

  function shortPlaceLabel(place) {
    let s = String(place || "").trim();
    if (!s) return "地点";
    s = s
      .replace(/^城际移动[：:].*$/, "城际")
      .replace(/^地图点\s*/, "")
      .split(/[·•|,，]/)[0]
      .trim();
    if (s.length > 8) s = s.slice(0, 8) + "…";
    return s || "地点";
  }

  function toAmapLngLat(lat, lng, coordSystem) {
    const g = toGcj02(lat, lng, coordSystem || "wgs84");
    return [g[1], g[0]];
  }

  function fromAmapLngLat(lnglat) {
    if (!lnglat) return null;
    let la;
    let ln;
    if (typeof lnglat.getLat === "function") {
      la = lnglat.getLat();
      ln = lnglat.getLng();
    } else if (Array.isArray(lnglat) && lnglat.length >= 2) {
      ln = Number(lnglat[0]);
      la = Number(lnglat[1]);
    } else if (lnglat.lat != null && lnglat.lng != null) {
      la = Number(lnglat.lat);
      ln = Number(lnglat.lng);
    } else {
      return null;
    }
    return toWgs84(la, ln, "gcj02");
  }

  /**
   * 按需加载高德 JS API v2.0（仅在配置了 Key 时触发）
   */
  function ensureAmapSdk() {
    if (global.AMap) return Promise.resolve(global.AMap);
    if (amapLoadPromise) return amapLoadPromise;

    const key = getAmapKey();
    if (!key) {
      return Promise.reject(new Error("未配置高德 JS API Key，当前使用开源地图"));
    }

    const sec = getSecurityCode();
    global._AMapSecurityConfig = { securityJsCode: sec || "" };

    const plugins = (cfg().plugins || [
      "AMap.AutoComplete",
      "AMap.PlaceSearch",
      "AMap.Geocoder",
      "AMap.Scale",
      "AMap.ToolBar",
    ]).join(",");

    const ver = cfg().version || "2.0";
    const src =
      "https://webapi.amap.com/maps?v=" +
      encodeURIComponent(ver) +
      "&key=" +
      encodeURIComponent(key) +
      "&plugin=" +
      encodeURIComponent(plugins);

    amapLoadPromise = new Promise(function (resolve, reject) {
      const s = document.createElement("script");
      const timer = setTimeout(function () {
        amapLoadPromise = null;
        reject(new Error("加载高德地图超时，已回退开源地图"));
      }, 6500);
      s.src = src;
      s.async = true;
      s.onload = function () {
        clearTimeout(timer);
        if (global.AMap) resolve(global.AMap);
        else {
          amapLoadPromise = null;
          reject(new Error("AMap 对象未就绪"));
        }
      };
      s.onerror = function () {
        clearTimeout(timer);
        amapLoadPromise = null;
        reject(new Error("无法加载高德地图脚本，已回退开源地图"));
      };
      document.head.appendChild(s);
    });
    return amapLoadPromise;
  }

  function clearAmapOverlays(list) {
    if (!map || mapEngine !== "amap" || !list) return;
    list.forEach(function (o) {
      try {
        map.remove(o);
      } catch (_) {}
    });
    list.length = 0;
  }

  function initLeafletMap(el) {
    if (!global.L) return null;
    const center = cityCenter("");
    el.innerHTML = "";
    const m = global.L.map(el, {
      center: center,
      zoom: 12,
      zoomControl: true,
    });

    const osm = global.L.tileLayer(
      "https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png",
      {
        maxZoom: 19,
        attribution: "© OpenStreetMap",
      }
    );
    const carto = global.L.tileLayer(
      "https://{s}.basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}{r}.png",
      {
        maxZoom: 19,
        attribution: "© OSM © CARTO",
      }
    );
    const geoq = global.L.tileLayer(
      "https://map.geoq.cn/ArcGIS/rest/services/ChinaOnlineCommunity/MapServer/tile/{z}/{y}/{x}",
      {
        maxZoom: 16,
        attribution: "GeoQ 中文底图",
      }
    );
    const esri = global.L.tileLayer(
      "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}",
      {
        maxZoom: 18,
        attribution: "© Esri 卫星影像",
      }
    );

    const prefs = getMapPrefs();
    const layersByKey = { carto, osm, geoq, esri };
    (layersByKey[prefs.basemap] || carto).addTo(m);
    global.L.control
      .layers(
        {
          "Carto 清爽地图": carto,
          "OpenStreetMap 开源": osm,
          "GeoQ 中文社区": geoq,
          "Esri 高清卫星影像": esri,
        },
        null,
        { position: "topright", collapsed: true }
      )
      .addTo(m);

    lfLayerGroup = global.L.layerGroup().addTo(m);
    lfSearchGroup = global.L.layerGroup().addTo(m);
    lfCautionGroup = global.L.layerGroup().addTo(m);
    map = m;
    mapEngine = "leaflet";

    setTimeout(function () {
      try {
        m.invalidateSize();
      } catch (_) {}
    }, 120);
    return m;
  }

  function initAmapMap(el) {
    if (!global.AMap) return null;
    const center = cityCenter("");
    el.innerHTML = "";
    const m = new global.AMap.Map(mapElId, {
      viewMode: "2D",
      zoom: 12,
      center: toAmapLngLat(center[0], center[1], "wgs84"),
      resizeEnable: true,
      mapStyle: "amap://styles/normal",
    });
    try {
      m.addControl(new global.AMap.Scale());
      m.addControl(new global.AMap.ToolBar({ position: "RT" }));
    } catch (_) {}
    map = m;
    mapEngine = "amap";
    setTimeout(function () {
      try {
        m.resize();
      } catch (_) {}
    }, 120);
    return m;
  }

  function ensureMap() {
    const el = document.getElementById(mapElId);
    if (!el) return null;

    const wantAmap = hasAmapKey() && !!global.AMap;
    if (map) {
      if ((wantAmap && mapEngine === "amap") || (!wantAmap && mapEngine === "leaflet")) {
        try {
          if (mapEngine === "amap") map.resize();
          else map.invalidateSize();
        } catch (_) {}
        return map;
      }
      destroy(true);
    }

    if (wantAmap) {
      return initAmapMap(el);
    }
    return initLeafletMap(el);
  }

  function invalidate() {
    const m = ensureMap();
    if (!m) return;
    try {
      if (mapEngine === "amap" && m.resize) m.resize();
      else if (m.invalidateSize) m.invalidateSize();
    } catch (_) {}
  }

  function destroy(keepSeq) {
    if (!keepSeq) renderSeq++;
    if (map && mapEngine === "amap") {
      clearAmapOverlays(amapOverlays);
      clearAmapOverlays(amapSearchOverlays);
      if (pickClickHandler && map.off) {
        try {
          map.off("click", pickClickHandler);
        } catch (_) {}
      }
      try {
        map.destroy();
      } catch (_) {}
    } else if (map && mapEngine === "leaflet") {
      if (pickClickHandler && map.off) {
        try {
          map.off("click", pickClickHandler);
        } catch (_) {}
      }
      try {
        map.remove();
      } catch (_) {}
    }
    map = null;
    mapEngine = null;
    lfLayerGroup = null;
    lfSearchGroup = null;
    lfCautionGroup = null;
    amapOverlays = [];
    amapSearchOverlays = [];
    markerRegistry = Object.create(null);
    lastSignature = "";
    pickModeOn = false;
    pickClickHandler = null;
  }

  function renderCautionZones(trip, showCaution) {
    if (!map) return;
    if (mapEngine === "leaflet" && lfCautionGroup && global.L) {
      lfCautionGroup.clearLayers();
      if (!showCaution || !trip) return;
      const destText = [
        trip.destination || "",
        (trip.destinations || []).join(" "),
        (trip.days || []).map((d) => d.city || "").join(" "),
      ].join(" ");
      Object.keys(CAUTION_ZONES).forEach(function (cityKey) {
        if (!destText.includes(cityKey)) return;
        CAUTION_ZONES[cityKey].forEach(function (z) {
          global.L.circle([z.lat, z.lng], {
            radius: z.r,
            color: "#f59e0b",
            fillColor: "#f59e0b",
            fillOpacity: 0.12,
            weight: 1.5,
            dashArray: "4 4",
          })
            .bindPopup(escapeHtml(z.note))
            .addTo(lfCautionGroup);
        });
      });
    }
  }

  function clearDayGeoPins(day) {
    if (!day || !day.activities) return;
    day.activities.forEach(function (a) {
      delete a.lat;
      delete a.lng;
      delete a._geoCity;
      delete a.coordSystem;
      a.coordStatus = "unresolved";
    });
  }

  function dayCityOfTrip(trip, day, fallback) {
    if (day && day.city) return primaryCityName(day.city) || day.city;
    if (trip && Array.isArray(trip.destinations) && trip.destinations.length) {
      return primaryCityName(trip.destinations[0]) || trip.destinations[0];
    }
    return primaryCityName(fallback || (trip && trip.destination) || "") || "";
  }

  function mapSignature(trip, opts) {
    opts = opts || {};
    return (
      (trip && trip.id) +
      "|" +
      (trip && trip.destination) +
      "|" +
      getEngineMode() +
      "|" +
      JSON.stringify(
        (trip && trip.days ? trip.days : []).map(function (d) {
          return {
            city: d.city || "",
            date: d.date || "",
            acts: (d.activities || []).map(function (a) {
              return [
                a.place || "",
                a.time || "",
                a._geoCity || "",
                a._mapPinned ? 1 : 0,
                a.coordStatus || "",
                a.isPhotoSpot ? 1 : 0,
                a.photoSpot && a.photoSpot.bearingDeg != null ? a.photoSpot.bearingDeg : "",
                a.photoSpot && a.photoSpot.status ? a.photoSpot.status : "",
                a.lat != null ? Number(a.lat).toFixed(5) : "",
                a.lng != null ? Number(a.lng).toFixed(5) : "",
              ];
            }),
          };
        })
      ) +
      "|f" +
      (opts.focusDay != null ? opts.focusDay : "") +
      "|c" +
      (opts.showCaution ? 1 : 0) +
      "|po" +
      (opts.photoOnly ? 1 : 0) +
      "|pr" +
      (showPhotoRays ? 1 : 0) +
      "|co" +
      (opts.cityOnly !== false ? 1 : 0) +
      "|lc" +
      (opts.lockCity || "")
    );
  }

  function makeMarkerContent(color, index, placeName, isPhotoSpot) {
    const label = shortPlaceLabel(placeName);
    return (
      '<div class="trip-marker-bubble' +
      (isPhotoSpot ? " is-photo-spot" : "") +
      '" style="--mk:' +
      color +
      '">' +
      '<span class="trip-marker-idx">' +
      escapeHtml(String(index)) +
      "</span>" +
      '<span class="trip-marker-name">' +
      (isPhotoSpot ? "📷 " : "") +
      escapeHtml(label) +
      "</span></div>"
    );
  }

  /**
   * 免 Key Photon / Open-Meteo 地理编码（返回 WGS-84 [lat, lng] 或 null）
   */
  async function geocodeFree(query, city) {
    const fullQ = city ? `${query} ${city.replace(/·/g, " ")}` : query;
    const center = knownCityCenter(city);
    // 1) Photon (OSM 全球)
    try {
      let url =
        "https://photon.komoot.io/api/?limit=5&q=" +
        encodeURIComponent(fullQ);
      if (center) {
        url += "&lat=" + center[0] + "&lon=" + center[1];
      }
      const ctrl = typeof AbortController !== "undefined" ? new AbortController() : null;
      const timer = ctrl ? setTimeout(() => ctrl.abort(), 3200) : null;
      const res = await fetch(url, ctrl ? { signal: ctrl.signal } : undefined);
      if (timer) clearTimeout(timer);
      if (res.ok) {
        const data = await res.json();
        const feats = (data && data.features) || [];
        for (let i = 0; i < feats.length; i++) {
          const coords = feats[i] && feats[i].geometry && feats[i].geometry.coordinates;
          if (!Array.isArray(coords) || coords.length < 2) continue;
          const pt = [Number(coords[1]), Number(coords[0])];
          if (isFiniteCoord(pt[0], pt[1]) && (!city || nearCity(pt, city))) {
            return pt;
          }
        }
      }
    } catch (_) {}

    // 2) Open-Meteo Geocoding（兜底城市/大景点）
    try {
      const url2 =
        "https://geocoding-api.open-meteo.com/v1/search?count=5&language=zh&format=json&name=" +
        encodeURIComponent(query);
      const ctrl2 = typeof AbortController !== "undefined" ? new AbortController() : null;
      const timer2 = ctrl2 ? setTimeout(() => ctrl2.abort(), 3000) : null;
      const res2 = await fetch(url2, ctrl2 ? { signal: ctrl2.signal } : undefined);
      if (timer2) clearTimeout(timer2);
      if (res2.ok) {
        const d2 = await res2.json();
        const list = (d2 && d2.results) || [];
        for (let i = 0; i < list.length; i++) {
          const item = list[i];
          const pt = [Number(item.latitude), Number(item.longitude)];
          if (isFiniteCoord(pt[0], pt[1]) && (!city || nearCity(pt, city))) {
            return pt;
          }
        }
      }
    } catch (_) {}

    return null;
  }

  /**
   * 高德 JS API 地理编码（命中时转 WGS-84 返回，未命中返回 null）
   */
  async function geocodeAmap(query, city, dest) {
    try {
      await ensureAmapSdk();
    } catch (_) {
      return null;
    }
    const cityK = cityKeyForAmap(city || dest);

    const tryPlaceSearch = function () {
      return new Promise(function (resolve) {
        let done = false;
        const finish = (v) => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          resolve(v);
        };
        const timer = setTimeout(() => finish(null), 2600);
        try {
          global.AMap.plugin(["AMap.PlaceSearch"], function () {
            if (done) return;
            const hasCity = !!(cityK && cityK !== "全国");
            const ps = new global.AMap.PlaceSearch({
              city: cityK || "全国",
              citylimit: hasCity,
              pageSize: 5,
              pageIndex: 1,
            });
            ps.search(query, function (status, result) {
              const pois =
                status === "complete" && result && result.poiList && result.poiList.pois;
              if (pois && pois.length) {
                for (let i = 0; i < pois.length; i++) {
                  const poi = pois[i];
                  if (!poi.location) continue;
                  const wgs = toWgs84(poi.location.lat, poi.location.lng, "gcj02");
                  if (wgs && (nearCity(wgs, city) || !city)) {
                    finish(wgs);
                    return;
                  }
                }
              }
              finish(null);
            });
          });
        } catch (_) {
          finish(null);
        }
      });
    };

    const tryGeocoder = function () {
      return new Promise(function (resolve) {
        let done = false;
        const finish = (v) => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          resolve(v);
        };
        const timer = setTimeout(() => finish(null), 2600);
        try {
          global.AMap.plugin(["AMap.Geocoder"], function () {
            if (done) return;
            const geo = new global.AMap.Geocoder({ city: cityK || "全国" });
            const addr = cityK && cityK !== "全国" ? query + cityK : query;
            geo.getLocation(addr, function (status, result) {
              const gc =
                status === "complete" &&
                result &&
                result.geocodes &&
                result.geocodes[0] &&
                result.geocodes[0].location;
              if (gc) {
                const wgs = toWgs84(gc.lat, gc.lng, "gcj02");
                if (wgs && (nearCity(wgs, city) || !city)) {
                  finish(wgs);
                  return;
                }
              }
              finish(null);
            });
          });
        } catch (_) {
          finish(null);
        }
      });
    };

    return (await tryPlaceSearch()) || (await tryGeocoder()) || null;
  }

  /**
   * 地理编码：有高德 Key 时优先高德，否则/未命中走 Photon+Open-Meteo
   * 绝不写入城市中心伪坐标；未命中严格返回 null
   * @returns {Promise<[number, number]|null>}
   */
  async function geocode(query, dest) {
    const q = (query || "").trim();
    const city = primaryCityName(dest);
    if (!q || isNonPoiPlace(q)) return null;

    const cacheKey = (city || "") + "||wgs||" + q;
    if (geocodeMem[cacheKey] && Array.isArray(geocodeMem[cacheKey])) {
      return geocodeMem[cacheKey].slice();
    }
    const cache = loadCache();
    const cached = cache[cacheKey];
    if (cached && cached.verified && Array.isArray(cached.pt) && isFiniteCoord(cached.pt[0], cached.pt[1])) {
      if (nearCity(cached.pt, city) || !city) {
        geocodeMem[cacheKey] = cached.pt.slice();
        return cached.pt.slice();
      }
      delete cache[cacheKey];
      saveCache(cache);
    }

    if (geocodeInflight[cacheKey]) return geocodeInflight[cacheKey];

    geocodeInflight[cacheKey] = (async function () {
      let pt = null;
      if (hasAmapKey()) {
        pt = await geocodeAmap(q, city, dest);
      }
      if (!pt) {
        pt = await geocodeFree(q, city);
      }
      if (pt && isFiniteCoord(pt[0], pt[1])) {
        geocodeMem[cacheKey] = pt.slice();
        cache[cacheKey] = { pt: pt.slice(), sys: "wgs84", verified: true };
        saveCache(cache);
        return pt.slice();
      }
      return null;
    })();

    try {
      return await geocodeInflight[cacheKey];
    } finally {
      delete geocodeInflight[cacheKey];
    }
  }

  async function reverseGeocode(lat, lng) {
    if (!isFiniteCoord(lat, lng)) return "";
    const wgs = toWgs84(lat, lng, "wgs84");
    if (hasAmapKey()) {
      try {
        await ensureAmapSdk();
        const addr = await new Promise(function (resolve) {
          let done = false;
          const finish = (v) => {
            if (done) return;
            done = true;
            clearTimeout(timer);
            resolve(v);
          };
          const timer = setTimeout(() => finish(""), 2600);
          try {
            global.AMap.plugin(["AMap.Geocoder"], function () {
              if (done) return;
              const g = new global.AMap.Geocoder({ radius: 500 });
              g.getAddress(toAmapLngLat(wgs[0], wgs[1], "wgs84"), function (status, result) {
                if (status === "complete" && result && result.regeocode && result.regeocode.formattedAddress) {
                  finish(String(result.regeocode.formattedAddress));
                } else {
                  finish("");
                }
              });
            });
          } catch (_) {
            finish("");
          }
        });
        if (addr) return addr;
      } catch (_) {}
    }
    try {
      const res = await fetch(
        `https://photon.komoot.io/reverse?lat=${wgs[0]}&lon=${wgs[1]}`
      );
      if (res.ok) {
        const d = await res.json();
        const p = d && d.features && d.features[0] && d.features[0].properties;
        if (p) {
          const name = [p.name, p.street, p.city || p.county].filter(Boolean).join(" · ");
          if (name) return name;
        }
      }
    } catch (_) {}
    return "地图点 " + Number(wgs[0]).toFixed(4) + ", " + Number(wgs[1]).toFixed(4);
  }

  function pushUniqueResult(results, hit) {
    if (!hit || !isFiniteCoord(hit.lat, hit.lng)) return;
    if (
      results.some(function (x) {
        return Math.abs(x.lat - hit.lat) < 0.0004 && Math.abs(x.lng - hit.lng) < 0.0004;
      })
    ) {
      return;
    }
    results.push(hit);
  }

  /**
   * POI 搜索：有高德 Key 时用高德，否则使用 Photon（OSM 全球免 Key）
   */
  async function searchPlaces(query, biasCity, opts) {
    opts = opts || {};
    const q = String(query || "").trim();
    if (!q) return [];

    const city = cityKeyForAmap(biasCity);
    const forceLimit = opts.cityLimit !== false && !!(city && city !== "全国");
    const results = [];

    if (hasAmapKey()) {
      try {
        await ensureAmapSdk();
        const searchCity = forceLimit ? city : city || "全国";
        const pair = await Promise.all([
          new Promise(function (resolve) {
            const timer = setTimeout(() => resolve([]), 2500);
            global.AMap.plugin(["AMap.AutoComplete"], function () {
              const auto = new global.AMap.AutoComplete({
                city: searchCity,
                citylimit: forceLimit,
              });
              auto.search(q, function (status, result) {
                clearTimeout(timer);
                resolve(status === "complete" && result && result.tips ? result.tips : []);
              });
            });
          }),
          new Promise(function (resolve) {
            const timer = setTimeout(() => resolve([]), 2800);
            global.AMap.plugin(["AMap.PlaceSearch"], function () {
              const ps = new global.AMap.PlaceSearch({
                city: searchCity,
                citylimit: forceLimit,
                pageSize: 12,
                pageIndex: 1,
                extensions: "base",
              });
              ps.search(q, function (status, result) {
                clearTimeout(timer);
                resolve(
                  status === "complete" && result && result.poiList && result.poiList.pois
                    ? result.poiList.pois
                    : []
                );
              });
            });
          }),
        ]);

        (pair[0] || []).forEach(function (tip) {
          if (!tip || !tip.location) return;
          const wgs = toWgs84(tip.location.lat, tip.location.lng, "gcj02");
          if (!wgs) return;
          const name = tip.name || q;
          const addr = tip.address
            ? Array.isArray(tip.address)
              ? tip.address.join("")
              : String(tip.address)
            : tip.district || "";
          pushUniqueResult(results, {
            name: name,
            label: [name, addr, tip.district].filter(Boolean).join(" · "),
            lat: wgs[0],
            lng: wgs[1],
            type: tip.type || "tips",
            source: "amap-autocomplete",
            address: addr,
          });
        });

        (pair[1] || []).forEach(function (poi) {
          if (!poi || !poi.location) return;
          const wgs = toWgs84(poi.location.lat, poi.location.lng, "gcj02");
          if (!wgs) return;
          const name = poi.name || q;
          pushUniqueResult(results, {
            name: name,
            label: [name, poi.address, poi.adname, poi.cityname].filter(Boolean).join(" · "),
            lat: wgs[0],
            lng: wgs[1],
            type: poi.type || "poi",
            source: "amap-placesearch",
            address: poi.address || "",
          });
        });
      } catch (e) {
        console.warn("AMap search fallback to Photon:", e);
      }
    }

    // 免 Key Photon 搜索（无高德或高德无结果时兜底）
    if (!results.length) {
      try {
        const biasC = knownCityCenter(biasCity);
        const searchQ = biasCity ? `${q} ${String(biasCity).replace(/·/g, " ")}` : q;
        let url = "https://photon.komoot.io/api/?limit=15&q=" + encodeURIComponent(searchQ);
        if (biasC) url += "&lat=" + biasC[0] + "&lon=" + biasC[1];
        const res = await fetch(url);
        if (res.ok) {
          const data = await res.json();
          (data.features || []).forEach(function (f) {
            const coords = f.geometry && f.geometry.coordinates;
            const p = f.properties || {};
            if (!Array.isArray(coords) || coords.length < 2) return;
            const name = p.name || p.street || q;
            const addr = [p.street, p.district, p.city || p.county, p.country]
              .filter(Boolean)
              .join(" · ");
            pushUniqueResult(results, {
              name: name,
              label: [name, addr].filter(Boolean).join(" · "),
              lat: Number(coords[1]),
              lng: Number(coords[0]),
              type: p.osm_value || "poi",
              source: "photon-osm",
              address: addr,
            });
          });
        }
      } catch (_) {}
    }

    let filtered = results;
    if (forceLimit && biasCity && knownCityCenter(biasCity)) {
      const cityFiltered = results.filter((r) => nearCity([r.lat, r.lng], biasCity));
      if (cityFiltered.length) filtered = cityFiltered;
    }

    if (map) {
      try {
        const c = map.getCenter();
        const centerWgs =
          mapEngine === "amap" ? toWgs84(c.lat, c.lng, "gcj02") : [c.lat, c.lng];
        filtered.sort(
          (a, b) =>
            haversineKm(centerWgs, [a.lat, a.lng]) -
            haversineKm(centerWgs, [b.lat, b.lng])
        );
      } catch (_) {}
    } else if (biasCity && knownCityCenter(biasCity)) {
      const cc = knownCityCenter(biasCity);
      filtered.sort(
        (a, b) => haversineKm(cc, [a.lat, a.lng]) - haversineKm(cc, [b.lat, b.lng])
      );
    }

    return filtered.slice(0, 15);
  }

  async function searchAmapPlaces(query, biasCity) {
    return searchPlaces(query, biasCity);
  }

  function clearSearchMarkers() {
    if (mapEngine === "amap") {
      clearAmapOverlays(amapSearchOverlays);
    } else if (lfSearchGroup) {
      lfSearchGroup.clearLayers();
    }
  }

  function showSearchMarkers(results, onSelect) {
    const m = ensureMap();
    if (!m) return;
    clearSearchMarkers();
    const wgsPts = [];

    (results || []).forEach(function (r, i) {
      if (!isFiniteCoord(r.lat, r.lng)) return;
      wgsPts.push([r.lat, r.lng]);

      if (mapEngine === "amap" && global.AMap) {
        const marker = new global.AMap.Marker({
          position: toAmapLngLat(r.lat, r.lng, "wgs84"),
          title: r.name || "地点",
          map: m,
          offset: new global.AMap.Pixel(-8, -8),
          content:
            '<div style="width:14px;height:14px;border-radius:50%;background:#3b82f6;border:2px solid #fff;box-shadow:0 1px 4px rgba(0,0,0,.35)"></div>',
        });
        marker.on("click", function () {
          if (typeof onSelect === "function") onSelect(r, i);
        });
        try {
          marker.setLabel({
            direction: "top",
            offset: new global.AMap.Pixel(0, -4),
            content:
              '<div style="font-size:11px;padding:2px 6px;background:rgba(15,23,42,.78);color:#fff;border-radius:6px;white-space:nowrap">' +
              escapeHtml(i + 1 + ". " + (r.name || "地点")) +
              "</div>",
          });
        } catch (_) {}
        amapSearchOverlays.push(marker);
      } else if (lfSearchGroup && global.L) {
        const icon = global.L.divIcon({
          className: "lf-search-dot-wrap",
          html: '<div style="width:14px;height:14px;border-radius:50%;background:#3b82f6;border:2px solid #fff;box-shadow:0 1px 5px rgba(0,0,0,.35)"></div>',
          iconSize: [14, 14],
          iconAnchor: [7, 7],
        });
        const marker = global.L.marker([r.lat, r.lng], { icon: icon })
          .bindTooltip(escapeHtml(i + 1 + ". " + (r.name || "地点")), { direction: "top" })
          .addTo(lfSearchGroup);
        marker.on("click", function () {
          if (typeof onSelect === "function") onSelect(r, i);
        });
      }
    });

    if (wgsPts.length === 1) {
      flyTo(wgsPts[0][0], wgsPts[0][1], 16);
    } else if (wgsPts.length > 1) {
      if (mapEngine === "amap") {
        try {
          m.setFitView(amapSearchOverlays, false, [40, 40, 40, 40]);
        } catch (_) {}
      } else if (global.L) {
        try {
          m.fitBounds(global.L.latLngBounds(wgsPts), { padding: [36, 36] });
        } catch (_) {}
      }
    }
  }

  function flyTo(lat, lng, zoom) {
    const m = ensureMap();
    if (!m || !isFiniteCoord(lat, lng)) return;
    const z = zoom != null ? zoom : 15;
    if (mapEngine === "amap") {
      m.setZoomAndCenter(z, toAmapLngLat(lat, lng, "wgs84"));
    } else {
      m.flyTo([Number(lat), Number(lng)], z, { duration: 0.45 });
    }
  }

  function setPickMode(enabled, onPick) {
    const m = ensureMap();
    if (!m) return;
    pickModeOn = !!enabled;

    if (pickClickHandler) {
      try {
        m.off("click", pickClickHandler);
      } catch (_) {}
      pickClickHandler = null;
    }

    const el =
      mapEngine === "amap"
        ? m.getContainer && m.getContainer()
        : m.getContainer && m.getContainer();
    if (el) el.style.cursor = enabled ? "crosshair" : "";
    const pane = document.getElementById("map-pane");
    if (pane) pane.classList.toggle("is-pick-mode", !!enabled);

    // 同步现有钉点拖拽状态
    if (mapEngine === "amap") {
      amapOverlays.forEach(function (ov) {
        if (ov && ov.getExtData && ov.setDraggable) {
          const ext = ov.getExtData();
          if (ext && ext.mapPin) ov.setDraggable(!!enabled);
        }
      });
    } else if (lfLayerGroup) {
      lfLayerGroup.eachLayer(function (layer) {
        if (layer && layer.dragging && layer._isMapPin) {
          if (enabled) layer.dragging.enable();
          else layer.dragging.disable();
        }
      });
    }

    if (enabled && typeof onPick === "function") {
      pickClickHandler = function (e) {
        if (mapEngine === "amap") {
          const ll = fromAmapLngLat(e.lnglat);
          if (ll) onPick(ll[0], ll[1]);
        } else if (e && e.latlng) {
          onPick(Number(e.latlng.lat), Number(e.latlng.lng));
        }
      };
      m.on("click", pickClickHandler);
    }
  }

  function isPickMode() {
    return pickModeOn;
  }

  /**
   * 解析单点坐标（严格禁止城市中心伪坐标兜底；不信任未标注状态且非手动钉的旧伪点）
   */
  async function resolveActPoint(act, dayCity, dest, isCurrent) {
    const placeRaw = (act && act.place) || "";
    const place = cleanPlaceName(placeRaw);
    const guard = typeof isCurrent === "function" ? isCurrent : () => true;

    // 1) 仅信任手动钉点(_mapPinned)或已明确标注 verified/manual 的有效坐标
    const hasTrustedCoord =
      act &&
      act.coordStatus !== "unresolved" &&
      (act._mapPinned || act.coordStatus === "verified" || act.coordStatus === "manual");

    if (hasTrustedCoord && isFiniteCoord(act.lat, act.lng)) {
      const sys = act.coordSystem || "wgs84";
      const wgs = toWgs84(act.lat, act.lng, sys);
      if (wgs && (act._mapPinned || !dayCity || nearCity(wgs, dayCity))) {
        act.lat = wgs[0];
        act.lng = wgs[1];
        act.coordSystem = "wgs84";
        if (!act.coordStatus) act.coordStatus = act._mapPinned ? "manual" : "verified";
        return wgs;
      }
    }

    // 2) 非 POI 或空名称：清理旧非手动坐标并标记为 unresolved
    if (isNonPoiPlace(placeRaw) || !place) {
      if (act && !act._mapPinned) {
        delete act.lat;
        delete act.lng;
        act.coordStatus = "unresolved";
      }
      return null;
    }

    // 3) 调用真实地理编码（校验渲染期间 place 未被并发编辑且仍为当前渲染）
    try {
      const pt = await geocode(place, dayCity || dest);
      if (!guard() || !act || cleanPlaceName(act.place || "") !== place) {
        return null;
      }
      if (act._mapPinned && isFiniteCoord(act.lat, act.lng)) {
        return toWgs84(act.lat, act.lng, act.coordSystem || "wgs84");
      }
      if (pt) {
        act._geoCity = dayCity || "";
        act.lat = pt[0];
        act.lng = pt[1];
        act.coordSystem = "wgs84";
        act.coordStatus = "verified";
        return pt;
      }
      if (!act._mapPinned) {
        delete act.lat;
        delete act.lng;
        act.coordStatus = "unresolved";
      }
      return null;
    } catch (_) {
      if (guard() && act && !act._mapPinned) {
        delete act.lat;
        delete act.lng;
        act.coordStatus = "unresolved";
      }
      return null;
    }
  }

  async function renderTripMap(trip, opts) {
    opts = opts || {};
    const mySeq = ++renderSeq;
    const isCurrent = () => mySeq === renderSeq;
    const sig = mapSignature(trip, opts);
    if (sig === lastSignature && !opts.force) {
      invalidate();
      return;
    }

    if (hasAmapKey() && !global.AMap) {
      try {
        await ensureAmapSdk();
      } catch (e) {
        console.warn(e);
      }
    }
    if (!isCurrent()) return;

    const m = ensureMap();
    if (!m) return;

    if (!trip) {
      if (mapEngine === "amap") clearAmapOverlays(amapOverlays);
      else if (lfLayerGroup) lfLayerGroup.clearLayers();
      renderCautionZones(null, false);
      const c = cityCenter("");
      if (mapEngine === "amap") m.setZoomAndCenter(11, toAmapLngLat(c[0], c[1], "wgs84"));
      else m.setView(c, 11);
      lastSignature = sig;
      return;
    }

    const dests = Array.isArray(trip.destinations)
      ? trip.destinations.filter(Boolean)
      : [];
    const dest =
      dests[0] ||
      (trip.days && trip.days[0] && trip.days[0].city) ||
      trip.destination ||
      "";

    const days = trip.days || [];
    const jobs = [];
    for (let di = 0; di < days.length; di++) {
      if (opts.focusDay != null && opts.focusDay !== di) continue;
      const day = days[di];
      const color = DAY_COLORS[di % DAY_COLORS.length];
      const dayCity = dayCityOfTrip(trip, day, dest);
      const acts = day.activities || [];
      for (let ai = 0; ai < acts.length; ai++) {
        jobs.push({
          di: di,
          ai: ai,
          act: acts[ai],
          dayCity: dayCity,
          color: color,
          placeRaw: acts[ai].place || "",
        });
      }
    }

    const points = await Promise.all(
      jobs.map((job) =>
        resolveActPoint(job.act, job.dayCity, dest, isCurrent).then((pt) => ({ job, pt }))
      )
    );
    if (!isCurrent() || !map) return;

    if (mapEngine === "amap") clearAmapOverlays(amapOverlays);
    else if (lfLayerGroup) lfLayerGroup.clearLayers();
    markerRegistry = Object.create(null);
    lastRenderedTrip = trip;
    lastRenderedOpts = Object.assign({}, opts);
    renderCautionZones(trip, !!opts.showCaution);
    lastSignature = mapSignature(trip, opts);

    const wgsMarkers = [];
    const amapMarkers = [];
    const dayPtsMap = {};

    points.forEach(function (item) {
      if (!item || !item.pt) return;
      const job = item.job;
      if (opts.photoOnly && !(job.act && job.act.isPhotoSpot)) return;
      const usePt = item.pt; // WGS-84
      if (!dayPtsMap[job.di]) dayPtsMap[job.di] = [];
      dayPtsMap[job.di].push(usePt);
      wgsMarkers.push(usePt);

      const isSpot = !!(job.act && job.act.isPhotoSpot);
      const badgeHtml = makeMarkerContent(
        job.color,
        job.di + 1 + "." + (job.ai + 1),
        job.placeRaw,
        isSpot
      );

      if (mapEngine === "amap" && global.AMap) {
        const marker = new global.AMap.Marker({
          position: toAmapLngLat(usePt[0], usePt[1], "wgs84"),
          map: m,
          title: job.placeRaw || "站点",
          content: badgeHtml,
          offset: new global.AMap.Pixel(-16, -16),
          extData: {
            mapPin: !!(job.act && job.act._mapPinned),
            di: job.di,
            ai: job.ai,
          },
        });
        marker.on("click", function () {
          try {
            document.dispatchEvent(
              new CustomEvent("travel-map-select-activity", {
                detail: { di: job.di, ai: job.ai },
              })
            );
          } catch (_) {}
        });
        if (job.act && job.act._mapPinned) {
          marker.setDraggable(!!pickModeOn);
          marker.on("dragend", function (e) {
            const ll = fromAmapLngLat(e.lnglat || marker.getPosition());
            if (!ll || !trip.days[job.di] || !trip.days[job.di].activities[job.ai]) return;
            const actRef = trip.days[job.di].activities[job.ai];
            actRef.lat = ll[0];
            actRef.lng = ll[1];
            actRef.coordSystem = "wgs84";
            actRef.coordStatus = "manual";
            actRef._mapPinned = true;
          });
        }
        amapOverlays.push(marker);
        amapMarkers.push(marker);
        markerRegistry[job.di + ":" + job.ai] = { marker: marker, pt: usePt, el: null };
      } else if (lfLayerGroup && global.L) {
        const icon = global.L.divIcon({
          className: "trip-lf-marker-wrap",
          html: badgeHtml,
          iconSize: [32, 32],
          iconAnchor: [16, 16],
        });
        const marker = global.L.marker([usePt[0], usePt[1]], {
          icon: icon,
          draggable: !!(job.act && job.act._mapPinned && pickModeOn),
        }).addTo(lfLayerGroup);
        marker._isMapPin = !!(job.act && job.act._mapPinned);

        const nav = geo().buildNavLinks
          ? geo().buildNavLinks(job.placeRaw, usePt[0], usePt[1], "wgs84")
          : null;
        const popHtml =
          `<strong>${escapeHtml(job.placeRaw || "站点")}</strong>` +
          (isSpot && job.act.photoSpot && job.act.photoSpot.focalMm
            ? `<div style="font-size:11.5px;color:#475569;margin-top:3px">📷 ${escapeHtml(job.act.photoSpot.focalMm)}${job.act.photoSpot.bearingDeg != null ? " · 朝向 " + job.act.photoSpot.bearingDeg + "°" : ""}</div>`
            : "") +
          (nav
            ? `<div style="margin-top:6px;display:flex;gap:8px;font-size:12px">` +
              `<a href="${nav.amap}" target="_blank" rel="noopener">高德</a>` +
              `<a href="${nav.baidu}" target="_blank" rel="noopener">百度</a>` +
              `<a href="${nav.google}" target="_blank" rel="noopener">Google</a>` +
              `</div>`
            : "");
        marker.bindPopup(popHtml);
        marker.on("click", function () {
          try {
            document.dispatchEvent(
              new CustomEvent("travel-map-select-activity", {
                detail: { di: job.di, ai: job.ai },
              })
            );
          } catch (_) {}
        });

        if (marker._isMapPin) {
          marker.on("dragend", function () {
            const pos = marker.getLatLng();
            if (!trip.days[job.di] || !trip.days[job.di].activities[job.ai]) return;
            const actRef = trip.days[job.di].activities[job.ai];
            actRef.lat = Number(pos.lat);
            actRef.lng = Number(pos.lng);
            actRef.coordSystem = "wgs84";
            actRef.coordStatus = "manual";
            actRef._mapPinned = true;
          });
        }
        const mEl = marker.getElement ? marker.getElement() : null;
        const bubbleEl = mEl ? mEl.querySelector(".trip-marker-bubble") : null;
        markerRegistry[job.di + ":" + job.ai] = { marker: marker, pt: usePt, el: bubbleEl };
      }

      if (isSpot && showPhotoRays && global.TravelAstro && TravelAstro.spotLightSummary) {
        const dObj = days[job.di];
        const dateStr = (dObj && dObj.date) || trip.startDate || new Date().toISOString().slice(0, 10);
        const bearing = job.act.photoSpot ? job.act.photoSpot.bearingDeg : null;
        const light = TravelAstro.spotLightSummary(usePt[0], usePt[1], dateStr, job.act.time || "", bearing);
        if (light) {
          const raySpecs = [
            { az: light.sunriseAzimuth, color: "#f59e0b", dash: "5 5", label: "日出方位" },
            { az: light.sunsetAzimuth, color: "#6366f1", dash: "5 5", label: "日落方位" },
          ];
          if (light.sun && light.sun.azimuthDeg != null) {
            raySpecs.push({ az: light.sun.azimuthDeg, color: "#f97316", dash: null, label: "选定时刻太阳方位" });
          }
          if (bearing != null && bearing !== "") {
            raySpecs.push({ az: Number(bearing), color: "#0ea5e9", dash: null, label: "机位拍摄朝向" });
          }
          raySpecs.forEach(function (rs) {
            if (rs.az == null) return;
            const endPt = _destPoint(usePt[0], usePt[1], rs.az, 1.8);
            if (mapEngine === "amap" && global.AMap) {
              const ray = new global.AMap.Polyline({
                path: [
                  toAmapLngLat(usePt[0], usePt[1], "wgs84"),
                  toAmapLngLat(endPt[0], endPt[1], "wgs84"),
                ],
                strokeColor: rs.color,
                strokeWeight: rs.dash ? 2 : 3,
                strokeStyle: rs.dash ? "dashed" : "solid",
                strokeOpacity: 0.85,
                map: m,
              });
              amapOverlays.push(ray);
            } else if (lfLayerGroup && global.L) {
              const ray = global.L.polyline([usePt, endPt], {
                color: rs.color,
                weight: rs.dash ? 2 : 3,
                dashArray: rs.dash || undefined,
                opacity: 0.85,
              }).bindTooltip(rs.label + " " + Math.round(rs.az) + "°");
              ray.addTo(lfLayerGroup);
            }
          });
        }
      }
    });

    Object.keys(dayPtsMap).forEach(function (diKey) {
      const dayPts = dayPtsMap[diKey];
      if (!dayPts || dayPts.length < 2) return;
      const di = Number(diKey);
      const color = DAY_COLORS[di % DAY_COLORS.length];

      if (mapEngine === "amap" && global.AMap) {
        const line = new global.AMap.Polyline({
          path: dayPts.map((p) => toAmapLngLat(p[0], p[1], "wgs84")),
          strokeColor: color,
          strokeWeight: 4,
          strokeOpacity: 0.78,
          map: m,
          showDir: true,
        });
        amapOverlays.push(line);
      } else if (lfLayerGroup && global.L) {
        global.L.polyline(dayPts, {
          color: color,
          weight: 4,
          opacity: 0.8,
        }).addTo(lfLayerGroup);
      }
    });

    const lockCity =
      opts.lockCity ||
      (opts.focusDay != null && days[opts.focusDay]
        ? dayCityOfTrip(trip, days[opts.focusDay], dest)
        : dest);
    const cityC = cityCenter(lockCity || dest);

    if (!opts.keepView) {
      if (wgsMarkers.length === 1) {
        flyTo(wgsMarkers[0][0], wgsMarkers[0][1], 14);
      } else if (wgsMarkers.length > 1) {
        if (mapEngine === "amap") {
          try {
            m.setFitView(amapMarkers, false, [60, 60, 60, 60]);
          } catch (_) {
            m.setZoomAndCenter(13, toAmapLngLat(cityC[0], cityC[1], "wgs84"));
          }
        } else if (global.L) {
          try {
            m.fitBounds(global.L.latLngBounds(wgsMarkers), { padding: [50, 50] });
          } catch (_) {
            m.setView(cityC, 13);
          }
        }
      } else {
        if (mapEngine === "amap") {
          m.setZoomAndCenter(13, toAmapLngLat(cityC[0], cityC[1], "wgs84"));
        } else {
          m.setView(cityC, 13);
        }
      }
    } else {
      try {
        const cur = m.getCenter();
        const curWgs =
          mapEngine === "amap" ? toWgs84(cur.lat, cur.lng, "gcj02") : [cur.lat, cur.lng];
        if (lockCity && knownCityCenter(lockCity) && !nearCity(curWgs, lockCity)) {
          if (mapEngine === "amap") {
            m.setZoomAndCenter(13, toAmapLngLat(cityC[0], cityC[1], "wgs84"));
          } else {
            m.setView(cityC, 13);
          }
        } else {
          invalidate();
        }
      } catch (_) {
        invalidate();
      }
    }

    // cityOnly 城市拖动边界约束（恢复兼容行为）
    if (opts.cityOnly !== false && lockCity && knownCityCenter(lockCity)) {
      const pad = 0.65;
      if (mapEngine === "amap" && global.AMap) {
        try {
          const sw = toAmapLngLat(cityC[0] - pad, cityC[1] - pad, "wgs84");
          const ne = toAmapLngLat(cityC[0] + pad, cityC[1] + pad, "wgs84");
          m.setLimitBounds(new global.AMap.Bounds(sw, ne));
        } catch (_) {}
      } else if (mapEngine === "leaflet" && global.L) {
        try {
          m.setMaxBounds(
            global.L.latLngBounds(
              [cityC[0] - pad, cityC[1] - pad],
              [cityC[0] + pad, cityC[1] + pad]
            )
          );
        } catch (_) {}
      }
    } else {
      try {
        if (mapEngine === "amap" && m.setLimitBounds) m.setLimitBounds(null);
        else if (mapEngine === "leaflet" && m.setMaxBounds) m.setMaxBounds(null);
      } catch (_) {}
    }
  }

  /**
   * 里程统计：仅使用已有真实坐标与已验证缓存，严禁伪点兜底
   */
  async function resolveTripPoints(trip, opts) {
    opts = opts || {};
    const allowNet = !!opts.network;
    const days = (trip && trip.days) || [];
    let total = 0;
    const perDay = [];
    const dayKm = [];

    for (let di = 0; di < days.length; di++) {
      const day = days[di];
      const city = dayCityOfTrip(trip, day, trip && trip.destination);
      const acts = day.activities || [];
      const pts = [];

      const tasks = acts.map(function (a) {
        const trusted =
          a &&
          a.coordStatus !== "unresolved" &&
          (a._mapPinned || a.coordStatus === "verified" || a.coordStatus === "manual");
        if (trusted && isFiniteCoord(a.lat, a.lng)) {
          return Promise.resolve(toWgs84(a.lat, a.lng, a.coordSystem || "wgs84"));
        }
        const name = cleanPlaceName(a.place);
        if (!name || isNonPoiPlace(a.place)) return Promise.resolve(null);
        const cacheKey = (city || "") + "||wgs||" + name;
        if (geocodeMem[cacheKey]) return Promise.resolve(geocodeMem[cacheKey].slice());
        const disk = loadCache()[cacheKey];
        if (disk && disk.verified && Array.isArray(disk.pt)) {
          geocodeMem[cacheKey] = disk.pt.slice();
          return Promise.resolve(disk.pt.slice());
        }
        if (!allowNet) return Promise.resolve(null);
        return geocode(name, city);
      });

      const resolved = await Promise.all(tasks);
      resolved.forEach((pt) => {
        if (pt) pts.push(pt);
      });

      let km = 0;
      for (let i = 1; i < pts.length; i++) km += haversineKm(pts[i - 1], pts[i]);
      perDay.push({ dayIndex: di, km: km, points: pts.length });
      dayKm.push(km);
      total += km;
    }
    return { totalKm: total, perDay: perDay, dayKm: dayKm };
  }

  global.TravelMap = {
    ensureMap,
    renderTripMap,
    invalidate,
    destroy,
    cityCenter,
    knownCityCenter,
    geocode,
    reverseGeocode,
    searchPlaces,
    searchAmapPlaces,
    showSearchMarkers,
    clearSearchMarkers,
    flyTo,
    cleanPlaceName,
    shortPlaceLabel,
    resolveTripPoints,
    renderCautionZones,
    clearDayGeoPins,
    primaryCityName,
    setPickMode,
    isPickMode,
    highlightActivity,
    focusActivity,
    setShowPhotoRays,
    getAmapKey,
    getSecurityCode,
    hasAmapKey,
    getEngineMode,
    setAmapKey,
    setAmapKeyCompat,
    ensureAmapSdk,
    getMapPrefs,
    setMapPrefs,
  };

  if (typeof document !== "undefined") {
    document.addEventListener("DOMContentLoaded", function () {
      if (getAmapKey()) {
        ensureAmapSdk()
          .then(() => ensureMap())
          .catch((e) => console.warn(e));
      }
    });
    document.addEventListener("travel-map-ready", function () {
      invalidate();
    });
  }
})(typeof window !== "undefined" ? window : globalThis);
