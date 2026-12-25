// glorr 在线多人版:原版客户端网络桥接 + build 52618cae 运行时补丁
// 参考同源代理服务的 local.js / bootstrap.js,使品牌化外壳与在线世界服务端完全兼容。
(() => {
  'use strict';

  const proxyParam = new URLSearchParams(location.search).get('proxy');
  const local = proxyParam ? new URL(proxyParam) : new URL('.', location.href);
  const pageOrigin = new URL(location.href).origin;
  const SAME = (u) => new URL(u, location.href).origin === pageOrigin;

  // 原版客户端在脚本执行时即读取 cp6_player_id;仅保留服务端签发的合法 token,
  // 绝不伪造游客凭据(该服务器 allowGuests=false,伪造 token 会反复重连)。
  const isValidToken = (v) => /^[0-9a-f]{64}$/.test(v || '');
  try {
    window.localStorage?.setItem('florrio_tutorial', 'complete');
    window.localStorage?.setItem('glorrio_tutorial', 'complete');
  } catch { /* 隐私模式忽略 */ }

  const runtime = window.Module;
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

  // 服务端策略(与 /world/accounts/policy 一致;启动时再异步刷新)
  window.__worldPolicy = Object.freeze({ allowGuests: false, cancelMarkConfinement: true });

  const corruptionDescriptions = Object.freeze({
    'i18n/zh_CN/petals.txt': '为了游戏的公平性，我们将不会制作该花瓣及其功能。',
    'i18n/zh_TW/petals.txt': '為了遊戲的公平性，我們將不會製作該花瓣及其功能。',
    'i18n/en_US/petals.txt': 'For game fairness, we will not implement this petal or its functionality.',
    'i18n/ja_JP/petals.txt': 'ゲームの公平性のため、この花びらとその機能は実装されません。',
    'i18n/pt_BR/petals.txt': 'Pela justiça do jogo, não implementaremos esta pétala nem sua funcionalidade.',
    'i18n/ru_RU/petals.txt': 'Ради честности игры мы не будем добавлять этот лепесток и его функциональность.',
    'i18n/vi_VN/petals.txt': 'Vì sự công bằng của trò chơi, chúng tôi sẽ không triển khai cánh hoa này và chức năng của nó.',
  });

  function encodeUtf8(text) {
    const out = [];
    for (let i = 0; i < text.length; ++i) {
      let code = text.codePointAt(i);
      if (code > 0xffff) ++i;
      if (code < 0x80) out.push(code);
      else if (code < 0x800) out.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
      else if (code < 0x10000) out.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
      else out.push(0xf0 | (code >> 18), 0x80 | ((code >> 12) & 0x3f), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
    }
    return new Uint8Array(out);
  }

  function findSubarray(haystack, needle) {
    outer: for (let i = 0; i <= haystack.length - needle.length; ++i) {
      for (let j = 0; j < needle.length; ++j) if (haystack[i + j] !== needle[j]) continue outer;
      return i;
    }
    return -1;
  }

  function patchCorruptionDescriptions() {
    if (!runtime?.HEAPU8 || !runtime?.HEAPU32) return;
    const slot = 4537632 >>> 2;
    if (runtime.HEAPU32.length > slot && runtime.HEAPU32[slot] === 16682) runtime.HEAPU32[slot] = 1863;
    const allocate = runtime.asm?.Qf;
    if (typeof allocate !== 'function') return;
    const tableStart = 4418320;
    const entryCount = 272;
    if (runtime.HEAPU8.length < tableStart + entryCount * 16) return;
    const key = encodeUtf8('Petals/corruption/Description=');
    for (let index = 0; index < entryCount; ++index) {
      const words = runtime.HEAPU32;
      const bytes = runtime.HEAPU8;
      const entry = (tableStart + index * 16) >>> 2;
      const pathPtr = words[entry];
      const pathLen = words[entry + 1];
      if (!pathPtr || pathLen === 0 || pathLen > 64 || pathPtr + pathLen > bytes.length) continue;
      let assetPath = '';
      for (let i = 0; i < pathLen; ++i) assetPath += String.fromCharCode(bytes[pathPtr + i]);
      const replacementText = corruptionDescriptions[assetPath];
      if (!replacementText) continue;
      const contentPtr = words[entry + 2];
      const contentLen = words[entry + 3];
      if (!contentPtr || !contentLen || contentPtr + contentLen > bytes.length) continue;
      const content = bytes.subarray(contentPtr, contentPtr + contentLen);
      const start = findSubarray(content, key);
      if (start < 0) continue;
      const valueStart = start + key.length;
      let valueEnd = valueStart;
      while (valueEnd < content.length && content[valueEnd] !== 10 && content[valueEnd] !== 13) ++valueEnd;
      const replacement = encodeUtf8(replacementText);
      const updated = new Uint8Array(content.length - (valueEnd - valueStart) + replacement.length);
      updated.set(content.subarray(0, valueStart), 0);
      updated.set(replacement, valueStart);
      updated.set(content.subarray(valueEnd), valueStart + replacement.length);
      const targetPtr = allocate(updated.length);
      if (!targetPtr) continue;
      runtime.HEAPU8.set(updated, targetPtr);
      runtime.HEAPU32[entry + 2] = targetPtr;
      runtime.HEAPU32[entry + 3] = updated.length;
    }
  }

  function patchMarkConfinementTooltip() {
    if (!window.__worldPolicy?.cancelMarkConfinement || !runtime?.HEAPU32) return;
    const slot = 4533772 >>> 2;
    if (runtime.HEAPU32.length > slot && runtime.HEAPU32[slot] === 16599) runtime.HEAPU32[slot] = 16310;
  }

  function syncPassiveMimics() {
    const { HEAPU8: bytes, HEAPU32: words, HEAPF32: floats } = runtime || {};
    if (!bytes || !words || !floats || !bytes[5440332] || !words[5440920 >>> 2]) return;
    const view = words[words[5440928 >>> 2] >>> 2];
    const entity = view && words[(view + 12) >>> 2];
    const player = entity && words[(entity + 68) >>> 2];
    if (!player) return;
    const extraSlots = (bytes[player + 33] >> 7) | ((bytes[player + 34] & 15) << 1);
    const rowSize = 5 + (32 - Math.clz32(extraSlots));
    const equipment = player + 52;
    const count = words[5189044 >>> 2];
    let widget = words[5189052 >>> 2];
    for (let index = 0; index < count; ++index, widget += 384) {
      if (bytes[widget] !== 93) continue;
      const slot = words[(widget + (bytes[widget + 376] === 6 ? 328 : 4)) >>> 2];
      if (slot >= rowSize || bytes[equipment + 2 * slot] !== 93) continue;
      const source = bytes[equipment + 2 * (slot === 0 ? rowSize - 1 : slot - 1)];
      if (source && source !== 80 && bytes[5716260 + 40 * source]) {
        floats[(widget + 304) >>> 2] = 1;
      }
    }
  }

  if (runtime) {
    const preRun = runtime.preRun;
    runtime.preRun = [
      ...(typeof preRun === 'function' ? [preRun] : Array.isArray(preRun) ? preRun : []),
      patchCorruptionDescriptions,
      patchMarkConfinementTooltip,
    ];
    const preMainLoop = runtime.preMainLoop;
    runtime.preMainLoop = function (...args) {
      runtime.HEAPU8[4663825] = 1;
      syncPassiveMimics();
      return preMainLoop?.apply(this, args);
    };
  }

  let attempts = 0;
  let pendingDiscovery;
  const DISCOVERY = /^\/(?:endpoint\/(?:(?:florrio|glorrio)-map-[0-9]-green|latency)\/findEach\/|server\/[a-zA-Z0-9_-]{1,64}\/?$)/;

  function http(value) {
    const url = new URL(value, location.href);
    let route;
    if (url.origin === 'https://api.n.m28.io' && DISCOVERY.test(url.pathname)) {
      route = '/world/discovery' + url.pathname.replace(/glorrio-map-/g, 'florrio-map-') + url.search;
    }
    const result = route ? new URL(route, local).href : value;
    if (route && !route.includes('/endpoint/latency/')) {
      attempts = pendingDiscovery === route ? attempts + 1 : 1;
      pendingDiscovery = route;
      if (attempts >= 2) status('在线世界连接不可用，正在重试…');
    }
    observe({ kind: 'http', original: value, mapped: result });
    return result;
  }

  function socket(value) {
    const url = new URL(value);
    let id;
    if (
      ['ws:', 'wss:'].includes(url.protocol) &&
      url.pathname === '/' && !url.search && !url.hash && !url.username && !url.password &&
      (!url.port || url.port === '443')
    ) {
      const match = /^([a-zA-Z0-9_-]{1,64})\.s\.m28n\.net$/.exec(url.hostname);
      if (match) id = match[1];
      if (url.protocol === 'ws:' && url.hostname === '127.0.0.1' && url.port === '443') id = 'world-map-0';
    }
    if (!id) {
      observe({ kind: 'socket-fallback', original: value });
      id = 'world-map-0';
    }
    const mapped = new URL('/world/socket/' + encodeURIComponent(id), local);
    if (id !== 'world-latency') {
      pendingDiscovery = undefined;
      attempts = 0;
      status('');
    }
    mapped.protocol = local.protocol === 'https:' ? 'wss:' : 'ws:';
    observe({ kind: 'socket', original: value, mapped: mapped.href });
    return mapped.href;
  }

  Object.defineProperty(window, '__worldNetworkLog', { value: log });
  Object.defineProperty(window, '__worldLocal', { value: Object.freeze({ http, socket }) });
  window.__glorrOnline = { status };

  // 对齐 bootstrap.js:先校验账号策略与 token,再加载 client.js
  function loadClient() {
    const s = document.createElement('script');
    s.src = './client.js';
    s.onerror = () => {
      document.getElementById('loading').style.display = 'none';
      document.getElementById('errorDialog').style.display = 'block';
      document.getElementById('errorDialog').textContent = 'Client could not load. Please reload to retry.';
    };
    document.body.appendChild(s);
  }

  async function start() {
    let policy = window.__worldPolicy;
    let proxied = false;
    try {
      const r = await fetch('/world/accounts/policy', { cache: 'no-store' });
      if (r.ok && (r.headers.get('content-type') || '').includes('application/json')) {
        const p = await r.json();
        if (typeof p.allowGuests === 'boolean') {
          policy = Object.freeze({ ...p });
          window.__worldPolicy = policy;
          proxied = true;
        }
      }
    } catch { /* 静态站直开时无代理,继续展示客户端界面 */ }
    if (!proxied) {
      status('当前为静态页面，无法直连在线服务器；需通过 Cloudflare Worker 同源代理访问');
    }
    const token = (() => { try { return localStorage.getItem('cp6_player_id'); } catch { return null; } })();
    if (proxied && isValidToken(token)) {
      try {
        const v = await fetch('/world/accounts/verify', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ token }),
          cache: 'no-store',
        });
        if (v.status === 401) {
          status('在线账号令牌已失效，请重新登录');
          location.replace('/register');
          return;
        }
      } catch { /* 网络波动时交由世界连接重试 */ }
    }
    if (proxied && policy && !policy.allowGuests && !isValidToken(token)) {
      // 同源 Worker 下 /register 由代理提供注册页
      location.replace('/register');
      return;
    }
    loadClient();
  }

  void start();
})();
