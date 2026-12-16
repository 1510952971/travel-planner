/**
 * 高德地图 JS API 配置
 * ----------------------------------------------------------------
 * 1. 打开 https://console.amap.com/ → 应用管理 → 添加 Key
 * 2. 类型选择「Web端(JS API)」
 * 3. 把 Key 和「安全密钥 securityJsCode」填到下方
 * 4. 控制台配置安全密钥、域名白名单（本地加 127.0.0.1 / localhost）
 *
 * 也可在页面点「高德Key」写入 localStorage，不必改本文件。
 * 切勿把含真实 Key 的文件推送到公开 GitHub。
 */
(function (global) {
  "use strict";

  var storedKey = "";
  var storedSec = "";
  try {
    storedKey = localStorage.getItem("travel_amap_js_key") || "";
    storedSec = localStorage.getItem("travel_amap_security_code") || "";
  } catch (_) {}

  global.AMAP_CONFIG = {
    /** Web 端（JS API）Key */
    key: storedKey || "",
    /** 安全密钥 securityJsCode（JS API 2.0 必填） */
    securityJsCode: storedSec || "",
    /** SDK 版本 */
    version: "2.0",
    /** 需要的插件 */
    plugins: [
      "AMap.AutoComplete",
      "AMap.PlaceSearch",
      "AMap.Geocoder",
      "AMap.Scale",
      "AMap.ToolBar",
    ],
  };
})(typeof window !== "undefined" ? window : globalThis);
