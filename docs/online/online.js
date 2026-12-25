// glorr 在线服务器传输层:把原版客户端的网络桥接指向同源代理,进入在线多人世界
(() => {
  'use strict';
  // 默认同源(部署在 HTTPS 代理 Worker 上);也可通过 ?proxy= 指定代理域名
  const proxyParam = new URLSearchParams(location.search).get('proxy');
  const local = proxyParam ? new URL(proxyParam) : new URL('.', location.href);
  // 预置原版游客凭据:有合法 cp6_player_id 时客户端直接进入在线世界,无需再次点击登录按钮
  try {
    if (!/^[0-9a-f]{64}$/.test(localStorage.getItem('cp6_player_id') || '')) {
      const b = new Uint8Array(32);
      crypto.getRandomValues(b);
      localStorage.setItem('cp6_player_id', Array.from(b, (x) => x.toString(16).padStart(2, '0')).join(''));
    }
  } catch { /* 隐私模式下仍可手动登录 */ }
  const log = [];
  const observe = (event) => {
    const item = Object.freeze({ time: performance.now(), ...event });
    if (log.length < 2048) log.push(item);
    window.__worldObserve?.(item);
  };
  const status = (text) => {
    const node = document.getElementById('local-network-status');
    if (!node) return;
    node.textContent = text;
    node.hidden = !text;
  };

  function http(value) {
    const url = new URL(value, location.href);
    let route;
    if (url.origin === 'https://api.n.m28.io') {
      const mapName = url.pathname.match(/^\/endpoint\/(?:glorrio-map-([0-9])-green|latency)\/findEach\/$/);
      if (mapName || /^\/server\/[a-zA-Z0-9_-]{1,64}\/?$/.test(url.pathname)) {
        // 客户端品牌化为 glorrio,服务端仍使用原版 endpoint 名
        route = '/world/discovery' + url.pathname.replace(/glorrio-map-/g, 'florrio-map-') + url.search;
      }
    }
    const result = route ? new URL(route, local).href : value;
    observe({ kind: 'http', original: value, mapped: result });
    return result;
  }

  function socket(value) {
    const url = new URL(value);
    const match = /^([a-zA-Z0-9_-]{1,64})\.s\.m28n\.net$/.exec(url.hostname);
    // 原版 discovery 可能返回真实 IP、127.0.0.1:443 或 *.s.m28n.net;
    // 统一映射到当前在线世界的地图 socket,避免品牌化后主机名校验失败。
    const id = match ? match[1] : 'world-map-0';
    const mapped = new URL('/world/socket/' + encodeURIComponent(id), local);
    mapped.protocol = local.protocol === 'https:' ? 'wss:' : 'ws:';
    observe({ kind: 'socket', original: value, mapped: mapped.href });
    return mapped.href;
  }

  Object.defineProperty(window, '__worldNetworkLog', { value: log });
  Object.defineProperty(window, '__worldLocal', { value: Object.freeze({ http, socket }) });
  window.__glorrOnline = { status };
})();
