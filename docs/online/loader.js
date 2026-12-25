// glorr 原版还原客户端:并发分片加速加载器
// GitHub Pages 对 .wasm/.data 自动 gzip,单连接限速明显;将大文件按 1MB 预切片后
// 12 并发拉取,独立解压再合并,命中 Cache API 后二次打开秒开。
(() => {
  'use strict';
  const PREFIX = new URL('.', location.href).pathname;
  const MANIFEST = PREFIX + 'chunks/manifest.json';
  const CACHE_NAME = 'glorr-classic-assets-v1';
  const CONCURRENCY = 12;
  const nativeFetch = window.fetch.bind(window);
  const NativeXHR = window.XMLHttpRequest;

  const TOTAL_BYTES = { 'client.wasm': 10085026, 'world/world.data': 14204437, 'world/world.wasm': 2274061 };
  const MIME = { 'client.wasm': 'application/wasm', 'world/world.data': 'application/octet-stream', 'world/world.wasm': 'application/wasm' };
  let manifestPromise = null;
  let activeMeta = null;
  const inflight = new Map();
  const doneBytes = new Map();
  const completed = new Set();
  let loadedBytes = 0;
  let lastTick = performance.now();
  let lastBytes = 0;
  let speed = 0;

  function keyOf(rel) { return PREFIX + rel; }
  function relOf(url) {
    const p = new URL(url, location.href).pathname;
    if (!p.startsWith(PREFIX)) return null;
    const rel = p.slice(PREFIX.length);
    return Object.prototype.hasOwnProperty.call(TOTAL_BYTES, rel) ? rel : null;
  }

  function ui() {
    const box = document.getElementById('glorr-loader');
    const bar = document.getElementById('glorr-loader-bar');
    const pct = document.getElementById('glorr-loader-pct');
    const detail = document.getElementById('glorr-loader-detail');
    const speedEl = document.getElementById('glorr-loader-speed');
    return {
      show() { if (box) box.style.display = 'block'; },
      hide() { if (box) setTimeout(() => { box.style.display = 'none'; }, 600); },
      update(rel, bytes) {
        if (!box) return;
        this.show();
        const prev = doneBytes.get(rel) || 0;
        doneBytes.set(rel, bytes);
        loadedBytes += bytes - prev;
        const now = performance.now();
        if (now - lastTick > 300) {
          speed = (loadedBytes - lastBytes) / ((now - lastTick) / 1000);
          lastTick = now; lastBytes = loadedBytes;
        }
        const total = activeMeta
          ? Object.values(activeMeta).reduce((a, m) => a + m.size, 0)
          : Object.values(TOTAL_BYTES).reduce((a, b) => a + b, 0);
        const p = Math.min(100, (loadedBytes / total) * 100);
        if (bar) bar.value = p;
        if (pct) pct.textContent = p.toFixed(0) + '%';
        if (detail) detail.textContent = (bytes >= TOTAL_BYTES[rel] ? '已就绪 · ' : '加速下载 · ') + rel;
        if (speedEl) speedEl.textContent = speed > 0 ? (speed / 1048576).toFixed(1) + ' MB/s' : '—';
        if (bytes >= TOTAL_BYTES[rel]) {
          completed.add(rel);
          if (completed.size >= (activeMeta ? Object.keys(activeMeta).length : Object.keys(TOTAL_BYTES).length)) this.hide();
        }
      },
    };
  }
  const progress = ui();

  async function getManifest() {
    if (!manifestPromise) manifestPromise = nativeFetch(MANIFEST, { cache: 'no-store' }).then((r) => {
      if (!r.ok) throw new Error('manifest ' + r.status);
      return r.json();
    });
    return manifestPromise;
  }

  async function fromCache(rel) {
    if (!('caches' in window)) return null;
    try {
      const c = await caches.open(CACHE_NAME);
      const hit = await c.match(keyOf(rel));
      if (hit && hit.ok) return await hit.arrayBuffer();
    } catch { /* 隐私模式或配额不足时忽略 */ }
    return null;
  }

  async function saveCache(rel, buf) {
    if (!('caches' in window)) return;
    try {
      const c = await caches.open(CACHE_NAME);
      await c.put(keyOf(rel), new Response(buf, { headers: { 'content-type': MIME[rel] || 'application/octet-stream' } }));
    } catch { /* 忽略配额错误 */ }
  }

  async function fetchPart(path) {
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const r = await nativeFetch(PREFIX + path, { cache: 'force-cache' });
        if (!r.ok) throw new Error(path + ' -> ' + r.status);
        return new Uint8Array(await r.arrayBuffer());
      } catch (e) {
        if (attempt === 2) throw e;
      }
    }
  }

  async function downloadParallel(rel, meta) {
    const size = meta.size;
    const out = new Uint8Array(size);
    const parts = meta.parts;
    let cursor = 0;
    let received = 0;
    progress.update(rel, 0);
    async function worker() {
      while (true) {
        const idx = cursor++;
        if (idx >= parts.length) return;
        const piece = await fetchPart(parts[idx]);
        out.set(piece, idx * 1048576);
        received += piece.length;
        progress.update(rel, Math.min(received, size));
      }
    }
    const n = Math.min(CONCURRENCY, parts.length);
    await Promise.all(Array.from({ length: n }, () => worker()));
    return out.buffer;
  }

  function loadAsset(rel) {
    if (inflight.has(rel)) return inflight.get(rel);
    const p = (async () => {
      const hit = await fromCache(rel);
      if (hit && hit.byteLength === TOTAL_BYTES[rel]) {
        progress.update(rel, hit.byteLength);
        return hit;
      }
      try {
        const meta = await getManifest();
        const entry = meta[rel];
        if (!entry || entry.size !== TOTAL_BYTES[rel]) throw new Error('manifest mismatch');
        activeMeta = meta;
        const buf = await downloadParallel(rel, entry);
        await saveCache(rel, buf);
        return buf;
      } catch (e) {
        // 分片不可用时回退原始文件
        const r = await nativeFetch(keyOf(rel));
        if (!r.ok) throw e;
        return await r.arrayBuffer();
      }
    })();
    inflight.set(rel, p);
    return p;
  }

  // 拦截 fetch(用于 client.wasm / WebAssembly.instantiateStreaming)
  window.fetch = function glorrFetch(input, init) {
    let url;
    try { url = typeof input === 'string' ? input : input.url; } catch { return nativeFetch(input, init); }
    const rel = relOf(url);
    if (!rel || (init && init.method && init.method !== 'GET')) return nativeFetch(input, init);
    return loadAsset(rel).then((buf) => {
      progress.update(rel, buf.byteLength);
      return new Response(buf, {
        status: 200,
        headers: { 'content-type': MIME[rel] || 'application/octet-stream', 'content-length': String(buf.byteLength) },
      });
    }).catch(() => nativeFetch(input, init));
  };

  // 拦截 XMLHttpRequest(用于 world.js 加载 world.data 与 world.wasm)
  class FastXHR extends NativeXHR {
    open(method, url, async = true) {
      this.__rel = method === 'GET' ? relOf(url) : null;
      this.__async = async !== false;
      if (this.__rel) {
        this.__receiving = true;
        this.__type = 'arraybuffer';
        this.__state = 1;
        this.__status = 0;
        this.__response = null;
        Object.defineProperty(this, 'readyState', { get: () => this.__state, configurable: true });
        Object.defineProperty(this, 'status', { get: () => this.__status, configurable: true });
        Object.defineProperty(this, 'response', { get: () => this.__response, configurable: true });
        return;
      }
      return super.open(method, url, async);
    }
    setRequestHeader(k, v) { if (this.__receiving) return; return super.setRequestHeader(k, v); }
    get responseType() { return this.__receiving ? this.__type : super.responseType; }
    set responseType(v) { if (this.__receiving) { this.__type = v; return; } super.responseType = v; }
    send() {
      if (!this.__receiving) return super.send(...arguments);
      const rel = this.__rel;
      loadAsset(rel).then((buf) => {
        this.__status = 200;
        this.__response = this.__type === 'arraybuffer' ? buf : '';
        this.__state = 4;
        if (this.onprogress) this.onprogress({ loaded: buf.byteLength, total: buf.byteLength, lengthComputable: true });
        if (this.onreadystatechange) this.onreadystatechange();
        if (this.onload) this.onload();
        if (this.onloadend) this.onloadend();
      }).catch(() => {
        // 回退:使用原生 XHR 请求原始文件
        const x = new NativeXHR();
        x.open('GET', keyOf(rel), true);
        x.responseType = 'arraybuffer';
        Object.defineProperty(this, 'status', { get: () => x.status, configurable: true });
        Object.defineProperty(this, 'response', { get: () => x.response, configurable: true });
        x.onprogress = (e) => this.onprogress?.(e);
        x.onload = () => { this.__state = 4; this.onreadystatechange?.(); this.onload?.(); this.onloadend?.(); };
        x.onerror = (e) => this.onerror?.(e);
        x.send();
      });
    }
  }
  window.XMLHttpRequest = FastXHR;
  window.__glorrLoader = { loadAsset, progress };
})();
