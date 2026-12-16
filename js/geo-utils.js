/**
 * 免费地理工具：距离、坐标系转换 (WGS-84 / GCJ-02 / BD-09)、导航深链、同日路线优化、天气（Open-Meteo）
 */
(function (global) {
  "use strict";

  const PI = Math.PI;
  const AXIS = 6378245.0;
  const EE = 0.00669342162296594323;

  function isValidLatLng(lat, lng) {
    if (lat == null || lng == null || lat === "" || lng === "") return false;
    const la = Number(lat);
    const ln = Number(lng);
    return (
      Number.isFinite(la) &&
      Number.isFinite(ln) &&
      la >= -90 &&
      la <= 90 &&
      ln >= -180 &&
      ln <= 180
    );
  }

  /** 近似中国大陆多边形（精确排除韩国/日本/台湾等，避免首尔等境外点被误偏） */
  const CHINA_POLY = [
    [53.56, 121.0], [53.33, 126.0], [49.5, 127.8], [48.4, 134.8],
    [45.1, 133.2], [42.4, 130.7], [40.0, 124.3], [38.7, 121.1],
    [39.8, 119.5], [37.5, 122.7], [35.0, 119.3], [31.2, 122.1],
    [28.5, 121.9], [24.4, 118.2], [22.6, 114.6], [21.5, 111.0],
    [20.2, 111.3], [18.1, 109.8], [18.4, 108.6], [20.1, 108.6],
    [21.5, 108.0], [22.8, 106.7],
    [22.5, 102.1], [21.1, 101.2], [24.0, 97.8], [28.2, 97.4],
    [27.8, 91.6], [28.0, 86.0], [31.5, 79.0], [36.0, 74.5],
    [39.5, 73.5], [44.8, 80.2], [49.2, 87.3], [48.0, 96.0],
    [42.0, 105.0], [45.0, 112.0], [49.8, 117.5], [53.56, 121.0]
  ];

  function _pointInPoly(lat, lng, poly) {
    let inside = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const yi = poly[i][0], xi = poly[i][1];
      const yj = poly[j][0], xj = poly[j][1];
      const intersect =
        yi > lat !== yj > lat &&
        lng < ((xj - xi) * (lat - yi)) / (yj - yi + 1e-15) + xi;
      if (intersect) inside = !inside;
    }
    return inside;
  }

  /** 是否在中国大陆范围内（需 GCJ-02 偏移区域） */
  function isInChinaMainland(lat, lng) {
    const la = Number(lat);
    const ln = Number(lng);
    if (!Number.isFinite(la) || !Number.isFinite(ln)) return false;
    if (ln < 73.4 || ln > 135.1 || la < 18.0 || la > 53.6) return false;
    // 排除台湾岛及周边
    if (la >= 21.8 && la <= 25.4 && ln >= 119.9 && ln <= 122.1) return false;
    return _pointInPoly(la, ln, CHINA_POLY);
  }

  function _transformLat(x, y) {
    let ret =
      -100.0 +
      2.0 * x +
      3.0 * y +
      0.2 * y * y +
      0.1 * x * y +
      0.2 * Math.sqrt(Math.abs(x));
    ret +=
      ((20.0 * Math.sin(6.0 * x * PI) + 20.0 * Math.sin(2.0 * x * PI)) * 2.0) /
      3.0;
    ret +=
      ((20.0 * Math.sin(y * PI) + 40.0 * Math.sin((y / 3.0) * PI)) * 2.0) / 3.0;
    ret +=
      ((160.0 * Math.sin((y / 12.0) * PI) + 320 * Math.sin((y * PI) / 30.0)) *
        2.0) /
      3.0;
    return ret;
  }

  function _transformLng(x, y) {
    let ret =
      300.0 +
      x +
      2.0 * y +
      0.1 * x * x +
      0.1 * x * y +
      0.1 * Math.sqrt(Math.abs(x));
    ret +=
      ((20.0 * Math.sin(6.0 * x * PI) + 20.0 * Math.sin(2.0 * x * PI)) * 2.0) /
      3.0;
    ret +=
      ((20.0 * Math.sin(x * PI) + 40.0 * Math.sin((x / 3.0) * PI)) * 2.0) / 3.0;
    ret +=
      ((150.0 * Math.sin((x / 12.0) * PI) + 300.0 * Math.sin((x / 30.0) * PI)) *
        2.0) /
      3.0;
    return ret;
  }

  function _delta(lat, lng) {
    let dLat = _transformLat(lng - 105.0, lat - 35.0);
    let dLng = _transformLng(lng - 105.0, lat - 35.0);
    const radLat = (lat / 180.0) * PI;
    let magic = Math.sin(radLat);
    magic = 1 - EE * magic * magic;
    const sqrtMagic = Math.sqrt(magic);
    dLat = (dLat * 180.0) / (((AXIS * (1 - EE)) / (magic * sqrtMagic)) * PI);
    dLng = (dLng * 180.0) / ((AXIS / sqrtMagic) * Math.cos(radLat) * PI);
    return [dLat, dLng];
  }

  /** WGS-84 -> GCJ-02（返回 [lat, lng]） */
  function wgs84ToGcj02(lat, lng) {
    if (!isValidLatLng(lat, lng)) return null;
    const la = Number(lat);
    const ln = Number(lng);
    if (!isInChinaMainland(la, ln)) return [la, ln];
    const [dLat, dLng] = _delta(la, ln);
    return [la + dLat, ln + dLng];
  }

  /** GCJ-02 -> WGS-84（迭代精化，误差 < 1e-6 度） */
  function gcj02ToWgs84(lat, lng) {
    if (!isValidLatLng(lat, lng)) return null;
    const la = Number(lat);
    const ln = Number(lng);
    if (!isInChinaMainland(la, ln)) return [la, ln];
    let wLat = la;
    let wLng = ln;
    for (let i = 0; i < 3; i++) {
      const g = wgs84ToGcj02(wLat, wLng);
      wLat += la - g[0];
      wLng += ln - g[1];
    }
    return [wLat, wLng];
  }

  /** GCJ-02 -> BD-09（百度坐标） */
  function gcj02ToBd09(lat, lng) {
    if (!isValidLatLng(lat, lng)) return null;
    const x = Number(lng);
    const y = Number(lat);
    const xPi = (PI * 3000.0) / 180.0;
    const z = Math.sqrt(x * x + y * y) + 0.00002 * Math.sin(y * xPi);
    const theta = Math.atan2(y, x) + 0.000003 * Math.cos(x * xPi);
    return [z * Math.sin(theta) + 0.006, z * Math.cos(theta) + 0.0065];
  }

  /**
   * 坐标系归一化
   * @param {number} lat
   * @param {number} lng
   * @param {"wgs84"|"gcj02"} [fromSystem="wgs84"]
   * @param {"wgs84"|"gcj02"} [toSystem="wgs84"]
   * @returns {[number, number] | null}
   */
  function normalizeCoords(lat, lng, fromSystem, toSystem) {
    if (!isValidLatLng(lat, lng)) return null;
    const from = (fromSystem || "wgs84").toLowerCase();
    const to = (toSystem || "wgs84").toLowerCase();
    const la = Number(lat);
    const ln = Number(lng);
    if (from === to) return [la, ln];
    if (from === "wgs84" && to === "gcj02") return wgs84ToGcj02(la, ln);
    if (from === "gcj02" && to === "wgs84") return gcj02ToWgs84(la, ln);
    return [la, ln];
  }

  /**
   * 构建高德 / 百度 / Google Maps / OSM 一键导航深链
   * @param {string} place
   * @param {number|null} lat
   * @param {number|null} lng
   * @param {"wgs84"|"gcj02"} [coordSystem="wgs84"]
   */
  function buildNavLinks(place, lat, lng, coordSystem) {
    const label = String(place || "目的地").trim() || "目的地";
    const encName = encodeURIComponent(label);
    if (!isValidLatLng(lat, lng)) {
      return {
        amap: `https://uri.amap.com/search?keyword=${encName}`,
        baidu: `https://api.map.baidu.com/geocoder?address=${encName}&output=html&src=fluid-travel`,
        google: `https://www.google.com/maps/search/?api=1&query=${encName}`,
        osm: `https://www.openstreetmap.org/search?query=${encName}`,
        hasCoords: false,
      };
    }
    const wgs = normalizeCoords(lat, lng, coordSystem || "wgs84", "wgs84");
    const gcj = normalizeCoords(lat, lng, coordSystem || "wgs84", "gcj02");
    const bd = gcj02ToBd09(gcj[0], gcj[1]);
    return {
      amap: `https://uri.amap.com/marker?position=${gcj[1].toFixed(6)},${gcj[0].toFixed(6)}&name=${encName}&coordinate=gaode&callnative=1`,
      baidu: `https://api.map.baidu.com/marker?location=${bd[0].toFixed(6)},${bd[1].toFixed(6)}&title=${encName}&content=${encName}&output=html&coord_type=bd09ll&src=fluid-travel`,
      google: `https://www.google.com/maps/search/?api=1&query=${wgs[0].toFixed(6)},${wgs[1].toFixed(6)}`,
      osm: `https://www.openstreetmap.org/?mlat=${wgs[0].toFixed(6)}&mlon=${wgs[1].toFixed(6)}#map=16/${wgs[0].toFixed(6)}/${wgs[1].toFixed(6)}`,
      hasCoords: true,
    };
  }

  function haversineKm(a, b) {
    if (!a || !b) return 0;
    const R = 6371;
    const toRad = (d) => (d * Math.PI) / 180;
    const dLat = toRad(b[0] - a[0]);
    const dLng = toRad(b[1] - a[1]);
    const lat1 = toRad(a[0]);
    const lat2 = toRad(b[0]);
    const h =
      Math.sin(dLat / 2) ** 2 +
      Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2;
    return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
  }

  function pathLengthKm(points) {
    let s = 0;
    for (let i = 1; i < points.length; i++) s += haversineKm(points[i - 1], points[i]);
    return s;
  }

  /** 最近邻近似（同日站点重排，减少回头路） */
  function nearestNeighborOrder(items, getPoint) {
    if (!items || items.length <= 2) return items ? items.slice() : [];
    const remaining = items.map((it, i) => ({ it, i, p: getPoint(it, i) }));
    const withPt = remaining.filter((x) => x.p);
    const without = remaining.filter((x) => !x.p).map((x) => x.it);
    if (withPt.length <= 1) return items.slice();

    // 从「最靠西/北」的点出发（较稳定）
    withPt.sort((a, b) => a.p[1] - b.p[1] || a.p[0] - b.p[0]);
    const ordered = [];
    let cur = withPt.shift();
    ordered.push(cur);
    while (withPt.length) {
      let best = 0;
      let bestD = Infinity;
      for (let i = 0; i < withPt.length; i++) {
        const d = haversineKm(cur.p, withPt[i].p);
        if (d < bestD) {
          bestD = d;
          best = i;
        }
      }
      cur = withPt.splice(best, 1)[0];
      ordered.push(cur);
    }
    return ordered.map((x) => x.it).concat(without);
  }

  /** 按间隔分钟重排时间字段 */
  function retimeActivities(activities, startHHMM, gapMin) {
    const start = startHHMM || "09:00";
    const gap = gapMin || 90;
    const [sh, sm] = start.split(":").map(Number);
    let mins = sh * 60 + sm;
    return (activities || []).map((a) => {
      const hh = String(Math.floor(mins / 60) % 24).padStart(2, "0");
      const mm = String(mins % 60).padStart(2, "0");
      const next = Object.assign({}, a, { time: hh + ":" + mm });
      mins += gap;
      return next;
    });
  }

  async function fetchWeather(lat, lng, startDate, endDate) {
    if (lat == null || lng == null) return null;
    const start = startDate || new Date().toISOString().slice(0, 10);
    const end = endDate || start;
    const url =
      `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lng}` +
      `&daily=weathercode,temperature_2m_max,temperature_2m_min,precipitation_probability_max` +
      `&timezone=auto&start_date=${start}&end_date=${end}`;
    try {
      const res = await fetch(url);
      if (!res.ok) return null;
      const data = await res.json();
      if (!data.daily || !data.daily.time) return null;
      const days = data.daily.time.map((date, i) => ({
        date,
        code: data.daily.weathercode[i],
        tMax: data.daily.temperature_2m_max[i],
        tMin: data.daily.temperature_2m_min[i],
        rain: data.daily.precipitation_probability_max
          ? data.daily.precipitation_probability_max[i]
          : null,
        label: weatherLabel(data.daily.weathercode[i]),
      }));
      return { days, lat, lng };
    } catch (_) {
      return null;
    }
  }

  function weatherLabel(code) {
    const c = Number(code);
    if (c === 0) return "晴";
    if (c <= 3) return "多云";
    if (c <= 48) return "雾";
    if (c <= 57) return "毛毛雨";
    if (c <= 67) return "雨";
    if (c <= 77) return "雪";
    if (c <= 82) return "阵雨";
    if (c <= 86) return "阵雪";
    if (c >= 95) return "雷雨";
    return "天气";
  }

  function weatherEmoji(code) {
    const c = Number(code);
    if (c === 0) return "☀️";
    if (c <= 3) return "⛅";
    if (c <= 48) return "🌫️";
    if (c <= 67) return "🌧️";
    if (c <= 77) return "❄️";
    if (c >= 95) return "⛈️";
    return "🌤️";
  }

  global.TravelGeo = {
    isValidLatLng,
    isInChinaMainland,
    wgs84ToGcj02,
    gcj02ToWgs84,
    gcj02ToBd09,
    normalizeCoords,
    buildNavLinks,
    haversineKm,
    pathLengthKm,
    nearestNeighborOrder,
    retimeActivities,
    fetchWeather,
    weatherLabel,
    weatherEmoji,
  };
})(typeof window !== "undefined" ? window : globalThis);
