// glorr 在线服务器 HTTPS 代理(Cloudflare Workers 免费版)
// 部署后访问 https://<worker>.workers.dev/ 即为 glorr 在线版:
//   - 静态资源同源代理自 GitHub Pages 的 /glorr/online/
//   - /world/* 与 WebSocket 转发到在线世界服务器,并改写其校验所需的 Origin
// 对方服务端校验 Origin 且仅提供 HTTP, hence 需要本代理;请勿用于未经授权的服务。
const UPSTREAM = 'http://103.40.14.108:8490';
const UPSTREAM_HOST = '103.40.14.108:8490';
const STATIC_BASE = 'https://apple-pc.github.io/glorr/online/';
const DYNAMIC = /^\/(world|register|report-bug|rift|mobs|unique)(\/|$)/;

export default {
  async fetch(request) {
    const url = new URL(request.url);
    const path = url.pathname;

    if (DYNAMIC.test(path)) {
      const target = new URL(path + url.search, UPSTREAM);
      const headers = new Headers(request.headers);
      headers.set('Host', UPSTREAM_HOST);
      headers.set('Origin', UPSTREAM);
      headers.delete('cf-connecting-ip');
      headers.delete('x-forwarded-for');

      if (request.headers.get('Upgrade') === 'websocket') {
        const up = await fetch(target.href, { method: 'GET', headers });
        if (up.status !== 101 || !up.webSocket) {
          return new Response('WebSocket upgrade failed: ' + up.status, { status: 502 });
        }
        const pair = new WebSocketPair();
        const client = pair[0];
        const server = pair[1];
        server.accept();
        const upWs = up.webSocket;
        upWs.accept();
        // 缓冲握手期间到达的首帧,避免版本校验帧丢失
        const c2s = [];
        const s2c = [];
        let ready = false;
        server.addEventListener('message', (e) => {
          if (ready) upWs.send(e.data);
          else c2s.push(e.data);
        });
        upWs.addEventListener('message', (e) => {
          if (ready) server.send(e.data);
          else s2c.push(e.data);
        });
        upWs.addEventListener('close', () => server.close());
        server.addEventListener('close', () => upWs.close());
        ready = true;
        for (const d of c2s) upWs.send(d);
        for (const d of s2c) server.send(d);
        return new Response(null, { status: 101, webSocket: client });
      }

      const resp = await fetch(target.href, {
        method: request.method,
        headers,
        body: request.method === 'GET' || request.method === 'HEAD' ? undefined : request.body,
        redirect: 'manual',
      });
      const out = new Response(resp.body, {
        status: resp.status,
        statusText: resp.statusText,
        headers: resp.headers,
      });
      out.headers.set('Access-Control-Allow-Origin', '*');
      out.headers.set('Cache-Control', 'no-store');
      return out;
    }

    // 静态资源:从 GitHub Pages 拉取并边缘缓存
    const rel = path === '/' ? 'index.html' : path.replace(/^\/+/, '');
    const staticUrl = new URL(rel, STATIC_BASE);
    const r = await fetch(staticUrl.href, { method: request.method });
    const out = new Response(r.body, { status: r.status, statusText: r.statusText, headers: r.headers });
    out.headers.set('Cache-Control', 'public, max-age=86400');
    return out;
  },
};
