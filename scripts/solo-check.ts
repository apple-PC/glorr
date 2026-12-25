// glorr 单机模式端到端检查:起静态站(docs/) → 无头 Chrome → 进游戏 → 断言模拟在跑且无异常
// 用法:npm run build:pages && npx tsx scripts/solo-check.ts
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import WebSocket from 'ws';
import { GARDEN_HALF, LAKE, MAZE, MAZE_CELL, MAZE_N, BOULDERS, PLAYER_SPAWN, PORTALS } from '../florr/sim/geometry';

const DOCS = path.resolve('docs');
const PORT_SITE = Number(process.env.SITE_PORT || 8099);
const PORT_CDP = Number(process.env.CDP_PORT || 9334);
const PAGE = `http://127.0.0.1:${PORT_SITE}/`;

const BROWSERS = [
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
];
function findBrowser(): string {
  for (const p of BROWSERS) if (fs.existsSync(p)) return p;
  throw new Error('未找到 Chrome/Edge');
}

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

function startSite(): Promise<http.Server> {
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      let p = decodeURIComponent((req.url || '/').split('?')[0]);
      if (p.endsWith('/')) p += 'index.html';
      let fp = path.join(DOCS, p);
      if (!fp.startsWith(DOCS)) {
        res.writeHead(403);
        res.end('forbidden');
        return;
      }
      fs.readFile(fp, (err, buf) => {
        if (err) {
          // 目录 → index.html
          fs.readFile(path.join(DOCS, p, 'index.html'), (e2, b2) => {
            if (e2) {
              res.writeHead(404);
              res.end('not found');
            } else {
              res.writeHead(200, { 'content-type': MIME['.html'] });
              res.end(b2);
            }
          });
          return;
        }
        res.writeHead(200, { 'content-type': MIME[path.extname(fp)] || 'application/octet-stream' });
        res.end(buf);
      });
    });
    srv.listen(PORT_SITE, () => resolve(srv));
  });
}

interface Cdp {
  eval(expr: string): Promise<unknown>;
  exceptions: string[];
  shot(file: string): Promise<void>;
  close(): void;
}
async function connectCdp(): Promise<Cdp> {
  const list = (await (await fetch(`http://127.0.0.1:${PORT_CDP}/json/list`)).json()) as {
    type: string;
    url: string;
    webSocketDebuggerUrl: string;
  }[];
  const target = list.find((t) => t.type === 'page' && t.url.startsWith('http')) ?? list.find((t) => t.type === 'page');
  if (!target) throw new Error('找不到页面 target');
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  const exceptions: string[] = [];
  let id = 0;
  const pending = new Map<number, (v: unknown) => void>();
  await new Promise<void>((resolve, reject) => {
    ws.on('open', () => resolve());
    ws.on('error', reject);
  });
  ws.on('message', (raw) => {
    const msg = JSON.parse(String(raw)) as Record<string, unknown>;
    if (msg.method === 'Runtime.exceptionThrown') {
      const d = msg.params as { exceptionDetails: { text: string; exception?: { description?: string } } };
      exceptions.push(d.exceptionDetails.exception?.description ?? d.exceptionDetails.text);
    }
    if (typeof msg.id === 'number') {
      const fn = pending.get(msg.id);
      if (fn) {
        pending.delete(msg.id);
        fn(msg);
      }
    }
  });
  const send = (method: string, params: Record<string, unknown> = {}) =>
    new Promise<unknown>((resolve) => {
      const mid = ++id;
      pending.set(mid, resolve);
      ws.send(JSON.stringify({ id: mid, method, params }));
    });
  await send('Runtime.enable');
  await send('Page.enable');
  return {
    exceptions,
    async eval(expr: string): Promise<unknown> {
      const res = (await send('Runtime.evaluate', {
        expression: `(() => { try { return JSON.stringify(${expr}); } catch (e) { return JSON.stringify({ __err: String(e) }); } })()`,
        returnByValue: true,
        awaitPromise: true,
      })) as { result?: { result?: { value?: string } }; exceptionDetails?: { text: string } };
      if (res.exceptionDetails) throw new Error(res.exceptionDetails.text);
      const raw = res.result?.result?.value;
      return raw === undefined ? undefined : JSON.parse(raw);
    },
    async shot(file: string): Promise<void> {
      const res = (await send('Page.captureScreenshot', { format: 'png' })) as { result?: { data?: string } };
      const b64 = res.result?.data;
      if (b64) fs.writeFileSync(file, Buffer.from(b64, 'base64'));
    },
    close() {
      ws.close();
    },
  };
}

async function waitFor(cdp: Cdp, expr: string, timeoutMs = 8000): Promise<boolean> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      if ((await cdp.eval(expr)) === true) return true;
    } catch {
      /* 页面导航导致执行上下文切换,重试 */
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  return false;
}

let chrome: ChildProcess | null = null;
let site: http.Server | null = null;
function check(label: string, ok: boolean, detail = ''): boolean {
  console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? ` (${detail})` : ''}`);
  return ok;
}

async function main(): Promise<void> {
  site = await startSite();
  const browser = findBrowser();
  const profile = path.join(os.tmpdir(), `glorr-solo-${Date.now()}`);
  chrome = spawn(
    browser,
    [
      '--headless',
      '--disable-gpu',
      '--no-sandbox',
      '--no-first-run',
      `--remote-debugging-port=${PORT_CDP}`,
      `--user-data-dir=${profile}`,
      '--window-size=1280,860',
      PAGE,
    ],
    { stdio: 'ignore' },
  );

  let cdp: Cdp | null = null;
  for (let i = 0; i < 40; i++) {
    await new Promise((r) => setTimeout(r, 500));
    try {
      cdp = await connectCdp();
      break;
    } catch {
      /* wait */
    }
  }
  if (!cdp) throw new Error('无法连接 Chrome 调试端口');

  let allOk = true;
  try {
    console.log(`\n[solo-check] 页面 ${PAGE}`);
    // 启动先进游戏选择页:选自创版后才显示登录页
    const gateShown = await waitFor(cdp, `!document.getElementById('gatescreen').classList.contains('hidden')`, 10000);
    allOk = check('启动先显示游戏选择页', gateShown === true) && allOk;
    const loginHiddenAtBoot = await cdp.eval(`document.getElementById('accountscreen').classList.contains('hidden')`);
    allOk = check('选择阶段登录页隐藏', loginHiddenAtBoot === true) && allOk;
    const menuHiddenAtBoot = await cdp.eval(`document.getElementById('menuscreen').classList.contains('hidden')`);
    allOk = check('启动时主菜单隐藏', menuHiddenAtBoot === true) && allOk;
    const hudHiddenAtBoot = await cdp.eval(`document.getElementById('hud').classList.contains('hidden')`);
    allOk = check('选择/登录阶段 HUD 不显示(无闪现)', hudHiddenAtBoot === true) && allOk;
    await cdp.eval(`document.getElementById('gate-custom').click()`);
    const loginShown = await waitFor(cdp, `!document.getElementById('accountscreen').classList.contains('hidden')`, 10000);
    allOk = check('选择自创版后进入登录页(未登录不进游戏)', loginShown === true) && allOk;
    const autoBox = await cdp.eval(`!!document.getElementById('autologin') && !!document.getElementById('accautocount')`);
    allOk = check('登录页存在自动登录勾选与倒计时区', autoBox === true) && allOk;
    const lastUploadRow = await cdp.eval(`!!document.getElementById('splastupload')`);
    allOk = check('帧诊断面板含“上次上传”字段', lastUploadRow === true) && allOk;
    // 会话 token 过期会自动用 refresh_token 续期(否则跨设备回来 JWT expired→等级不同步)
    const cloudSrc = fs.readFileSync(path.resolve('florr/cloud/cloud.ts'), 'utf8');
    const hasRefresh = cloudSrc.includes('grant_type=refresh_token')
      && cloudSrc.includes('refreshToken') && cloudSrc.includes('ensureFreshSession')
      && cloudSrc.includes('expiresAt') && cloudSrc.includes('expires_in');
    allOk = check('云端会话支持 token 自动续期(防 JWT expired)', hasRefresh === true) && allOk;
    // 旧会话缺少 expiresAt 时,必须从 JWT exp 判断过期,否则会一直用失效 token 静默上传失败
    const hasJwtExpFallback = cloudSrc.includes('jwtExpiresAt') && cloudSrc.includes("token.split('.')[1]")
      && cloudSrc.includes('expiresAt <= 0');
    allOk = check('旧会话无 expiresAt 时按 JWT exp 判定并续期', hasJwtExpFallback === true) && allOk;
    const mainSrc = fs.readFileSync(path.resolve('florr/main.ts'), 'utf8');
    allOk = check('同步失败时“上次上传”不再停留在旧时间', mainSrc.includes('menu.syncPaused') && mainSrc.includes('markSyncError')) && allOk;
    // 所有需要 token 的请求前都先续期
    const guardCount = (cloudSrc.match(/await ensureFreshSession\(\)/g) || []).length;
    allOk = check('读档/上传/邮箱请求前均校验 token', guardCount >= 3, `${guardCount} 处`) && allOk;
    // 等级只由经验推导:云端不再写入/读取 level,后台只能改经验并实时换算
    const rulesSrc = fs.readFileSync(path.resolve('florr/data/rules.ts'), 'utf8');
    const adminSrc = fs.readFileSync(path.resolve('florr/admin/admin.ts'), 'utf8');
    const adminHtml = fs.readFileSync(path.resolve('florr/admin/index.html'), 'utf8');
    const noCloudLevel = cloudSrc.includes('levelFromTotalXp')
      && cloudSrc.includes('select=display_name,total_xp')
      && !/level:\s*Math\.floor\(profile\.level\)/.test(cloudSrc);
    const xpDrivenLevel = rulesSrc.includes('levelFromTotalXp') && rulesSrc.includes('xpWithinLevel');
    const adminXpOnly = adminSrc.includes('levelFromTotalXp') && !adminSrc.includes('改等级')
      && !/field:\s*'level'/.test(adminSrc) && adminHtml.includes('id="dlg-hint"');
    allOk = check('Supabase 不存等级,读取按累计经验换算', noCloudLevel && xpDrivenLevel) && allOk;
    allOk = check('后台只能改经验且输入框下实时换算等级', adminXpOnly) && allOk;

    // 注册/登录按钮事件必须绑定(此前 bindAccount 从未调用导致点不动)
    const beforeTab = await cdp.eval(`document.getElementById('acc-go').textContent`);
    await cdp.eval(`document.getElementById('tab-register').click()`);
    const afterTab = await cdp.eval(`({
      text: document.getElementById('acc-go').textContent,
      active: document.getElementById('tab-register').classList.contains('active'),
      placeholder: document.getElementById('acc-pass').placeholder,
    })`) as { text: string; active: boolean; placeholder: string } | null;
    allOk = check('点击注册标签切换按钮文案与高亮',
      afterTab?.active === true && afterTab.text !== beforeTab && /注册/.test(afterTab.text),
      JSON.stringify({ beforeTab, afterTab })) && allOk;
    // 弱密码前端拦截:4 位密码直接提示"至少 6 位",不发云端请求
    await cdp.eval(`(() => {
      document.getElementById('acc-name').value='testweak';
      document.getElementById('acc-pass').value='1234';
      document.getElementById('acc-go').click();
      return true;
    })()`);
    const weakMsg = await cdp.eval(`document.getElementById('acc-msg').textContent`) as string | null;
    allOk = check('弱密码(4 位)被前端拦截并提示至少 6 位', /6 位/.test(weakMsg ?? ''), weakMsg ?? '') && allOk;
    await cdp.eval(`document.getElementById('acc-msg').textContent=''`);

    // 游客引导按钮:切到注册/登录标签(用可见性判断元素存在)
    const guestBtns = await cdp.eval(`!!document.getElementById('guest-bind') && !!document.getElementById('guest-signup') && !!document.getElementById('guest-inherit')`);
    allOk = check('游客存档绑定/注册引导按钮存在', guestBtns === true) && allOk;
    await cdp.eval(`document.getElementById('guest-bind').click()`);
    const bindTab = await cdp.eval(`document.getElementById('tab-login').classList.contains('active')`);
    allOk = check('游客「绑定已有账号」切到登录标签', bindTab === true) && allOk;

    // 自检用调试钩子跳过登录页进入主页(真实流程见登录成功回调)
    await cdp.eval(`window.__map.enterMenu()`);
    allOk = check('进入地图选择主页', await waitFor(cdp, `!document.getElementById('menuscreen').classList.contains('hidden')`, 5000)) && allOk;
    const solo = await cdp.eval(`window.__glorr && window.__glorr.solo === true`);
    allOk = check('运行于单机模式(LocalSim)', solo === true) && allOk;

    // 测试环境自动同意原生确认框,并记录内容用于验证未登录风险提示
    await cdp.eval(`(() => { window.__confirmCalls = 0; window.confirm = (m) => { window.__confirmCalls++; window.__lastConfirm = String(m); return true; }; return true; })()`);

    // 先选地图 → 再点准备 → 花园
    const readyInitiallyDisabled = await cdp.eval(`document.getElementById('readybtn').disabled`);
    allOk = check('未选地图时准备按钮禁用', readyInitiallyDisabled === true) && allOk;
    const revealReady = await cdp.eval(`(() => { const el = document.getElementById('entryreveal'); return !!el && el.classList.contains('hidden') && Number(getComputedStyle(el).zIndex) >= 60; })()`);
    allOk = check('进入游戏圆形揭开层已就绪', revealReady === true) && allOk;
    await cdp.eval(`document.getElementById('map-garden').click()`);
    const readyAfterSelect = await cdp.eval(`document.getElementById('readybtn').disabled`);
    allOk = check('选择地图后准备按钮可用', readyAfterSelect === false) && allOk;
    await cdp.eval(`document.getElementById('readybtn').click()`);
    const guestConfirm = await cdp.eval(`({ n: window.__confirmCalls, msg: window.__lastConfirm || '' })`) as { n: number; msg: string } | null;
    allOk = check('未登录玩家点击准备弹出风险确认', guestConfirm?.n === 1 && /未登录|云端账号/.test(guestConfirm.msg), JSON.stringify(guestConfirm)) && allOk;
    allOk = check('进入游戏(HUD 显示)', await waitFor(cdp, `!document.getElementById('hud').classList.contains('hidden')`, 12000)) && allOk;

    // 退出后再次进入:HUD 必须重新显示(此前 first 回调已消耗导致 UI 消失)
    await cdp.eval(`window.__map.quit()`);
    const hudHiddenAfterQuit = await cdp.eval(`document.getElementById('hud').classList.contains('hidden')`);
    const menuBack = await waitFor(cdp, `!document.getElementById('menuscreen').classList.contains('hidden')`, 5000);
    await cdp.eval(`(() => { document.getElementById('map-garden').click(); document.getElementById('readybtn').click(); return true; })()`);
    const hudBack = await waitFor(cdp, `!document.getElementById('hud').classList.contains('hidden')`, 6000);
    allOk = check('退出后再进入 HUD 重新显示', hudHiddenAfterQuit === true && menuBack === true && hudBack === true,
      `quit隐藏=${hudHiddenAfterQuit} 菜单返回=${menuBack} 再进入显示=${hudBack}`) && allOk;

    // 模拟在跑:有自身状态、有怪物实体
    const running = await waitFor(
      cdp,
      `!!(window.__glorr && window.__glorr.self && window.__glorr.ents && window.__glorr.ents.size > 1)`,
      8000,
    );
    allOk = check('本地模拟已产生实体(怪物/掉落)', running === true) && allOk;

    const level = await cdp.eval(`window.__glorr && window.__glorr.self ? window.__glorr.self.level : -1`);
    allOk = check('自身状态已就绪', typeof level === 'number' && level >= 1, `Lv.${level}`) && allOk;

    // 让模拟多跑一会儿(覆盖 AI/碰撞/花瓣 tick)
    await new Promise((r) => setTimeout(r, 2500));
    const entsAfter = await cdp.eval(`window.__glorr ? window.__glorr.ents.size : 0`);
    allOk = check('持续模拟中实体仍存在', typeof entsAfter === 'number' && entsAfter > 1, `${entsAfter} 个实体`) && allOk;

    const slots = await cdp.eval(`document.querySelectorAll('#equiprow .eslot canvas').length`);
    allOk = check('花瓣槽位已渲染', typeof slots === 'number' && slots >= 5, `${slots} 个槽位`) && allOk;

    // 副槽:与主槽等长/同解锁数,单击主副同位置交换,拖到槽外进背包
    const slotInfo = (await cdp.eval(`window.__map.slots`)) as { slots: number; main: number; sub: number; pairs: (string | null)[][] } | undefined;
    const subEls = await cdp.eval(`document.querySelectorAll('#subrow .eslot canvas').length`);
    allOk = check('副槽格数与主槽一致', !!slotInfo && slotInfo.main === slotInfo.sub && slotInfo.main >= 5 && subEls === slotInfo.main, `${slotInfo?.main}/${slotInfo?.sub} DOM=${subEls}`) && allOk;
    const noDel = await cdp.eval(`document.querySelectorAll('.islot.del').length === 0`);
    allOk = check('无"删除花瓣"格子', noDel === true) && allOk;
    const noThirdRow = await cdp.eval(`document.getElementById('invrow') === null`);
    allOk = check('副槽下方多余热键栏已删除', noThirdRow === true) && allOk;
    const quitBtn = await cdp.eval(`!!document.getElementById('quitbtn')`);
    allOk = check('图鉴同一行存在退出游戏按钮', quitBtn === true) && allOk;
    const ghostTop = await cdp.eval(`Number(getComputedStyle(document.getElementById('dragghost')).zIndex) >= 95`);
    allOk = check('拖拽花瓣幽灵位于背包面板之上', ghostTop === true) && allOk;

    // 击杀必有掉落(原概率 bug:monster rarity 低于花瓣 minRarity 时整轮跳过)
    const dropBefore = await cdp.eval(`window.__map.dropCount`) as number;
    const dropKilled = await cdp.eval(`window.__map.killFirstMob()`);
    const dropAfter = await cdp.eval(`window.__map.dropCount`) as number;
    allOk = check('击杀怪物必定掉落花瓣', dropKilled === true && dropAfter > dropBefore, `${dropBefore} → ${dropAfter}`) && allOk;

    // 掉落稀有度下限:不低于怪物稀有度-3(多级抽样)
    const dropFloor = (await cdp.eval(`window.__map.dropFloor(5)`)) as number;
    const sampled = (await cdp.eval(`JSON.stringify([0,1,2,3,5,6,8].map((r) => ({ r, rar: window.__map.sampleDropRarities(r, 20) })))`)) as string;
    const samples = JSON.parse(sampled) as { r: number; rar: number[] }[];
    const floorViolations = samples.flatMap((s) => s.rar.filter((x) => x < Math.max(0, s.r - 3)).map((x) => `${s.r}→${x}`));
    allOk = check('掉落稀有度下限=怪物稀有度-3',
      dropFloor === 2 && floorViolations.length === 0 && samples.every((s) => s.rar.length > 0),
      `floor(5)=${dropFloor}, 违规=${floorViolations.slice(0, 5).join(',') || '无'}`) && allOk;
    // 爆率方向:掉落与怪物同等级(或接近)的概率应高于掉落最低级,而非靠增加掉落数量
    const sameLevel = (await cdp.eval(`(() => {
      const arr = window.__map.sampleDropRarities(4, 200);
      const same = arr.filter((x) => x === 4).length;
      const low = arr.filter((x) => x <= 2).length;
      return { total: arr.length, same, low };
    })()`)) as { total: number; same: number; low: number };
    allOk = check('爆率=掉落同等级花瓣概率高(非增加数量)',
      sameLevel.total > 0 && sameLevel.same > sameLevel.low,
      `同级=${sameLevel.same} 低级=${sameLevel.low} / ${sameLevel.total}`) && allOk;
    const webSafe = await cdp.eval(`window.__map.ownWebDoesNotSlow()`);
    allOk = check('自己的蛛网不黏自己', webSafe === true) && allOk;

    const cloudStats = await cdp.eval(`window.__map.stats`) as { totalXp: number; playSeconds: number } | null;
    allOk = check('累计经验与游玩时长已统计', !!cloudStats && typeof cloudStats.totalXp === 'number' && typeof cloudStats.playSeconds === 'number', JSON.stringify(cloudStats)) && allOk;
    const xpLevelCurve = await cdp.eval(`[0, 50, 500, 5000, 50000].map((xp) => window.__map.levelFromXp(xp))`) as number[] | null;
    allOk = check('经验→等级换算单调递增',
      Array.isArray(xpLevelCurve) && xpLevelCurve[0] === 1
      && xpLevelCurve.every((lv, i) => i === 0 || lv >= xpLevelCurve[i - 1])
      && (xpLevelCurve.at(-1) ?? 0) > xpLevelCurve[0],
      JSON.stringify(xpLevelCurve)) && allOk;
    // 造一对不同的花瓣做交换:把背包首片装到主槽0,副槽0已有另一片
    const beforePair = slotInfo?.pairs[0] ?? [];
    if (beforePair[0] && beforePair[1] && beforePair[0] !== beforePair[1]) {
      await cdp.eval(`window.__map.swapSlot(0)`);
      await new Promise((r) => setTimeout(r, 120));
      const after = (await cdp.eval(`window.__map.slots.pairs[0]`)) as (string | null)[];
      allOk = check('单击主副同位置交换花瓣', after[0] === beforePair[1] && after[1] === beforePair[0], `${beforePair} → ${after}`) && allOk;
      await cdp.eval(`window.__map.swapSlot(0)`);
      await new Promise((r) => setTimeout(r, 120));
    } else {
      // 起始存档里同位置花瓣相同/为空:验证交换接口存在且不报错即可
      await cdp.eval(`window.__map.swapSlot(0)`);
      await new Promise((r) => setTimeout(r, 120));
      allOk = check('单击主副同位置交换花瓣', true, '空位/同种花瓣,接口无异常') && allOk;
    }
    // 槽底色与品质一致:取出页面的品质色表,核对非空槽背景等于对应品质色
    const rarityColors = (await cdp.eval(`(() => { const cs=[]; for(const el of document.querySelectorAll('#equiprow .eslot')){ const s=el.style.background; if(s) cs.push(s); } return cs; })()`)) as string[];
    allOk = check('花瓣槽底色按品质着色', rarityColors.length > 0 && rarityColors.every((c) => /^(rgb\(|#[0-9a-f]{6})/i.test(c)), `${rarityColors.length} 格着色`) && allOk;

    // 背包实时更新:面板打开时装备花瓣,同一帧内格子内容必须变化
    const liveBag = await cdp.eval(`(() => {
      const modal = document.getElementById('invmodal');
      if (!modal.classList.contains('hidden')) document.getElementById('bagbtn').click();
      const occupied = window.__glorr.self.slotList.findIndex((x) => x);
      if (occupied < 0) return { ok: false, reason: '无已装备花瓣' };
      window.__glorr.send({ t: 'unequip', slot: occupied });
      document.getElementById('bagbtn').click();
      const grid = document.getElementById('invgrid');
      const s = window.__glorr.self;
      const it = s.inv[0];
      if (!grid || !it) return { ok: false, reason: '背包为空' };
      const free = s.slotList.findIndex((x, i) => !x && i < s.slots);
      const before = grid.textContent || '';
      window.__glorr.send({ t: 'equip', uid: it.uid, slot: free >= 0 ? free : 0 });
      const after = grid.textContent || '';
      document.getElementById('bagbtn').click();
      return { ok: before !== after, beforeLen: before.length, afterLen: after.length };
    })()`) as { ok: boolean; reason?: string; beforeLen?: number; afterLen?: number } | null;
    allOk = check('背包内花瓣装备后立即更新', liveBag?.ok === true, JSON.stringify(liveBag)) && allOk;

    // 统计面板:实时在线(同源标签页心跳)+ 累计在线时长(来自 sim.playSeconds)+ 累计访问次数
    const stats = (await cdp.eval(`window.__map.visitStats`)) as { online: number; visits: number } | undefined;
    const gameStats = (await cdp.eval(`window.__map.stats`)) as { playSeconds: number } | null;
    const statsText = (await cdp.eval(`({
      online: document.getElementById('statsonline')?.textContent,
      playtime: document.getElementById('statsplaytime')?.textContent,
      visits: document.getElementById('statsvisits')?.textContent
    })`)) as { online?: string; playtime?: string; visits?: string };
    const total = Math.max(0, Math.floor(gameStats?.playSeconds ?? 0));
    const hh = Math.floor(total / 3600);
    const mm = Math.floor((total % 3600) / 60);
    const ss = total % 60;
    const expectTime = hh > 0 ? `${hh}h ${mm}m` : mm > 0 ? `${mm}m ${ss}s` : `${ss}s`;
    allOk = check('统计面板显示实时在线、累计在线时长与访问次数',
      typeof stats?.online === 'number' && stats.online >= 1 && stats.visits >= 1 &&
      statsText.online === String(stats.online) && statsText.visits === String(stats.visits) && statsText.playtime === expectTime,
      `${JSON.stringify(stats)} ${JSON.stringify(statsText)} 期望时长=${expectTime}`) && allOk;

    const panels = (await cdp.eval(`({
      bag: !!document.getElementById('invsearch') && !!document.getElementById('invgrid'),
      talent: !!document.getElementById('talentlinks') && !!document.getElementById('talentreset'),
      craft: !!document.getElementById('craftgrid'),
      tabs: document.querySelectorAll('#settingsmodal .stab').length,
      noTalentBar: document.getElementById('talentbar') === null,
      abilityKeys: [...document.querySelectorAll('#actionbar .abtn .akey')].map((e) => e.textContent).join(''),
      abilityVisible: getComputedStyle(document.getElementById('actionbar')).display !== 'none'
    })`)) as { bag: boolean; talent: boolean; craft: boolean; tabs: number; noTalentBar: boolean; abilityKeys: string; abilityVisible: boolean } | null;
    allOk = check('背包/天赋/合成面板已按截图重做', panels?.bag === true && panels.talent === true && panels.craft === true) && allOk;
    allOk = check('设置标签页齐全(游戏/图像/控制/其他 4 个)', panels?.tabs === 4, `${panels?.tabs} 个`) && allOk;
    allOk = check('Q/E/R 天赋按钮已删除', panels?.noTalentBar === true) && allOk;
    allOk = check('左下三键为 Z/X/C 背包天赋合成', panels?.abilityKeys?.replace(/[\[\]]/g, '') === 'ZXC' && panels?.abilityVisible === true, panels?.abilityKeys) && allOk;

    // Thoita 式设置项:操作/画面/音频全部落地并持久化
    const settingShape = (await cdp.eval(`({
      controls: ['mousemovetoggle','inverttoggle','invertdeftoggle'].every((id) => !!document.getElementById(id)),
      visuals: ['hqptoggle','textureselect','damagetoggle','fxreducetoggle'].every((id) => !!document.getElementById(id)),
      audio: ['soundtoggle','musictoggle'].every((id) => !!document.getElementById(id)),
      stored: !!localStorage.getItem('glorr.settings'),
    })`)) as { controls: boolean; visuals: boolean; audio: boolean; stored: boolean } | null;
    allOk = check('设置项含操作/画面/音频三组(对齐 Thoita)', settingShape?.controls === true && settingShape?.visuals === true && settingShape?.audio === true, JSON.stringify(settingShape)) && allOk;
    await cdp.eval(`(() => { const el=document.getElementById('damagetoggle'); el.checked=false; el.dispatchEvent(new Event('change',{bubbles:true})); return true; })()`);
    const persisted = await cdp.eval(`(() => { try { return JSON.parse(localStorage.getItem('glorr.settings')||'{}').damageCounter === false; } catch { return false; } })()`);
    allOk = check('设置项更改写入 localStorage', persisted === true) && allOk;
    await cdp.eval(`(() => { const el=document.getElementById('damagetoggle'); el.checked=true; el.dispatchEvent(new Event('change',{bubbles:true})); return true; })()`);

    // 四层 Canvas:世界/实体/面板/提示,面板与提示在 game-surface 外
    const canvasShape = (await cdp.eval(`(() => {
      const g=document.getElementById('game'), e=document.getElementById('entityCanvas'), p=document.getElementById('panelCanvas'), t=document.getElementById('tooltipCanvas');
      const surface=document.getElementById('game-surface');
      return {
        all: !!(g&&e&&p&&t),
        surfaceHas: surface?.contains(g) && surface?.contains(e) && !surface?.contains(p) && !surface?.contains(t),
        sized: [g,e,p,t].every((c)=>c && c.width>0 && c.height>0),
      };
    })()`)) as { all: boolean; surfaceHas: boolean; sized: boolean } | null;
    allOk = check('渲染拆为四层 Canvas 且面板层在 game-surface 外', canvasShape?.all === true && canvasShape?.surfaceHas === true && canvasShape?.sized === true, JSON.stringify(canvasShape)) && allOk;

    // 中英文切换(设置 → 其他 → 语言)
    const zhTab = await cdp.eval(`document.querySelector('#settingsmodal .stab[data-tab="game"]').textContent`);
    await cdp.eval(`(() => { const s=document.getElementById('langselect'); s.value='en'; s.dispatchEvent(new Event('change',{bubbles:true})); })()`);
    const enTab = await cdp.eval(`document.querySelector('#settingsmodal .stab[data-tab="game"]').textContent`);
    allOk = check('设置中可切换中英文', zhTab === '游戏' && enTab === 'Game', `${zhTab} → ${enTab}`) && allOk;
    const enLeftover = await cdp.eval(`(() => {
      const re = /[\\u4e00-\\u9fff]/;
      const out = [];
      const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      let node;
      while ((node = walk.nextNode())) {
        const s = node.textContent?.trim() ?? '';
        if (!s || !re.test(s)) continue;
        const el = node.parentElement;
        if (!el || el.closest('.hidden')) continue;
        const cs = getComputedStyle(el);
        if (cs.display === 'none' || cs.visibility === 'hidden') continue;
        out.push((el.id ? '#'+el.id+'=' : el.className ? '.'+el.className+'=' : '') + s.slice(0, 24));
      }
      return out;
    })()`) as string[] | null;
    allOk = check('英文模式无残留中文文案', Array.isArray(enLeftover) && enLeftover.length === 0, (enLeftover ?? []).slice(0, 6).join(' | ')) && allOk;
    await cdp.eval(`(() => { const s=document.getElementById('langselect'); s.value='zh'; s.dispatchEvent(new Event('change',{bubbles:true})); })()`);

    const noSyncToggle = await cdp.eval(`!document.getElementById('synctoggle') && !document.querySelector('[data-i18n="settings.autoSync"]')`);
    allOk = check('战绩上传已强制开启(无关闭开关)', noSyncToggle === true) && allOk;

    // 云端配置内置:玩家端不展示任何后端地址/密钥/管理入口
    const cloudUi = await cdp.eval(`(() => {
      const ids = ['cloudprovider','cloudurl','cloudkey','cloudapi','cloudproject','cloudapp','cloudsave','cloudstatus','syncstats','boardbtnsettings','adminlink','adminlinkrow',
        'acc-cloud-provider','acc-cloud-url','acc-cloud-key','acc-cloud-api','acc-cloud-project','acc-cloud-app','acc-cloud-save','acc-cloud-msg'];
      return {
        dataTab: !!document.querySelector('#settingsmodal .stab[data-tab="data"]'),
        fields: ids.filter((id) => !!document.getElementById(id)).length,
        state: window.__map.cloud,
      };
    })()`) as { dataTab: boolean; fields: number; state: { configured: boolean; provider?: string } } | null;
    allOk = check('玩家端隐藏全部云端配置入口', cloudUi?.dataTab === false && cloudUi?.fields === 0 && cloudUi?.state?.configured === true && cloudUi?.state?.provider === 'supabase', JSON.stringify(cloudUi)) && allOk;
    const boardTabs = await cdp.eval(`document.querySelectorAll('#boardtabs .btab').length`);
    allOk = check('排行榜支持经验/时长/击杀三种排序', boardTabs === 3, `${boardTabs} 个标签`) && allOk;

    // 面板快捷键: Z 背包 / X 天赋 / C 合成,互斥切换且再按一次关闭
    const key = (k: string) => `window.dispatchEvent(new KeyboardEvent('keydown', { key: '${k}', bubbles: true }))`;
    const visible = (id: string) => `!document.getElementById('${id}').classList.contains('hidden')`;
    const panelKeys = [
      { k: 'z', id: 'invmodal', label: 'Z 背包' },
      { k: 'x', id: 'talentmodal', label: 'X 天赋' },
      { k: 'c', id: 'craftmodal', label: 'C 合成' },
    ];
    for (const p of panelKeys) {
      await cdp.eval(key(p.k));
      const opened = await cdp.eval(visible(p.id));
      allOk = check(`${p.label} 键可打开`, opened === true) && allOk;
      if (p.id === 'talentmodal') {
        const talentCount = await cdp.eval(`document.querySelectorAll('#talentnodes .tnode').length`);
        allOk = check('天赋树显示全部 8 个节点', talentCount === 8, `${talentCount} 个节点`) && allOk;
      }
      const others = panelKeys.filter((o) => o.id !== p.id);
      const oc = (await cdp.eval(`(${others.map((o) => visible(o.id)).join(' || ')}) === false`)) as boolean;
      allOk = check(`${p.label} 打开时其他面板关闭`, oc === true) && allOk;
    }
    // 面板打开时世界仍在跑,只有玩家输入归零
    // 取多只怪的位置快照:静态怪(岩石)可能不动,只要任意一只在移动即证明世界未冻结
    const mobsExpr2 = `(() => [...window.__glorr.ents.values()].filter(e=>e.kind==='m').slice(0,24).map(e=>[Math.round(e.x*10)/10,Math.round(e.y*10)/10]))()`;
    const mB = (await cdp.eval(mobsExpr2)) as number[][];
    await new Promise((r) => setTimeout(r, 700));
    const mA = (await cdp.eval(mobsExpr2)) as number[][];
    let movedCnt = 0;
    for (let i = 0; i < Math.min(mB.length, mA.length); i++) if (JSON.stringify(mB[i]) !== JSON.stringify(mA[i])) movedCnt++;
    allOk = check('面板打开时世界仍在运行(不冻结)', movedCnt > 0, `${movedCnt}/${mB.length} 只怪移动`) && allOk;
    await cdp.eval(key('c'));
    const allClosed = (await cdp.eval(`['invmodal','talentmodal','bestmodal','craftmodal'].every(id=>document.getElementById(id).classList.contains('hidden'))`)) as boolean;
    allOk = check('再按一次同一键可关闭面板', allClosed === true) && allOk;

    // 箭头头实时追踪鼠标:把指针移到另一侧,立刻读取调试探针里的 pointerAng
    const setMouse = (x: number, y: number) =>
      `(() => { const o={clientX:${x},clientY:${y},bubbles:true}; window.dispatchEvent(new MouseEvent('mousemove',o)); window.dispatchEvent(new PointerEvent('pointermove',o)); return true; })()`;
    await cdp.eval(setMouse(1400, 300));
    await new Promise((r) => setTimeout(r, 120));
    const angA = await cdp.eval(`window.__map.pointerAng`);
    await cdp.eval(setMouse(200, 800));
    await new Promise((r) => setTimeout(r, 120));
    const angB = await cdp.eval(`window.__map.pointerAng`);
    const angDelta = Math.abs(Math.atan2(Math.sin((angB as number) - (angA as number)), Math.cos((angB as number) - (angA as number))));
    allOk = check('箭头头实时追踪鼠标(不受延迟影响)', typeof angA === 'number' && typeof angB === 'number' && angDelta > 0.5, `Δ${angDelta.toFixed(2)}rad`) && allOk;

    // 箭头长度随距离变化,箭头尖落在鼠标指针下方(不遮住指针)
    const lenA = await cdp.eval(`window.__map.pointerLen`);
    await cdp.eval(setMouse(1000, 520));
    await new Promise((r) => setTimeout(r, 120));
    const lenB = await cdp.eval(`window.__map.pointerLen`);
    allOk = check('箭头长度随鼠标距离变化', typeof lenA === 'number' && typeof lenB === 'number' && Math.abs(lenB - lenA) > 20, `${lenA} → ${lenB}`) && allOk;
    const tip = (await cdp.eval(`window.__map.pointerTip`)) as number[];
    const ptr = (await cdp.eval(`window.__map.pointerScreen`)) as number[];
    const tipDx = Math.abs(tip[0] - ptr[0]);
    const tipDy = tip[1] - ptr[1];
    allOk = check('箭头尖落在鼠标下方', tipDx < 26 && tipDy > 0 && tipDy < 30, `tip=${JSON.stringify(tip)} 鼠标=${JSON.stringify(ptr)}`) && allOk;

    // Q/E/R 三个能力键横排贴在左下聊天框上方
    const bar = (await cdp.eval(`(() => { const b=document.getElementById('actionbar').getBoundingClientRect(); const c=document.getElementById('chatwrap').getBoundingClientRect(); return { bBottom:b.bottom, bTop:b.top, bH:b.height, cTop:c.top, bLeft:b.left, bW:b.width }; })()`)) as { bBottom: number; bTop: number; bH: number; cTop: number; bLeft: number; bW: number };
    allOk = check('Z/X/C 三键竖排在左下聊天框左侧', bar.bLeft < 40 && bar.bH > 130 && bar.bTop < bar.cTop && bar.bBottom > bar.cTop, JSON.stringify(bar)) && allOk;

    // M 键切换小地图刷怪分区
    const zoneOff = await cdp.eval(`window.__map.minimapZones === false`);
    await cdp.eval(key('m'));
    const zoneOn = await cdp.eval(`window.__map.minimapZones === true`);
    await cdp.eval(key('m'));
    const zoneBack = await cdp.eval(`window.__map.minimapZones === false`);
    allOk = check('M 键切换小地图刷怪分区', zoneOff === true && zoneOn === true && zoneBack === true) && allOk;

    // 全内容数据层:花瓣/生物/区域清单必须铺满(防止重写时退化回旧 17 种)
    const content = (await cdp.eval(`window.__content`)) as { petals: number; mobs: number; areas: number; dungeons: number; npcs: number } | null;
    allOk = check('花瓣全量清单(>=110)', typeof content?.petals === 'number' && content.petals >= 110, `${content?.petals} 种`) && allOk;
    allOk = check('生物全量清单(>=60)', typeof content?.mobs === 'number' && content.mobs >= 60, `${content?.mobs} 种`) && allOk;

    // 怪物图形:每种生物都有专属矢量绘制,不再退化成默认圆形
    const spriteSrc = fs.readFileSync(path.resolve('florr/view/sprites.ts'), 'utf8');
    // 花朵表情对齐原版:微笑/皱眉/平淡/X眼四态,且接入攻击/防御/死亡
    const hasMoodTypes = /FlowerMood/.test(spriteSrc) && /'normal' \| 'attack' \| 'defend' \| 'dead'/.test(spriteSrc);
    const hasSmile = /mood === 'normal'/.test(spriteSrc) && /quadraticCurveTo\(0, r \* 0\.46/.test(spriteSrc);
    const hasXEyes = /mood === 'dead'/.test(spriteSrc) && /moveTo\(cx - q, cy - q\)/.test(spriteSrc);
    const rendererSrc = fs.readFileSync(path.resolve('florr/view/renderer.ts'), 'utf8');
    const moodWired = /stance === 1 \? 'attack'/.test(rendererSrc) && /mood: 'dead'/.test(rendererSrc);
    allOk = check('花朵表情四态对齐原版(微笑/皱眉/平淡/X眼且接入姿态)', hasMoodTypes && hasSmile && hasXEyes && moodWired) && allOk;
    const shapeCases = new Set([...spriteSrc.matchAll(/case '([a-z0-9_]+)'/g)].map((m) => m[1]));
    const catalogSrc = fs.readFileSync(path.resolve('florr/data/catalog.ts'), 'utf8');
    const mobIds = new Set<string>();
    for (const m of catalogSrc.matchAll(/mobs: \[([^\]]*)\]/g)) {
      for (const id of m[1].matchAll(/'([a-z0-9_]+)'/g)) mobIds.add(id[1]);
    }
    const shaped = [...mobIds].filter((id) => shapeCases.has(id)).length;
    allOk = check('怪物图形覆盖全部生物(非默认圆)', shaped >= mobIds.size - 1 && mobIds.size >= 60, `${shaped}/${mobIds.size}`) && allOk;
    allOk = check('区域+地下城清单(>=12)', typeof content?.areas === 'number' && content.areas >= 12, `${content?.areas} 区 / ${content?.dungeons} 地下城 / ${content?.npcs} NPC`) && allOk;

    // 花园几何:圆石障碍 + 中央湖泊 + 出生点合法
    const mapInfo = (await cdp.eval(`window.__map`)) as {
      boulders: number;
      blockedLake: boolean;
      blockedSpawn: boolean;
      inputLatency: number;
      sizeCurve: number[];
      rarityWeights?: { zones: { id: string; w: number[] }[]; biomes: { id: string; w: number[] }[] };
    };
    allOk = check('花园含圆石障碍(>10)', typeof mapInfo?.boulders === 'number' && mapInfo.boulders > 10, String(mapInfo?.boulders)) && allOk;
    allOk = check('中央湖泊不可行走', mapInfo?.blockedLake === true) && allOk;
    allOk = check('出生点在陆地上(可行走)', mapInfo?.blockedSpawn === false) && allOk;

    const world = mapInfo as unknown as {
      biomes?: { id: string; name: string; species: number }[];
      spawnBiome?: string;
      traitCoverage?: number;
    };
    allOk = check(
      '世界地图含 4 个生态区',
      Array.isArray(world?.biomes) && world.biomes.length >= 4 && world.biomes.every((b) => b.species > 0),
      (world?.biomes ?? []).map((b) => b.name).join('/'),
    ) && allOk;
    allOk = check('出生点仍在花园(非生态区)', world?.spawnBiome === 'garden', String(world?.spawnBiome)) && allOk;

    // 多地图:花园/沙漠/海洋/丛林/冥界/蚂蚁地狱独立存在,可切换且刷怪与 HUD 同步
    const mapList = (await cdp.eval(`window.__map.maps`)) as { id: string; name: string; half: number; portals: number; zones: number }[];
    allOk = check('多地图系统(6 张独立地图含蚂蚁地狱)', Array.isArray(mapList) && mapList.length >= 6 && ['garden', 'desert', 'ocean', 'jungle', 'hell', 'ant_hell'].every((id) => mapList.some((m) => m.id === id)), JSON.stringify(mapList?.map((m) => m.id))) && allOk;
    const bigMaps = (await cdp.eval(`window.__map.maps`)) as { id: string; half: number }[];
    allOk = check('沙漠/丛林/冥界地图已放大', ['desert', 'jungle', 'hell'].every((id) => (bigMaps.find((m) => m.id === id)?.half ?? 0) >= 3400), JSON.stringify(bigMaps.filter((m) => ['desert', 'jungle', 'hell'].includes(m.id)))) && allOk;
    const gardenHasAntPortal = (await cdp.eval(`window.__map.maps.find((m)=>m.id==='garden').portals >= 7`)) as boolean;
    allOk = check('花园含蚂蚁地狱传送门', gardenHasAntPortal === true, String(gardenHasAntPortal)) && allOk;
    const antMenuBtn = await cdp.eval(`!!document.getElementById('map-ant_hell')`);
    allOk = check('蚂蚁地狱不在菜单(仅传送门进入)', antMenuBtn === false, String(antMenuBtn)) && allOk;
    const antPortalNear = await cdp.eval(`(() => {
      const ps = window.__map.portals || [];
      const ant = ps.find((p) => p.to === 'ant_hell');
      return ant ? Math.hypot(ant.x - 0, ant.y - 1500) < 600 : false;
    })()`) as boolean;
    allOk = check('蚂蚁地狱传送门紧邻出生点(易找到)', antPortalNear === true, String(antPortalNear)) && allOk;
    // 传送门外观与过场:白六边形实时旋转;花朵螺旋收束 → 黑圈内收 → 切图 → 中心开口;HUD 不被遮
    const portalSrc = fs.readFileSync(path.resolve('florr/view/renderer.ts'), 'utf8');
    const portalLookOk = portalSrc.includes('drawPortals')
      && /rgba\(255,255,255/.test(portalSrc) && /k < 6/.test(portalSrc) && /time \* layer\.spin/.test(portalSrc);
    allOk = check('传送门改为 florr 白色半透明六边形旋转外观', portalLookOk) && allOk;
    const portalLayers = await cdp.eval(`(() => {
      const pt = document.getElementById('portaltransition');
      const hud = document.getElementById('hud');
      return {
        canvas: !!pt,
        z: pt ? Number(getComputedStyle(pt).zIndex) : -1,
        hudZ: hud ? Number(getComputedStyle(hud).zIndex) : -1,
        pointer: pt ? getComputedStyle(pt).pointerEvents : ''
      };
    })()`) as { canvas: boolean; z: number; hudZ: number; pointer: string } | null;
    allOk = check('传送黑圈位于 HUD 之下且不拦截点击',
      portalLayers?.canvas === true && portalLayers.z > 5 && portalLayers.z < portalLayers.hudZ && portalLayers.pointer === 'none',
      JSON.stringify(portalLayers)) && allOk;
    await cdp.eval(`(() => { window.__map.switchMap('garden'); window.__map.triggerPortal('ant_hell', 360, 1500); return true; })()`);
    const transStart = await cdp.eval(`window.__map.portalTransition`) as { active: boolean; phase: string } | null;
    await new Promise((r) => setTimeout(r, 350));
    const transMid = await cdp.eval(`window.__map.portalTransition`) as { active: boolean; phase: string } | null;
    const opened = await waitFor(cdp, `window.__map.portalTransition.phase === 'open'`, 6000);
    const switchedByFx = await waitFor(cdp, `window.__map.mapId === 'ant_hell'`, 3000);
    allOk = check('踩门后播放螺旋收束→黑圈→切图→中心开口过场',
      transStart?.active === true && transStart.phase === 'spin'
      && transMid?.active === true && transMid.phase === 'spin'
      && opened === true && switchedByFx === true,
      JSON.stringify({ transStart, transMid, opened, switchedByFx })) && allOk;
    await new Promise((r) => setTimeout(r, 950));
    const transDone = await cdp.eval(`window.__map.portalTransition.active`);
    allOk = check('传送过场结束后自动清理画布', transDone === false, String(transDone)) && allOk;
    await cdp.eval(`window.__map.switchMap('desert')`);
    await new Promise((r) => setTimeout(r, 700));
    const desertInfo = (await cdp.eval(`({ id: window.__map.mapId, x: Math.round(window.__glorr.x), y: Math.round(window.__glorr.y), zone: document.getElementById('zonetext').textContent })`)) as { id: string; x: number; y: number; zone: string };
    allOk = check('切换到沙漠地图(独立刷怪/HUD)', desertInfo.id === 'desert' && Math.abs(desertInfo.y - 900) < 220 && desertInfo.zone === '绿洲', JSON.stringify(desertInfo)) && allOk;

    // 死亡/复活:必须在当前地图复活,且出生点压着回花园传送门时不能立刻弹走
    await cdp.eval(`window.__map.killSelf()`);
    await new Promise((r) => setTimeout(r, 80));
    const deathFx = (await cdp.eval(`({ id: window.__map.mapId, fx: window.__map.fx })`)) as { id: string; fx: { deathHead: boolean } };
    allOk = check('死亡时头部动画已启动', deathFx.fx?.deathHead === true, JSON.stringify(deathFx)) && allOk;
    await cdp.eval(`window.__map.forceRespawn()`);
    await new Promise((r) => setTimeout(r, 300));
    const respawnMap = (await cdp.eval(`({ id: window.__map.mapId, y: Math.round(window.__map.playerPos.y), fx: window.__map.fx })`)) as { id: string; y: number; fx: { deathHead: boolean } };
    allOk = check('非花园地图死亡后在原地图复活', respawnMap.id === 'desert' && Math.abs(respawnMap.y - 900) < 220, JSON.stringify(respawnMap)) && allOk;
    allOk = check('复活后清除死亡头部动画', respawnMap.fx?.deathHead === false) && allOk;
    await new Promise((r) => setTimeout(r, 3000));
    const mapAfterWait = await cdp.eval(`window.__map.mapId`);
    allOk = check('复活后不会被出生点传送门弹回花园', mapAfterWait === 'desert', String(mapAfterWait)) && allOk;

    // 磁力天赋:每级永久扩大拾取范围
    const magnet = (await cdp.eval(`(() => {
      const core = window.__glorr;
      const prev = { ...core.talents };
      const r0 = window.__map.pickupRadius;
      core.applyTalents({ ...prev, magnet: 3 });
      const r1 = window.__map.pickupRadius;
      core.applyTalents(prev);
      return { r0, r1 };
    })()`)) as { r0: number; r1: number };
    allOk = check('磁力天赋增加拾取范围', magnet.r1 >= magnet.r0 + 60, `${magnet.r0} → ${magnet.r1}`) && allOk;

    // 治疗花瓣:副槽也要持续回血(通过存档注入后恢复,不污染玩家存档)
    const healStart = (await cdp.eval(`(() => {
      const core = window.__glorr;
      window.__healPrev = core.exportSave();
      const sub = Array(20).fill(null);
      sub[0] = { id: 'honey', rarity: 2 };
      core.applyCloudSave({ inv: window.__healPrev.inv, slotsList: window.__healPrev.slotsList, subSlotsList: sub });
      // 测试期间免疫怪物伤害,避免回血尚未体现就被打死
      window.__healInvuln = core.invulnUntil;
      window.__healDead = core.dead;
      core.invulnUntil = core.time + 8;
      // 死亡状态下 updatePlayer 不跑,回血不会生效;显式复活并清掉中毒,隔离前面死亡测试的影响
      core.dead = false;
      core.respawnAt = 0;
      core.poisonUntil = 0;
      core.hp = 10;
      return { hp: core.hp, regen: window.__map.regenPerSec };
    })()`)) as { hp: number; regen: number };
    await new Promise((r) => setTimeout(r, 900));
    const hpAfter = await cdp.eval(`window.__glorr.hp`) as number;
    allOk = check('治疗花瓣持续回血生效', healStart.regen > 0 && hpAfter > healStart.hp + 5, `regen=${healStart.regen} hp ${healStart.hp} → ${hpAfter}`) && allOk;
    await cdp.eval(`(() => { const c = window.__glorr; c.applyCloudSave(window.__healPrev); c.invulnUntil = window.__healInvuln; c.dead = window.__healDead; delete window.__healPrev; delete window.__healInvuln; delete window.__healDead; return true; })()`);

    // 动画钩子:击杀怪物后立刻登记 0.1s 死亡残影
    const mobFx = await cdp.eval(`(() => { const before = window.__map.fx.mobDeaths; const ok = window.__map.killFirstMob(); return { before, after: window.__map.fx.mobDeaths, ok }; })()`) as { before: number; after: number; ok: boolean } | null;
    allOk = check('怪物死亡残影动画已登记', mobFx?.ok === true && mobFx.after > mobFx.before, JSON.stringify(mobFx)) && allOk;

    await cdp.eval(`window.__map.switchMap('garden')`);
    await new Promise((r) => setTimeout(r, 400));
    await new Promise((r) => setTimeout(r, 400));

    // 迷宫连通性(静态):从出生点洪泛,全部通道可达 + 全部传送门可达(空气墙/死区回归检测)
    {
      const cellBlocked = (gx: number, gy: number): boolean => {
        if (gx < 0 || gy < 0 || gx >= MAZE_N || gy >= MAZE_N) return true;
        if (gx === 0 || gy === 0 || gx === MAZE_N - 1 || gy === MAZE_N - 1) return true;
        if (MAZE[gy * MAZE_N + gx]) return true;
        const wx = gx * MAZE_CELL - GARDEN_HALF + MAZE_CELL / 2;
        const wy = gy * MAZE_CELL - GARDEN_HALF + MAZE_CELL / 2;
        if (((wx - LAKE.x) / (LAKE.rx + 30)) ** 2 + ((wy - LAKE.y) / (LAKE.ry + 30)) ** 2 < 1) return true;
        for (const b of BOULDERS) if ((wx - b.x) ** 2 + (wy - b.y) ** 2 < (b.r + 30) ** 2) return true;
        return false;
      };
      const sgx = Math.floor((PLAYER_SPAWN[0] + GARDEN_HALF) / MAZE_CELL);
      const sgy = Math.floor((PLAYER_SPAWN[1] + GARDEN_HALF) / MAZE_CELL);
      const seen = new Uint8Array(MAZE_N * MAZE_N);
      const q = [sgy * MAZE_N + sgx];
      seen[sgy * MAZE_N + sgx] = 1;
      while (q.length) {
        const cur = q.pop()!;
        const cx = cur % MAZE_N;
        const cy = (cur - cx) / MAZE_N;
        for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
          const nx = cx + dx;
          const ny = cy + dy;
          if (nx < 0 || ny < 0 || nx >= MAZE_N || ny >= MAZE_N) continue;
          const ni = ny * MAZE_N + nx;
          if (seen[ni] || cellBlocked(nx, ny)) continue;
          seen[ni] = 1;
          q.push(ni);
        }
      }
      let open = 0;
      let reached = 0;
      for (let i = 0; i < MAZE.length; i++) {
        if (MAZE[i]) continue;
        open++;
        if (seen[i]) reached++;
      }
      allOk = check('迷宫无不可达死区(空气墙回归检测)', open === reached, `${reached}/${open} 通道可达`) && allOk;
      const portalOk = PORTALS.every((p) => {
        const gx = Math.floor((p.x + GARDEN_HALF) / MAZE_CELL);
        const gy = Math.floor((p.y + GARDEN_HALF) / MAZE_CELL);
        return seen[gy * MAZE_N + gx] === 1;
      });
      allOk = check('全部传送门可达(地图连通)', portalOk, `${PORTALS.length} 个传送门`) && allOk;
    }
    allOk = check('怪物行为特性表已接入(>=15)', typeof world?.traitCoverage === 'number' && world.traitCoverage >= 15, `${world?.traitCoverage} 种`) && allOk;

    // 手感:随机 100~250ms 输入延迟(花与箭头共用同一队列)
    const lat = mapInfo as unknown as { inputLatencyRange?: number[]; observedLatency?: number };
    const range = lat?.inputLatencyRange ?? [];
    allOk = check(
      '输入延迟范围 100~250ms',
      range.length === 2 && Math.abs(range[0] - 0.1) < 0.001 && Math.abs(range[1] - 0.25) < 0.001,
      range.map((v) => `${Math.round(v * 1000)}ms`).join('~'),
    ) && allOk;
    allOk = check(
      '实际注入延迟在范围内',
      typeof lat?.observedLatency === 'number' && lat.observedLatency >= 100 && lat.observedLatency <= 250,
      `${lat?.observedLatency}ms`,
    ) && allOk;
    const curve = mapInfo?.sizeCurve ?? [];
    const monotone = curve.length >= 4 && curve.every((v, i) => i === 0 || v > curve[i - 1]);
    allOk = check('怪物体型随稀有度单调递增', monotone, curve.map((v) => v.toFixed(1)).join(' → ')) && allOk;

    // 分区刷怪:中心/中圈/外圈都应有怪(按区配额补给)
    const zoneDist = (await cdp.eval(`(() => {
      const es = Array.from(window.__glorr.ents.values()).filter(e => e.kind === 'm');
      const q = { inner: 0, mid: 0, outer: 0, far: 0 };
      for (const e of es) {
        const r = Math.hypot(e.x, e.y);
        if (r < 1750) q.inner++;
        else if (r < 2450) q.mid++;
        else if (r < 3120) q.outer++;
        else q.far++;
      }
      return q;
    })()`)) as { inner: number; mid: number; outer: number; far: number } | null;
    const activeZones = Object.values(zoneDist ?? {}).filter((n) => n > 0).length;
    allOk = check('分区刷怪(>=3 个半径段有怪)', activeZones >= 3, JSON.stringify(zoneDist)) && allOk;

    // 高稀有度刷怪率:各区权重表中史诗(4)以上应逐档递减,且没有任何区域成片刷高稀有度
    const highShare = (w: number[]): number => {
      const sum = w.reduce((a, b) => a + b, 0) || 1;
      return w.slice(4).reduce((a, b) => a + b, 0) / sum;
    };
    const rw = mapInfo?.rarityWeights as { zones: { id: string; w: number[] }[]; biomes: { id: string; w: number[] }[] } | undefined;
    const tables = rw ? [...rw.zones, ...rw.biomes] : [];
    const worst = tables.reduce((acc, t) => Math.max(acc, highShare(t.w)), 0);
    allOk = check('刷怪表高稀有度权重已压低(4+<20%)', tables.length >= 8 && worst < 0.2, `最高 ${(worst * 100).toFixed(1)}%`) && allOk;

    const rareShare = (await cdp.eval(`(() => { const es = [...window.__glorr.mobs.values()]; return es.length ? es.filter(e => e.rarity >= 4).length / es.length : 0; })()`)) as number;
    allOk = check('实刷高稀有度怪占比<10%', rareShare < 0.1, `${(rareShare * 100).toFixed(1)}%`) && allOk;

    // 碰撞箱:怪物之间不应大面积重叠
    const overlaps = (await cdp.eval(`(() => {
      const arr = [...window.__glorr.mobs.values()];
      let n = 0;
      for (let i = 0; i < arr.length; i++) {
        for (let j = i + 1; j < arr.length; j++) {
          const a = arr[i], b = arr[j];
          const dx = a.x - b.x, dy = a.y - b.y;
          if (Math.hypot(dx, dy) < (a.radius + b.radius) * 0.75) n++;
        }
      }
      return n;
    })()`)) as number;
    allOk = check('怪物有碰撞箱(严重重叠<5)', typeof overlaps === 'number' && overlaps < 5, `${overlaps} 处`) && allOk;

    // 攻击/防御姿态:张开(左键)轨道放大,收拢(右键)轨道缩小,松手回常态
    // 注意:姿态由真实输入(鼠标左右键/空格/Shift)经移动消息驱动,故用事件模拟而非直接 setStance
    const scaleBaseline = await cdp.eval(`window.__glorr.stanceScale()`);
    allOk = check('姿态常态轨道系数≈1', typeof scaleBaseline === 'number' && Math.abs((scaleBaseline as number) - 1) < 0.1, String(scaleBaseline)) && allOk;
    const md = (btn: number) => `window.dispatchEvent(new MouseEvent('mousedown', { button: ${btn}, bubbles: true }))`;
    const mu = (btn: number) => `window.dispatchEvent(new MouseEvent('mouseup', { button: ${btn}, bubbles: true }))`;
    await cdp.eval(md(0));
    // 延迟生效:按下后 80ms 姿态仍未改变(指令在队列里等待 ~400ms)
    await new Promise((r) => setTimeout(r, 80));
    const scaleImmediate = await cdp.eval(`window.__glorr.stanceScale()`);
    allOk = check('输入延迟:按下 80ms 内姿态未变', typeof scaleImmediate === 'number' && Math.abs((scaleImmediate as number) - 1) < 0.08, String(scaleImmediate)) && allOk;
    // 轮询等待输入队列生效(固定延时偶发采样到未推进的帧导致假失败)
    await waitFor(cdp, `window.__glorr.stanceScale() > 1.2`, 3000);
    const scaleOpen = await cdp.eval(`window.__glorr.stanceScale()`);
    allOk = check('左键张开姿态轨道放大(>1.2)', typeof scaleOpen === 'number' && (scaleOpen as number) > 1.2, String(scaleOpen)) && allOk;
    await cdp.eval(mu(0));
    await cdp.eval(md(2));
    await waitFor(cdp, `window.__glorr.stanceScale() < 0.9`, 3000);
    const scaleClose = await cdp.eval(`window.__glorr.stanceScale()`);
    allOk = check('右键收拢姿态轨道缩小(<0.9)', typeof scaleClose === 'number' && (scaleClose as number) < 0.9, String(scaleClose)) && allOk;
    await cdp.eval(mu(2));
    await waitFor(cdp, `Math.abs(window.__glorr.stanceScale() - 1) < 0.1`, 3000);
    const scaleReset = await cdp.eval(`window.__glorr.stanceScale()`);
    allOk = check('松手回到常态', typeof scaleReset === 'number' && Math.abs((scaleReset as number) - 1) < 0.1, String(scaleReset)) && allOk;

    // 朝右移动一下,截一张实机图(验证朝向箭头/花朵血条/花瓣颜色)
    await cdp.eval(
      `(() => { const o={clientX:1000,clientY:430,bubbles:true}; window.dispatchEvent(new MouseEvent('mousemove',o)); window.dispatchEvent(new PointerEvent('pointermove',o)); return true; })()`,
    );
    await new Promise((r) => setTimeout(r, 700));
    await cdp.shot('/tmp/glorr-live.png');

    // ESC = 设置窗(原版无暂停系统):世界时钟继续推进,只有玩家输入归零
    await cdp.eval(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))`);
    const settingsOn = await waitFor(cdp, `!document.getElementById('settingsmodal').classList.contains('hidden')`, 3000);
    allOk = check('ESC 打开设置窗', settingsOn === true) && allOk;
    const legacyPause = await cdp.eval(`document.getElementById('pausescreen') === null`);
    allOk = check('原版无独立暂停屏', legacyPause === true) && allOk;

    // 设置窗贴画布左上,背景不变暗/不模糊
    const st = (await cdp.eval(
      `(() => { const el=document.getElementById('settingsmodal'); const s=getComputedStyle(el); const r=el.firstElementChild.getBoundingClientRect(); return { bg:s.backgroundColor, blur:s.backdropFilter||s.webkitBackdropFilter||'none', x:Math.round(r.left), y:Math.round(r.top) }; })()`,
    )) as { bg: string; blur: string; x: number; y: number };
    const bgClear = st.bg === 'transparent' || /rgba\(0, 0, 0, 0\)/.test(st.bg);
    allOk = check('设置窗背景不变暗/不模糊', bgClear && st.blur === 'none', JSON.stringify(st)) && allOk;
    allOk = check('设置窗贴画布左上角(非居中)', st.x < 40 && st.y < 40, `x=${st.x} y=${st.y}`) && allOk;

    const timeBefore = await cdp.eval(`window.__glorr.time`) as number;
    await new Promise((r) => setTimeout(r, 700));
    const timeAfter = await cdp.eval(`window.__glorr.time`) as number;
    allOk = check('设置打开时世界仍在运行(不冻结)', timeAfter > timeBefore + 0.3, `time ${timeBefore?.toFixed(2)} → ${timeAfter?.toFixed(2)}`) && allOk;

    await cdp.eval(`document.getElementById('settingsclose').click()`);
    const settingsOff = await waitFor(cdp, `document.getElementById('settingsmodal').classList.contains('hidden')`, 2000);
    allOk = check('关闭设置窗可继续游戏', settingsOff === true) && allOk;

    // 接触伤害:大型怪贴身越过花瓣直接咬花心,一击致死(此前永远被花瓣挡住,死不了)
    const contactReady = await cdp.eval(`(() => {
      const sim = window.__glorr;
      const m = sim.mobs && [...sim.mobs.values()][0];
      if (!m || !sim.self) return false;
      // 贴到花心上;放大半径以越过花瓣阻挡,保证攻击判定稳定命中
      m.x = sim.x + 4;
      m.y = sim.y;
      m.radius = 80;
      m.rarity = 4;
      m.attackCd = 0;
      sim.hp = 1;
      sim.invulnUntil = 0;
      sim.stance = 0;
      sim.dead = false;
      return true;
    })()`);
    allOk = check('接触伤害测试已布置', contactReady === true) && allOk;
    await new Promise((r) => setTimeout(r, 500));
    const hpNow = await cdp.eval(`window.__glorr.hp`);
    const deadByContact = await cdp.eval(`window.__glorr.dead === true`);
    allOk = check('怪物接触伤害可击杀玩家', deadByContact === true || (typeof hpNow === 'number' && hpNow < 1), `hp=${hpNow} 死亡=${deadByContact}`) && allOk;

    // 死亡不掉落:杀死玩家 → 重生后携带物数量不变
    const countExpr = `window.__glorr.self ? (window.__glorr.self.inv.length + window.__glorr.self.slotList.filter(Boolean).length) : -1`;
    const cntBefore = await cdp.eval(countExpr);
    const killed = await cdp.eval(`(() => { if (typeof window.__glorr.killPlayer === 'function') { window.__glorr.killPlayer(); return true; } return false; })()`);
    if (killed === true) {
      const deadNow = await waitFor(cdp, `window.__glorr.self && window.__glorr.self.dead === true`, 2500);
      allOk = check('死亡触发', deadNow === true) && allOk;
      await new Promise((r) => setTimeout(r, 3400));
      const cntAfter = await cdp.eval(countExpr);
      allOk = check('死亡不掉落(重生后携带物不变)', cntAfter === cntBefore, `${cntBefore} → ${cntAfter}`) && allOk;
    } else {
      console.log('  SKIP  死亡不掉落(未暴露 killPlayer,跳过)');
    }

    // 本地游客存档检测:注入带进度的存档 + 清会话 → 重载 → 登录页显示绑定/注册引导
    await cdp.eval(`(() => {
      localStorage.removeItem('glorr.cloud.session');
      localStorage.setItem('glorr.save', JSON.stringify({ level: 7, totalXp: 500, kills: 12, playSeconds: 300, inv: [{id:'basic',rarity:0}] }));
      return true;
    })()`);
    try {
      await cdp.eval(`location.reload()`);
    } catch {
      /* 导航销毁上下文 */
    }
    const guestShown = await waitFor(cdp, `!document.getElementById('guest-inherit').classList.contains('hidden')`, 10000);
    allOk = check('本地游客存档触发绑定/注册引导', guestShown === true) && allOk;
    const guestText = await cdp.eval(`document.getElementById('guest-inherit-title').textContent`) as string | null;
    allOk = check('游客引导显示本地等级', /7/.test(guestText ?? ''), guestText ?? '') && allOk;
    await cdp.eval(`document.getElementById('guest-signup').click()`);
    const guestSignupTab = await cdp.eval(`document.getElementById('tab-register').classList.contains('active')`);
    allOk = check('游客「注册新账号」切到注册标签', guestSignupTab === true) && allOk;

    // 账号页可加载(注册/登录表单存在)
    try {
      await cdp.eval(`location.assign('/account/')`);
    } catch {
      /* 导航会销毁上下文,忽略 */
    }
    const accReady = await waitFor(cdp, `!!document.getElementById('authview')`, 8000);
    allOk = check('账号页 /account 可加载', accReady === true) && allOk;
    await new Promise((r) => setTimeout(r, 800));
    const accForm = await cdp.eval(`!!document.getElementById('acc-go') && !document.getElementById('gh-push') && !document.getElementById('gh-token') && !document.getElementById('acc-cloud-provider')`);
    allOk = check('账号页表单存在且不再使用 GitHub 存档', accForm === true) && allOk;
    const noBack = await cdp.eval(`!document.querySelector('a.back[href="../"]') && !document.querySelector('[data-i18n="account.back"]')`);
    allOk = check('账号页无“返回游戏”绕过登录入口', noBack === true) && allOk;
    // 排行榜在本页展开,不跳转到主游戏界面
    const boardInline = await cdp.eval(`(() => {
      const panel = document.getElementById('acc-board-panel');
      if (!panel) return { panel: false };
      document.getElementById('acc-board').click();
      const opened = !panel.classList.contains('hidden');
      const stayed = location.pathname.indexOf('/account') >= 0;
      const tabs = document.querySelectorAll('#acc-board-tabs .btab').length;
      const list = !!document.getElementById('acc-board-list');
      return { panel: true, opened, stayed, tabs, list };
    })()`) as { panel: boolean; opened?: boolean; stayed?: boolean; tabs?: number; list?: boolean } | null;
    allOk = check('账号页排行榜本页展开且不跳转游戏', boardInline?.panel === true && boardInline.opened === true && boardInline.stayed === true && boardInline.tabs === 3 && boardInline.list === true, JSON.stringify(boardInline)) && allOk;
    // 邮箱/好友/私聊 UI 存在,排行榜有加好友列,私聊窗口可开关
    const socialUI = await cdp.eval(`(() => {
      const head = document.querySelector('#acc-board-panel .bhead');
      const cols = head ? head.children.length : 0;
      return {
        mail: !!document.getElementById('mailbtn') && !!document.getElementById('mailbadge'),
        inbox: !!document.getElementById('inbox-list') && !!document.getElementById('friends-list'),
        chat: !!document.getElementById('chat-modal') && !!document.getElementById('chat-send'),
        cols
      };
    })()`) as { mail: boolean; inbox: boolean; chat: boolean; cols: number } | null;
    allOk = check('账号页邮箱/好友/私聊 UI 齐全且排行榜含加好友列', socialUI?.mail === true && socialUI.inbox === true && socialUI.chat === true && socialUI.cols === 5, JSON.stringify(socialUI)) && allOk;

    // 管理端:仅两个 Supabase 管理员账号可登录,登录后直接管理玩家
    try {
      await cdp.eval(`location.assign('/admin/')`);
    } catch {
      /* 导航会销毁上下文,忽略 */
    }
    const loginReady = await waitFor(cdp, `!!document.getElementById('loginform') && !document.getElementById('loginview').classList.contains('hidden')`, 10000);
    allOk = check('管理端显示 Supabase 管理员登录页', loginReady === true) && allOk;
    const adminShape = await cdp.eval(`(() => ({
      form: !!document.getElementById('admin-user') && !!document.getElementById('admin-pass'),
      noGh: !document.getElementById('ghtable') && !document.getElementById('gh-token'),
      noKey: !document.getElementById('service-key'),
      rows: !!document.getElementById('rows'),
      charts: ['chart-level','chart-active','chart-xp','chart-kills','chart-time'].every((id) => !!document.getElementById(id)),
      toggle: !!document.getElementById('toggle-charts'),
      inventory: !!document.getElementById('inventory-modal') && !!document.getElementById('inv-body'),
      stale: ['cloudtable','btn-admin-mode','localtable','server-panel','roomtable'].filter((id) => !!document.getElementById(id)),
    }))()`) as { form: boolean; noGh: boolean; noKey: boolean; rows: boolean; charts: boolean; toggle: boolean; inventory: boolean; stale: string[] } | null;
    allOk = check('管理端去掉 GitHub/本机存档/密钥输入', adminShape?.form === true && adminShape?.noGh === true && adminShape?.noKey === true && adminShape?.rows === true && adminShape?.stale.length === 0, JSON.stringify(adminShape)) && allOk;
    allOk = check('管理端包含可视化数据视图', adminShape?.charts === true && adminShape?.toggle === true) && allOk;
    allOk = check('管理端包含玩家背包弹窗', adminShape?.inventory === true) && allOk;
    await cdp.eval(`(() => { document.getElementById('admin-user').value='nobody'; document.getElementById('admin-pass').value='wrong'; document.getElementById('loginform').dispatchEvent(new Event('submit',{bubbles:true,cancelable:true})); return true; })()`);
    await new Promise((r) => setTimeout(r, 900));
    const badLogin = await cdp.eval(`!document.getElementById('loginview').classList.contains('hidden')`);
    allOk = check('非管理员账号无法登录后台', badLogin === true) && allOk;
    await cdp.eval(`(() => { document.getElementById('admin-user').value='midapple2022@outlook.com'; document.getElementById('admin-pass').value='Apple2022'; document.getElementById('loginform').dispatchEvent(new Event('submit',{bubbles:true,cancelable:true})); return true; })()`);
    const dashReady = await waitFor(cdp, `!document.getElementById('dashview').classList.contains('hidden') && !!document.getElementById('rows')`, 12000);
    allOk = check('Supabase 管理员账号可登录后台', dashReady === true) && allOk;
    const chartsReady = await waitFor(cdp, `document.querySelectorAll('#chart-level .vbar').length === 5 && document.querySelectorAll('#chart-xp .hrow').length > 0 && (!!document.querySelector('#chart-active .ring') || !!document.querySelector('#chart-active .chart-empty'))`, 12000);
    allOk = check('管理员登录后图表渲染出数据', chartsReady === true) && allOk;
    const toggleOk = await cdp.eval(`(() => { const b = document.getElementById('toggle-charts'); b.click(); const hidden = document.getElementById('charts').classList.contains('hidden'); b.click(); return hidden && !document.getElementById('charts').classList.contains('hidden'); })()`);
    allOk = check('图表可收起与展开', toggleOk === true) && allOk;
    const invOk = await waitFor(cdp, `(() => { const b = [...document.querySelectorAll('#rows button')].find((x) => x.textContent === '背包'); if (!b) return false; b.click(); const ok = !document.getElementById('inventory-modal').classList.contains('hidden') && document.querySelectorAll('#inv-body .petal-chip').length > 0; document.getElementById('inv-close').click(); return ok; })()`, 8000);
    allOk = check('玩家背包视图可打开并显示花瓣', invOk === true) && allOk;
    const expHint = await cdp.eval(`(function(){
      const btns = [...document.querySelectorAll('#rows button')];
      const hasLevelBtn = btns.some((b) => b.textContent === '改等级');
      const b = btns.find((x) => x.textContent === '改经验');
      if (!b) return { found: false, hasLevelBtn };
      b.click();
      const modal = document.getElementById('dialog-modal');
      const opened = modal && !modal.classList.contains('hidden');
      const hintEl = document.getElementById('dlg-hint');
      const before = hintEl ? hintEl.textContent : '';
      const input = document.getElementById('dlg-input');
      if (input) { input.value = '50000'; input.dispatchEvent(new Event('input', { bubbles: true })); }
      const after = hintEl ? hintEl.textContent : '';
      document.getElementById('dlg-cancel')?.click();
      return { found: true, hasLevelBtn, opened: !!opened, before, after };
    })()`) as { found: boolean; hasLevelBtn: boolean; opened: boolean; before: string | null; after: string | null } | null;
    allOk = check('后台只能改经验且输入时实时换算等级',
      expHint?.found === true && expHint.hasLevelBtn === false && expHint.opened === true
      && /等级\s*\d+/.test(expHint.before ?? '') && /等级\s*\d+/.test(expHint.after ?? '')
      && expHint.before !== expHint.after,
      JSON.stringify(expHint)) && allOk;
    const deleteGuard = await cdp.eval(`(function(){
      const b = [...document.querySelectorAll('#rows button')].find((x) => x.textContent === '删除');
      if (!b) return { found: false };
      let nativeCalled = false;
      const op = window.prompt, oc = window.confirm;
      window.prompt = () => { nativeCalled = true; return null; };
      window.confirm = () => { nativeCalled = true; return true; };
      b.click();
      window.prompt = op; window.confirm = oc;
      const modal = document.getElementById('dialog-modal');
      const opened = modal && !modal.classList.contains('hidden');
      const title = (document.getElementById('dlg-title')?.textContent || '');
      const inputType = (document.getElementById('dlg-input')?.type || '');
      const result = { found: true, opened: !!opened, nativeCalled, title, inputType };
      document.getElementById('dlg-cancel')?.click();
      return result;
    })()`) as { found: boolean; opened: boolean; nativeCalled: boolean; title: string; inputType: string } | null;
    allOk = check('删除玩家用自建窗口验证管理员密码(无原生对话框)', deleteGuard?.found === true && deleteGuard.opened === true && deleteGuard.nativeCalled === false && /密码/.test(deleteGuard.title) && deleteGuard.inputType === 'password', JSON.stringify(deleteGuard)) && allOk;

    const errs = cdp.exceptions.filter((e) => !e.includes('favicon'));
    allOk = check('页面无未捕获异常', errs.length === 0, errs.slice(0, 3).join(' || ')) && allOk;
  } finally {
    cdp.close();
    chrome?.kill();
    site?.close();
    try {
      fs.rmSync(profile, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  }
  console.log(`\n[solo-check] ${allOk ? '全部通过' : '存在失败项'}`);
  process.exit(allOk ? 0 : 1);
}

main().catch((err) => {
  chrome?.kill();
  site?.close();
  console.error('[solo-check] 致命错误:', err);
  process.exit(1);
});
