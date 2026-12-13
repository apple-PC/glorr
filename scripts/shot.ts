// 截取 glorr 游玩实机画面,用于人工核对地图/UI 画质
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import WebSocket from 'ws';

const DOCS = path.resolve('docs');
const PORT_SITE = 8123;
// 用进程相关的调试端口/配置目录,避免上一次截图进程残留占用导致挂起
const PORT_CDP = 9400 + (process.pid % 500);
const PROFILE = `/tmp/glorr-shot-profile-${process.pid}`;
const PAGE = `http://127.0.0.1:${PORT_SITE}/`;

const BROWSERS = [
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
];
function findBrowser(): string {
  for (const p of BROWSERS) if (fs.existsSync(p)) return p;
  throw new Error('未找到 Chrome/Edge');
}
const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
};
function startServer(): Promise<http.Server> {
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      const url = (req.url || '/').split('?')[0];
      let fp = path.join(DOCS, url === '/' ? 'index.html' : url);
      if (!fp.startsWith(DOCS)) fp = path.join(DOCS, 'index.html');
      fs.readFile(fp, (err, buf) => {
        if (err) {
          res.writeHead(404);
          res.end('not found');
          return;
        }
        res.writeHead(200, { 'content-type': MIME[path.extname(fp)] || 'application/octet-stream' });
        res.end(buf);
      });
    });
    srv.listen(PORT_SITE, () => resolve(srv));
  });
}
async function connectCdp(): Promise<{ eval: (e: string) => Promise<unknown>; shot: (f: string) => Promise<void>; close: () => void }> {
  const list = (await (await fetch(`http://127.0.0.1:${PORT_CDP}/json/list`)).json()) as { type: string; webSocketDebuggerUrl: string }[];
  const target = list.find((t) => t.type === 'page')!;
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  const pending = new Map<number, (m: unknown) => void>();
  let id = 0;
  await new Promise<void>((resolve, reject) => {
    ws.on('open', resolve);
    ws.on('error', reject);
  });
  ws.on('message', (raw) => {
    const msg = JSON.parse(String(raw)) as { id?: number };
    if (typeof msg.id === 'number') pending.get(msg.id)?.(msg);
  });
  const send = (method: string, params: Record<string, unknown> = {}) =>
    new Promise<unknown>((resolve) => {
      const mid = ++id;
      pending.set(mid, resolve);
      ws.send(JSON.stringify({ id: mid, method, params }));
    });
  await send('Page.enable');
  return {
    async eval(expr: string) {
      const res = (await send('Runtime.evaluate', { expression: `(() => { try { return JSON.stringify(${expr}); } catch(e){ return '[]'; } })()`, returnByValue: true })) as { result?: { result?: { value?: string } } };
      const v = res.result?.result?.value;
      return v === undefined ? undefined : JSON.parse(v);
    },
    async shot(file: string) {
      const res = (await send('Page.captureScreenshot', { format: 'png' })) as { result?: { data?: string } };
      if (res.result?.data) fs.writeFileSync(file, Buffer.from(res.result.data, 'base64'));
    },
    close() {
      ws.close();
    },
  };
}
async function waitFor(cdp: { eval: (e: string) => Promise<unknown> }, expr: string, ms = 10000): Promise<boolean> {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    try {
      if ((await cdp.eval(expr)) === true) return true;
    } catch {
      /* retry */
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  return false;
}

async function main(): Promise<void> {
  const chrome: ChildProcess = spawn(
    findBrowser(),
    [`--headless=new`, `--no-sandbox`, `--disable-gpu`, `--window-size=1280,800`, `--remote-debugging-port=${PORT_CDP}`, `--user-data-dir=${PROFILE}`, PAGE],
  );
  const srv = await startServer();
  await new Promise((r) => setTimeout(r, 1500));
  const cdp = await connectCdp();
  await waitFor(cdp, `!document.getElementById('menuscreen').classList.contains('hidden')`, 10000);
  await cdp.eval(`(() => { window.confirm = () => true; window.__map.enterMenu(); return true; })()`);
  await cdp.eval(`document.getElementById('map-garden').click()`);
  await cdp.eval(`document.getElementById('readybtn').click()`);
  await waitFor(cdp, `!document.getElementById('hud').classList.contains('hidden')`, 12000);
  await new Promise((r) => setTimeout(r, 2500));
  // 完整实机图
  await cdp.shot('/tmp/glorr_full.png');
  // 掉落卡片实机:在身旁丢两张不同品质的花瓣
  await cdp.eval(`(() => {
    const s = window.__glorr; const me = s.selfEnt(); if (!me) return false;
    s.spawnDrop('basic', 1, me.x + 70, me.y);
    s.spawnDrop('rose', 4, me.x + 70, me.y + 70);
    return true;
  })()`);
  await new Promise((r) => setTimeout(r, 400));
  await cdp.shot('/tmp/glorr_drops.png');
  // 四个面板:按实机截图逐项核对配色/布局
  const panelShot = async (open: string, close: string, file: string) => {
    await cdp.eval(open);
    await new Promise((r) => setTimeout(r, 350));
    await cdp.shot(file);
    await cdp.eval(close);
    await new Promise((r) => setTimeout(r, 200));
  };
  await panelShot(`document.getElementById('bagbtn').click()`, `document.querySelector('[data-close="invmodal"]').click()`, '/tmp/glorr_bag.png');
  await panelShot(`document.getElementById('talentbtn').click()`, `document.querySelector('[data-close="talentmodal"]').click()`, '/tmp/glorr_talents.png');
  await panelShot(`document.getElementById('craftbtn').click()`, `document.getElementById('craftclose').click()`, '/tmp/glorr_craft.png');
  await panelShot(`document.getElementById('hudsettingsbtn').click()`, `document.getElementById('settingsclose').click()`, '/tmp/glorr_settings.png');
  // ESC = 左上角设置窗(玩家俗称"暂停"),背景不变暗、世界继续运行
  await cdp.eval(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))`);
  await new Promise((r) => setTimeout(r, 350));
  await cdp.shot('/tmp/glorr_settings_esc.png');
  await cdp.eval(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))`);
  await new Promise((r) => setTimeout(r, 200));
  // 隐藏 HUD 看纯地图
  await cdp.eval(`document.getElementById('hud').style.display='none'; document.getElementById('minimap').style.display='none';`);
  await new Promise((r) => setTimeout(r, 600));
  await cdp.shot('/tmp/glorr_map.png');
  // 原生分辨率裁剪湖泊区域(轻度缩小,保留泡沫/裂纹细节)
  const lakeUrl = (await cdp.eval(`(() => {
    const src = window.__gardenCanvas; if (!src) return null;
    const c = document.createElement('canvas'); c.width = 900; c.height = 700;
    const x = c.getContext('2d');
    x.drawImage(src, 1200, 1360, 1440, 1120, 0, 0, 900, 700);
    return c.toDataURL('image/png');
  })()`)) as string | null;
  if (typeof lakeUrl === 'string' && lakeUrl.startsWith('data:image')) {
    fs.writeFileSync('/tmp/glorr_lake.png', Buffer.from(lakeUrl.split(',')[1], 'base64'));
  }
  // 世界地图总览(生态区色块/纹理是否清晰)
  const worldUrl = (await cdp.eval(`(() => {
    const src = window.__gardenCanvas; if (!src) return null;
    const c = document.createElement('canvas'); c.width = 1200; c.height = 1200;
    c.getContext('2d').drawImage(src, 0, 0, src.width, src.height, 0, 0, 1200, 1200);
    return c.toDataURL('image/png');
  })()`)) as string | null;
  if (typeof worldUrl === 'string' && worldUrl.startsWith('data:image')) {
    fs.writeFileSync('/tmp/glorr_world.png', Buffer.from(worldUrl.split(',')[1], 'base64'));
  }
  // 切换到沙漠/丛林/冥界地图,检查实地视角与区域名
  await cdp.eval(`document.getElementById('hud').style.display=''; document.getElementById('minimap').style.display='';`);
  for (const [id, file] of [['desert', 'glorr_desert'], ['jungle', 'glorr_jungle'], ['hell', 'glorr_hell']] as const) {
    await cdp.eval(`window.__map.switchMap('${id}')`);
    await new Promise((r) => setTimeout(r, 1400));
    await cdp.shot(`/tmp/${file}.png`);
  }
  await cdp.eval(`window.__map.switchMap('garden')`);
  await new Promise((r) => setTimeout(r, 800));
  // 传送门实机:白色六边形门 + 花朵螺旋收束 + 黑圈收拢/中心开口
  await cdp.eval(`(() => { window.__map.triggerPortal('ant_hell', 360, 1500); return true; })()`);
  await new Promise((r) => setTimeout(r, 260));
  await cdp.shot('/tmp/glorr_portal_spin.png');
  await new Promise((r) => setTimeout(r, 900));
  await cdp.shot('/tmp/glorr_portal_black.png');
  await waitFor(cdp, `window.__map.portalTransition.phase === 'open'`, 5000);
  await new Promise((r) => setTimeout(r, 260));
  await cdp.shot('/tmp/glorr_portal_open.png');
  await new Promise((r) => setTimeout(r, 900));
  await cdp.eval(`window.__map.switchMap('garden')`);
  // 体型分级对比:把 6 只被动怪排成不同稀有度,核对放大后的视觉表现
  await cdp.eval(`document.getElementById('hud').style.display=''; document.getElementById('minimap').style.display='';`);
  await cdp.eval(`(() => {
    const sim = window.__glorr;
    const me = sim.selfEnt();
    if (!me) return 0;
    const all = Array.from(sim.mobs.values());
    const passive = all.filter((m) => ['rock', 'ladybug', 'baby_ant', 'worker_ant'].includes(m.defId));
    const mobs = (passive.length >= 6 ? passive : all).slice(0, 6);
    const rs = [0, 1, 2, 3, 4, 5];
    for (let i = 0; i < mobs.length; i++) {
      const m = mobs[i];
      m.rarity = rs[i];
      m.radius = Math.min(24 * Math.pow(1.45, rs[i]), 210);
      m.x = me.x + (i - 2.5) * 150;
      m.y = me.y - 430;
      m.hp = m.maxHp = 999999;
      m.wanderT = 999; m.roamT = 0; m.wanderAng = 0;
    }
    return mobs.length;
  })()`);
  await new Promise((r) => setTimeout(r, 500));
  await cdp.shot('/tmp/glorr_sizes.png');
  console.log('截图已保存: /tmp/glorr_full.png , /tmp/glorr_drops.png , /tmp/glorr_bag.png , /tmp/glorr_talents.png , /tmp/glorr_craft.png , /tmp/glorr_settings.png , /tmp/glorr_settings_esc.png , /tmp/glorr_map.png , /tmp/glorr_lake.png , /tmp/glorr_world.png , /tmp/glorr_desert.png , /tmp/glorr_jungle.png , /tmp/glorr_hell.png , /tmp/glorr_portal_spin.png , /tmp/glorr_portal_black.png , /tmp/glorr_portal_open.png , /tmp/glorr_sizes.png');
  cdp.close();
  srv.close();
  chrome.kill('SIGKILL');
  try { fs.rmSync(PROFILE, { recursive: true, force: true }); } catch { /* ignore */ }
  process.exit(0);
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
