// 【装配层】只做组装:sim(唯一权威) + view(只读作画) + ui(只读 + 意图) + input
// 重写契约:本文件不含任何玩法规则;规则一律在 sim/ 与 data/。
import { INPUT_LATENCY, INPUT_LATENCY_MAX, INPUT_LATENCY_MIN, MAX_SLOTS, PLAYER, dropRarityFloor, levelFromTotalXp, mobRadius, rarityName } from '@/data/rules';
import { MOBS } from '@/data/mobs';
import { MOB_TRAITS } from '@/data/catalog';
import { getPetal, orbitRadius, rotationSpeed } from '@/data/petals';
import { TAU } from '@/sim/math';
import { BIOMES, BOULDERS, LAKE, MAPS, PLAYER_SPAWN, ZONES, biomeAt, blocked, mapData } from '@/sim/geometry';
import { getGardenCanvas } from '@/view/garden';
import { Camera } from '@/view/camera';
import { Input } from '@/input';
import { LocalSim } from '@/sim/sim';
import { Particles } from '@/view/particles';
import { Renderer } from '@/view/renderer';
import { PortalTransition } from '@/view/portalTransition';
import { Sfx } from '@/view/audio';
import { MenuBg } from '@/view/menu';
import { Ui } from '@/ui/ui';
import { applyI18n, lang, onLangChange, setLang, t } from '@/i18n';
import { cloudAuth, fetchProfile, isConfigured, loadConfig, loadSession, syncStats } from '@/cloud/cloud';
import { loadSettings, onSettingsChange, saveSettings, type Settings } from '@/settings';

// ---------------------------------------------------------------------------
// 组装
// ---------------------------------------------------------------------------
// ---------------------------------------------------------------------------
// 访问统计:本机实时在线(跨标签页心跳)+ 累计访问次数
// GitHub Pages 是纯静态站点,没有常驻后端;在线数取自同源标签页心跳。
// ---------------------------------------------------------------------------
const visitStats = (() => {
  const safeGet = (k: string): string | null => {
    try { return sessionStorage.getItem(k); } catch { return null; }
  };
  const safeSet = (k: string, v: string): void => {
    try { sessionStorage.setItem(k, v); } catch { /* 隐私模式忽略 */ }
  };
  let sid = safeGet('glorr_sid');
  if (!sid) { sid = Math.random().toString(36).slice(2, 12); safeSet('glorr_sid', sid); }
  let visits = 1;
  try {
    visits = Math.max(1, Number(localStorage.getItem('glorr_visits') || '0') + (safeGet('glorr_counted') ? 0 : 1));
    localStorage.setItem('glorr_visits', String(visits));
    safeSet('glorr_counted', '1');
  } catch { /* 存储不可用时仅显示本次 */ }
  const peers = new Map<string, number>();
  let bc: BroadcastChannel | null = null;
  try { bc = new BroadcastChannel('glorr-online'); } catch { bc = null; }
  bc?.addEventListener('message', (e: MessageEvent) => {
    const id = e.data?.id as string | undefined;
    if (id && id !== sid) peers.set(id, Date.now());
  });
  const beat = () => bc?.postMessage({ id: sid, t: Date.now() });
  beat();
  window.setInterval(() => {
    const now = Date.now();
    for (const [id, t] of peers) if (now - t > 6000) peers.delete(id);
    beat();
  }, 2000);
  return {
    get online(): number { return peers.size + 1; },
    get visits(): number { return visits; },
  };
})();

const canvas = document.getElementById('game') as HTMLCanvasElement;
const settings: Settings = loadSettings();
/** 高画质关闭时按 1 倍像素比渲染 */
let dpr = settings.hqp ? Math.min(2, window.devicePixelRatio || 1) : 1;

applyI18n();

const sim = new LocalSim();          // 唯一模拟核心
const sfx = new Sfx();
const particles = new Particles();
const camera = new Camera(window.innerWidth, window.innerHeight);
const input = new Input(canvas);
const renderer = new Renderer(canvas);
const portalTransition = new PortalTransition(
  document.getElementById('portaltransition') as HTMLCanvasElement | null,
  (to) => sim.switchMap(to),
);
const menuBg = new MenuBg(document.getElementById('menubg') as HTMLCanvasElement);
const accountBg = new MenuBg(document.getElementById('accountbg') as HTMLCanvasElement);
const gateBg = new MenuBg(document.getElementById('gatebg') as HTMLCanvasElement);

sim.onFloat = (x, y, text, color) => renderer.addFloat(x, y, text, color);

const ui = new Ui(sim, {
  onEquip: (uid, slot, row) => sim.send({ t: 'equip', uid, slot, row }),
  onUnequip: (slot, row) => sim.send({ t: 'unequip', slot, row }),
  onSwapSlot: (slot) => sim.send({ t: 'swapSlot', slot }),
  onMoveSlot: (from, to, fromRow, toRow) => sim.send({ t: 'moveSlot', from, to, fromRow, toRow }),
  onDrop: (uid) => sim.send({ t: 'drop', uid }),
  onCraft: (id, rarity) => sim.send({ t: 'craft', id, rarity }),
  onRespawn: () => sim.send({ t: 'respawn' }),
  onToggleSound: () => {
    sfx.enabled = !sfx.enabled;
    ui.setSoundLabel(sfx.enabled);
    if (sfx.enabled) sfx.ensure();
  },
  onSendChat: () => { /* 单机无聊天对象 */ },
  onLogin: (name, password) => { void authAccount(name, password, false); },
  onRegister: (name, password) => { void authAccount(name, password, true); },
  onSelectServer: () => {},
  onTalents: (levels) => sim.applyTalents(levels),
  onSyncStats: () => { void uploadStats(); },
  onOpenLeaderboard: () => { void ui.openLeaderboard(); },
});

sim.onMapChange = (_id, name) => ui.toast(t('map.enter', { name: mapName(_id, name) }));
sim.onPortalEnter = (to, x, y) => {
  sim.portalLocked = true;
  portalTransition.start(to, x, y, self.ang);
};

// ---------------------------------------------------------------------------
// 玩家设置:读档 → 应用到各子系统 → 绑定设置面板控件 → 持久化
// ---------------------------------------------------------------------------
function applySettings(s: Settings): void {
  input.mouseMovement = s.mouseMovement;
  input.invertAttack = s.invertAttack;
  input.invertDefend = s.invertDefend;
  renderer.showDamage = s.damageCounter;
  renderer.hideSpecialFx = s.hideSpecialPetalEffects;
  renderer.smoothTextures = s.entityTextureQuality !== '256';
  sfx.setMusic(s.music);
  const nextDpr = s.hqp ? Math.min(2, window.devicePixelRatio || 1) : 1;
  if (nextDpr !== dpr) { dpr = nextDpr; resize(); }
  const moveSelect = document.getElementById('moveselect') as HTMLSelectElement | null;
  if (moveSelect) moveSelect.value = s.mouseMovement ? 'mouse' : 'arrows';
  const framePanel = document.getElementById('serverpanel');
  if (framePanel) framePanel.style.display = s.showFrameDiagnostics ? '' : 'none';
}

function bindSettings(): void {
  const check = (id: string, key: keyof Settings) => {
    const el = document.getElementById(id) as HTMLInputElement | null;
    if (!el) return;
    el.checked = settings[key] as boolean;
    el.addEventListener('change', () => {
      (settings as unknown as Record<string, unknown>)[key] = el.checked;
      saveSettings(settings);
    });
  };
  check('musictoggle', 'music');
  check('hqptoggle', 'hqp');
  check('damagetoggle', 'damageCounter');
  check('fxreducetoggle', 'hideSpecialPetalEffects');
  check('framecheck', 'showFrameDiagnostics');
  check('inverttoggle', 'invertAttack');
  check('invertdeftoggle', 'invertDefend');
  const mouseEl = document.getElementById('mousemovetoggle') as HTMLInputElement | null;
  if (mouseEl) {
    mouseEl.checked = settings.mouseMovement;
    mouseEl.addEventListener('change', () => {
      settings.mouseMovement = mouseEl.checked;
      saveSettings(settings);
    });
  }
  const moveSelect = document.getElementById('moveselect') as HTMLSelectElement | null;
  if (moveSelect) {
    moveSelect.value = settings.mouseMovement ? 'mouse' : 'arrows';
    moveSelect.addEventListener('change', () => {
      settings.mouseMovement = moveSelect.value === 'mouse';
      saveSettings(settings);
    });
  }
  const texSelect = document.getElementById('textureselect') as HTMLSelectElement | null;
  if (texSelect) {
    texSelect.value = settings.entityTextureQuality;
    texSelect.addEventListener('change', () => {
      settings.entityTextureQuality = texSelect.value as Settings['entityTextureQuality'];
      saveSettings(settings);
    });
  }
  onSettingsChange(applySettings);
  applySettings(settings);
}
bindSettings();

/** 地图名双语:数据表里的中文名作为 zh,英文 id 首字母大写作为 en */
function mapName(id: string, fallback: string): string {
  return lang() === 'en' ? t(`map.${id}`) !== `map.${id}` ? t(`map.${id}`) : fallback : fallback;
}

/** 本地游客存档的实际进度等级;无实质进度返回 0(不算游客账户) */
function localGuestLevel(): number {
  if (loadSession()) return 0; // 已登录云端,不再是游客
  try {
    const raw = localStorage.getItem('glorr.save');
    if (!raw) return 0;
    const d = JSON.parse(raw) as {
      level?: number; totalXp?: number; kills?: number; playSeconds?: number;
      inv?: { id: string }[];
    };
    const level = Math.max(1, d.level ?? 1);
    const progressed = level > 1 || (d.totalXp ?? 0) > 0 || (d.kills ?? 0) > 0 || (d.playSeconds ?? 0) > 0
      || (d.inv ?? []).some((it) => it && it.id !== 'basic' && it.id !== 'rose');
    return progressed ? level : 0;
  } catch {
    return 0;
  }
}

/** 云端登录/注册:配置缺失时明确提示,不降级为假云端 */
async function authAccount(name: string, password: string, register: boolean): Promise<void> {
  if (!isConfigured()) {
    ui.accountMsg(t('account.cloudMissing'));
    return;
  }
  // 前端先校验,避免把明显无效的密码/名称发给云端换来难懂的报错
  if (name.length < 2 || name.length > 12) {
    ui.accountMsg(t('account.nameRule'));
    return;
  }
  if (/[^\w\u4e00-\u9fa5-]/.test(name)) {
    ui.accountMsg(t('account.nameChars'));
    return;
  }
  if (password.length < 6) {
    ui.accountMsg(t('account.pwRule'));
    return;
  }
  const guestLevel = localGuestLevel(); // 会话写入前先记录游客进度
  try {
    const s = await cloudAuth(loadConfig(), name, password, register);
    sim.setName(s.name);
    // 先读云端档案再决定后续动作:旧账号继承云端,新账号才继承本机游客进度
    const remote = await fetchProfile();
    if (remote) {
      sim.applyCloudStats(remote);
      if (remote.save) sim.applyCloudSave(remote.save);
      sim.setName(remote.name);
      if (sim.self) lastCloudInvSig = cloudInvSig(sim.self);
      ui.accountMsg(t('account.restored'));
    } else {
      ui.accountMsg(t(register ? 'account.registerOk' : 'account.loginOk'));
    }
    cloudReady = true;
    ui.setAccountChip(sim.self?.name ?? s.name, sim.self?.level ?? 1, sim.self?.kills ?? 0);
    ui.refreshCloudStatus();
    // 没有云端档案且本机有游客进度时，才把游客进度上传到新账号
    if (!remote && guestLevel > 0) await uploadStats();
    ui.hideGuestInherit();
    // 登录/注册成功后进入游戏主页(地图选择),不再停在空白屏
    window.setTimeout(() => enterMenu(), 400);
  } catch (e) {
    ui.accountMsg(t('account.cloudError', { msg: e instanceof Error ? e.message : String(e) }));
  }
}

/** 上传当前经验/时长/击杀到排行榜 */
async function uploadStats(quiet = false): Promise<void> {
  const s = sim.self;
  // 云端档案未确认前绝不上传,防止用本机空档覆盖账号旧档
  if (!cloudReady || !s) return;
  try {
    await syncStats({
      level: s.level, totalXp: s.totalXp, playSeconds: s.playSeconds, kills: s.kills,
    }, sim.exportSave());
    lastUploadAt = Date.now();
    try { localStorage.setItem(LAST_UPLOAD_KEY, String(lastUploadAt)); } catch { /* 隐私模式忽略 */ }
    renderLastUpload();
    ui.refreshCloudStatus();
    if (!quiet) ui.toast(t('settings.syncOk'));
  } catch (e) {
    markSyncError(e instanceof Error ? e.message : String(e));
  }
}

/** 已有会话启动时先确认云端档案;读取失败则暂停所有自动上传 */
async function restoreCloudProfile(): Promise<void> {
  if (!loadSession()) return;
  try {
    const remote = await fetchProfile();
    if (remote) {
      sim.applyCloudStats(remote);
      if (remote.save) sim.applyCloudSave(remote.save);
      sim.setName(remote.name);
      if (sim.self) lastCloudInvSig = cloudInvSig(sim.self);
    }
    cloudReady = true;
  } catch (e) {
    cloudReady = false;
    markSyncError(e instanceof Error ? e.message : String(e));
  }
}

// ---------------------------------------------------------------------------
// 会话状态(仅表现层)
// ---------------------------------------------------------------------------
const self = {
  x: 0, y: 0, ang: -Math.PI / 2, pointerAng: -Math.PI / 2, pointerLen: 135,
  hpPct: 1, invuln: false,
  slotAngles: Array.from({ length: MAX_SLOTS }, () => Math.random() * TAU),
};
let running = false;
let lastT = performance.now();
let inputAcc = 0;
let minimapAcc = 0;
let listAcc = 0;
let lastHitSfx = 0;
let lastSaveAt = 0;
let cloudSyncAcc = 0;
let fpsFrames = 0;
let fpsAcc = 0;
/** 进入游戏的圆形揭开动画句柄 */
let revealRaf = 0;
// 只有成功读取云端档案后才允许上传,避免本机新档覆盖账号旧档
let cloudReady = false;
let lastCloudInvSig = '';
let invSyncTimer = 0;

// 上次成功上传云端的时间戳(持久化,刷新后仍在),帧诊断面板显示到秒
const LAST_UPLOAD_KEY = 'glorr.lastUploadAt';
let lastUploadAt = 0;
try { lastUploadAt = Number(localStorage.getItem(LAST_UPLOAD_KEY) ?? 0) || 0; } catch { /* 隐私模式忽略 */ }
function renderLastUpload(): void {
  const el = document.getElementById('splastupload');
  if (!el) return;
  if (lastUploadAt <= 0) { el.textContent = '—'; return; }
  const d = new Date(lastUploadAt);
  const p = (n: number) => String(n).padStart(2, '0');
  el.textContent = `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

/** 同步失败时不再显示误导性的旧时间;节流提示,避免每 60 秒刷屏 */
let lastSyncErrorAt = 0;
function markSyncError(msg: string): void {
  const el = document.getElementById('splastupload');
  if (el) el.textContent = t('menu.syncPaused');
  const now = Date.now();
  if (now - lastSyncErrorAt < 30_000) return;
  lastSyncErrorAt = now;
  ui.toast(t('settings.syncFail', { msg }));
}

/** 背包/主副装备栏签名:变化后延迟上传到云端 */
function cloudInvSig(s: {
  inv: { id: string; rarity: number }[];
  slotList: ({ id: string; rarity: number } | null)[];
  subSlotList: ({ id: string; rarity: number } | null)[];
}): string {
  const p = (x: { id: string; rarity: number } | null) => (x ? `${x.id}:${x.rarity}` : '-');
  return `${s.inv.map(p).join(',')}|${s.slotList.map(p).join(',')}|${s.subSlotList.map(p).join(',')}`;
}

// ---------------------------------------------------------------------------
// sim 事件 → 表现
// ---------------------------------------------------------------------------
sim.onYou = (s) => {
  const prev = sim.self;
  ui.setSelf(s);
  if (cloudReady) {
    const sig = cloudInvSig(s);
    if (!lastCloudInvSig) {
      lastCloudInvSig = sig;
    } else if (sig !== lastCloudInvSig) {
      lastCloudInvSig = sig;
      window.clearTimeout(invSyncTimer);
      invSyncTimer = window.setTimeout(() => void uploadStats(true), 900);
    }
  }
  if (performance.now() - lastSaveAt > 1500) {
    lastSaveAt = performance.now();
    const seen = new Map<string, { id: string; rarity: number }>();
    for (const it of s.inv) {
      const key = `${it.id}:${it.rarity}`;
      if (!seen.has(key)) seen.set(key, { id: it.id, rarity: it.rarity });
    }
    menuBg.setPetals([...seen.values()].slice(0, 24));
  }
  const selfEnt = sim.selfEnt();
  if (selfEnt && (!prev || prev.dead) && !s.dead) {
    renderer.clearDeathHead();
    self.x = selfEnt.x; self.y = selfEnt.y;
    self.ang = -Math.PI / 2;
    camera.snapTo(self.x, self.y);
    self.slotAngles = s.slotList.map((_, i) => (i / Math.max(1, s.slotList.length)) * TAU);
    particles.clear();
    ui.hideDeath();
  }
  self.hpPct = s.maxHp > 0 ? s.hp / s.maxHp : 0;
  self.invuln = s.invuln > 0;
};

sim.onEv = (k, v) => {
  switch (k) {
    case 'levelup':
      renderer.addFloat(self.x, self.y, t('level.up', { lv: v ?? '' }), '#ffe65d');
      sfx.play('levelup');
      particles.ring(self.x, self.y, '#ffe65d', 70);
      ui.toast(t('level.grant', { lv: v ?? 0, tp: ui.grantTp(v ?? 0) }));
      break;
    case 'death':
      sfx.play('death');
      particles.burst(self.x, self.y, '#ff8fb3', 26, 230, 5);
      renderer.showDeathHead(self.x, self.y, self.ang);
      // 还原阶段沿用现行规则(死亡不掉落);按 wiki 校准在阶段 B
      ui.showDeath(sim.self?.level ?? 1, sim.self?.kills ?? 0, '');
      break;
    case 'respawn':
      renderer.clearDeathHead();
      ui.hideDeath();
      break;
    case 'pickup': sfx.play('pickup'); break;
    case 'break': {
      const ang = self.slotAngles[v ?? 0] ?? 0;
      const orbit = orbitRadius(sim.self?.slotList ?? []);
      particles.burst(self.x + Math.cos(ang) * orbit, self.y + Math.sin(ang) * orbit, '#ffffff', 9, 150, 3);
      sfx.play('break');
      break;
    }
    case 'craft_ok': sfx.play('craft'); ui.toast(t('craft.ok', { rarity: rarityName(v ?? 0) })); break;
    case 'craft_fail': sfx.play('craftfail'); ui.toast(t('craft.fail')); break;
  }
};

sim.onEntGone = (e) => {
  if (e.kind === 'm') {
    // 怪物本体消失后保留 0.1s 变红放大残影
    renderer.addMobDeath(e);
    // 死亡爆发随体型放大:大怪碎得更有分量
    const r = e.r ?? 24;
    const n = Math.min(64, Math.round(12 + r * 0.5));
    particles.burst(e.x, e.y, MOBS[e.species ?? 0]?.color ?? '#ffffff', n, 100 + r * 2, 4 + r * 0.03);
  } else if (e.kind === 'd') particles.burst(e.x, e.y, '#ffffff', 5, 90, 2.5);
};

// ---------------------------------------------------------------------------
// 界面流程:先选地图 → 再点准备 → 游玩;退出游戏回到地图选择
// ---------------------------------------------------------------------------
const readyBtn = document.getElementById('readybtn') as HTMLButtonElement;
const MAP_IDS = ['garden', 'desert', 'ocean', 'jungle', 'hell', 'ant_hell'] as const;
type MapId = (typeof MAP_IDS)[number];
let startMap: MapId | null = null;

// 自动登录:登录页每次都显示;已保存会话且勾选自动登录时,倒计时后自动进入
const AUTO_KEY = 'glorr.autologin';
let autoTimer = 0;
function autoEnabled(): boolean {
  try { return localStorage.getItem(AUTO_KEY) === '1'; } catch { return false; }
}
function cancelAuto(): void {
  if (autoTimer) { window.clearInterval(autoTimer); autoTimer = 0; }
  const el = document.getElementById('accautocount');
  if (el) el.classList.add('hidden');
}
function scheduleAutoLogin(): void {
  if (!loadSession() || !autoEnabled()) return;
  const el = document.getElementById('accautocount');
  if (!el) return;
  let left = 3;
  const show = () => {
    el.textContent = `${t('menu.autoCountdown', { n: left })} · ${t('menu.autoCancel')}`;
    el.classList.remove('hidden');
  };
  show();
  autoTimer = window.setInterval(() => {
    left -= 1;
    if (left <= 0) { cancelAuto(); void restoreCloudProfile().finally(() => enterMenu()); return; }
    show();
  }, 1000);
}
function bindAutoLogin(): void {
  const box = document.getElementById('autologin') as HTMLInputElement | null;
  if (box) {
    box.checked = autoEnabled();
    box.addEventListener('change', () => {
      try { localStorage.setItem(AUTO_KEY, box.checked ? '1' : '0'); } catch { /* 隐私模式忽略 */ }
    });
  }
  // 倒计时期间玩家点任意处/按任意键即取消自动进入,可手动换账号
  document.getElementById('accountscreen')?.addEventListener('pointerdown', cancelAuto);
  document.getElementById('accountscreen')?.addEventListener('keydown', cancelAuto);
}

/** 启动首页:先选游戏版本,再决定是否进入自创版登录页 */
function showGate(): void {
  document.getElementById('gatescreen')?.classList.remove('hidden');
  document.getElementById('accountscreen')?.classList.add('hidden');
  document.getElementById('menuscreen')?.classList.add('hidden');
  gateBg.setPetals(START_SHOWCASE);
  gateBg.start();
  accountBg.stop();
  menuBg.stop();
}

function hideGate(): void {
  document.getElementById('gatescreen')?.classList.add('hidden');
  gateBg.stop();
}

/** 选择自创版:进入账号登录页;自动登录倒计时在此启动 */
function enterCustom(): void {
  hideGate();
  sfx.ensure();
  ui.showAccount();
  accountBg.setPetals(START_SHOWCASE);
  accountBg.start();
  const guest = localGuestLevel();
  if (guest > 0) ui.showGuestInherit(guest);
  bindAutoLogin();
  scheduleAutoLogin();
}

document.getElementById('gate-custom')?.addEventListener('click', enterCustom);

window.setTimeout(() => {
  ui.hideLoading();
  sfx.ensure();
  renderLastUpload();
  showGate();
}, 500);

window.addEventListener('resize', () => { menuBg.resize(); accountBg.resize(); gateBg.resize(); resize(); });

function refreshMenuLabels(): void {
  readyBtn.textContent = startMap ? t('common.ready') : t('common.readySelect');
  const hint = document.getElementById('menuselect');
  if (hint) {
    hint.textContent = startMap
      ? t('menu.mapSelected', { map: mapName(startMap, startMap) })
      : t('menu.selectMap');
  }
}

function resetMapSelection(): void {
  startMap = null;
  readyBtn.disabled = true;
  for (const id of MAP_IDS) {
    document.getElementById(`map-${id}`)?.classList.remove('pulse', 'selected');
  }
  refreshMenuLabels();
}

function enterMenu(): void {
  hideGate();
  ui.hideSettings();
  ui.closeLeaderboard();
  ui.hideAccount();
  const cloud = loadSession();
  const displayName = cloud?.name || 'Flower';
  ui.setAccountChip(displayName, sim.self?.level ?? 1, sim.self?.kills ?? 0);
  menuBg.setPetals(START_SHOWCASE);
  menuBg.start();
  accountBg.stop();
  document.getElementById('menuscreen')!.classList.remove('hidden');
  resetMapSelection();
}

const START_SHOWCASE: { id: string; rarity: number }[] = [
  { id: 'basic', rarity: 0 }, { id: 'fast', rarity: 0 }, { id: 'leaf', rarity: 1 },
  { id: 'rose', rarity: 1 }, { id: 'stinger', rarity: 1 }, { id: 'rock', rarity: 2 },
  { id: 'missile', rarity: 2 }, { id: 'web', rarity: 2 }, { id: 'faster', rarity: 2 },
  { id: 'honey', rarity: 2 }, { id: 'peas', rarity: 2 }, { id: 'magnet', rarity: 2 },
  { id: 'wing', rarity: 2 },
];

/** 进入游戏:屏幕中央的圆快速放大,把下面的游戏界面揭开 */
function playEntryReveal(): void {
  const el = document.getElementById('entryreveal');
  if (!el) return;
  if (revealRaf) cancelAnimationFrame(revealRaf);
  el.classList.remove('hidden');
  const started = performance.now();
  const duration = 620;
  const maxR = Math.hypot(window.innerWidth, window.innerHeight) / 2 + 12;
  const step = () => {
    const p = Math.min(1, (performance.now() - started) / duration);
    const e = 1 - Math.pow(1 - p, 3);
    const r = Math.max(1, maxR * e);
    el.style.background = `radial-gradient(circle at 50% 50%, rgba(0,0,0,0) 0px, rgba(0,0,0,0) ${r}px, #101a12 ${r}px)`;
    if (p < 1) {
      revealRaf = requestAnimationFrame(step);
    } else {
      el.classList.add('hidden');
      el.style.background = '';
      revealRaf = 0;
    }
  };
  step();
}

function cancelEntryReveal(): void {
  if (revealRaf) cancelAnimationFrame(revealRaf);
  revealRaf = 0;
  document.getElementById('entryreveal')?.classList.add('hidden');
}

readyBtn.addEventListener('click', () => {
  if (!startMap) {
    ui.toast(t('common.readySelect'));
    return;
  }
  // 未登录玩家每次进入前都确认一次,明确本机存档与排行榜风险
  if (!loadSession() && !window.confirm(t('menu.guestRisk'))) return;
  const id = startMap;
  sfx.ensure();
  running = true;
  ui.hideMenu();
  ui.showHud(); // 进入游戏时才显示 HUD,避免登录/菜单阶段闪现
  menuBg.stop();
  ui.loadTalents();
  if (id !== sim.mapId) sim.switchMap(id);
  playEntryReveal();
  void uploadStats();
});

for (const id of MAP_IDS) {
  document.getElementById(`map-${id}`)?.addEventListener('click', () => {
    if (running) return;
    startMap = id;
    sfx.ensure();
    readyBtn.disabled = false;
    for (const other of MAP_IDS) {
      const el = document.getElementById(`map-${other}`);
      el?.classList.toggle('selected', other === id);
      el?.classList.toggle('pulse', other === id);
    }
    refreshMenuLabels();
  });
}

document.getElementById('leaderbtn')?.addEventListener('click', () => { void ui.openLeaderboard(); });
document.getElementById('quitbtn')?.addEventListener('click', quitToMenu);

const langSelect = document.getElementById('langselect') as HTMLSelectElement | null;
if (langSelect) {
  langSelect.value = lang();
  langSelect.addEventListener('change', () => setLang(langSelect.value === 'en' ? 'en' : 'zh'));
}
onLangChange(() => {
  const en = lang() === 'en';
  const _nameEl = document.getElementById('chipname');
  if (_nameEl && (_nameEl.textContent === '你' || _nameEl.textContent === 'You')) _nameEl.textContent = en ? 'You' : '你';
  const _lvlEl = document.getElementById('chiplevel');
  const _m = (_lvlEl?.textContent ?? '').match(/(\d+)\D+(\d+)/);
  if (_m && _lvlEl) _lvlEl.textContent = t('hud.chip', { level: Number(_m[1]), kills: Number(_m[2]) });
  refreshMenuLabels();
});

// 账号页“排行榜”按钮通过 ?board=1 打开游戏页排行榜
if (new URLSearchParams(location.search).has('board')) {
  window.setTimeout(() => { void ui.openLeaderboard(); }, 700);
}

/** 玩家所在刷怪区名:花园四角房间为神话长廊,其余按环形分区;非花园按半径分区 */
function zoneNameAt(x: number, y: number): string {
  const map = mapData(sim.mapId);
  if (map.id === 'garden' && Math.abs(x) > 1500 && Math.abs(y) > 1500) {
    return t('zone.myth') !== 'zone.myth'
      ? t('zone.myth')
      : map.zones.find((z) => z.id === 'myth')?.name ?? mapName(map.id, map.name);
  }
  const d = Math.hypot(x, y);
  for (const z of map.zones) {
    if (z.id === 'myth') continue;
    if (d >= z.r0 && d < z.r1) {
      const key = `zone.${z.id}`;
      return t(key) !== key ? t(key) : z.name;
    }
  }
  return mapName(map.id, map.name);
}

/** 原版没有暂停系统:ESC 打开设置窗,世界照常运行,只是玩家不再收到移动输入(花朵停下) */
function settingsOpen(): boolean {
  return !document.getElementById('settingsmodal')!.classList.contains('hidden');
}
function quitToMenu(): void {
  if (!running && document.getElementById('hud')!.classList.contains('hidden')) return;
  running = false;
  cancelEntryReveal();
  portalTransition.cancel();
  sim.portalLocked = false;
  renderer.clearDeathHead();
  void uploadStats(); // 退出前把经验/时长写入云端排行榜
  ui.hideHud();
  ui.hideDeath();
  ui.hideSettings();
  ui.closeAllPanels();
  sim.send({ t: 'in', x: 0, y: 0, expand: 0 });
  enterMenu(); // 回到地图选择,不预选地图
  ui.toast(t('menu.quitToast'));
}

/** 姿态:右键/Shift 收拢防御(-1),左键/空格 张开攻击(+1),否则常态。支持反转攻击/防御按钮 */
function currentStance(): -1 | 0 | 1 {
  const left = input.mouseLeft;
  const right = input.mouseRight;
  const attack = (input.invertAttack ? right : left) || input.isDown(' ');
  const defend = (input.invertDefend ? left : right) || input.isDown('shift');
  if (defend) return -1;
  if (attack) return 1;
  return 0;
}

// ---------------------------------------------------------------------------
// 键盘
// ---------------------------------------------------------------------------
window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    const craftOpen = !document.getElementById('craftmodal')!.classList.contains('hidden');
    const panelOpen =
      !document.getElementById('invmodal')!.classList.contains('hidden') ||
      !document.getElementById('talentmodal')!.classList.contains('hidden') ||
      !document.getElementById('bestmodal')!.classList.contains('hidden');
    (document.activeElement as HTMLElement | null)?.blur();
    if (craftOpen) { ui.closeCraft(); return; }
    if (settingsOpen()) { ui.hideSettings(); return; }
    if (panelOpen) { ui.closePanels(); return; }
    // ESC = 设置(玩家俗称"暂停"),不冻结世界,只停自己的移动输入
    if (running) ui.openSettings();
    return;
  }
  if (ui.isChatFocused()) return;
  // 面板快捷键:背包 Z / 天赋 X / 合成 C(再按一次或打开别的自动关闭)
  if (running && (e.key === 'z' || e.key === 'Z')) { ui.toggleInventory(); return; }
  if (running && (e.key === 'x' || e.key === 'X')) { ui.toggleTalents(); return; }
  if (running && (e.key === 'c' || e.key === 'C')) { ui.toggleCraft(); return; }
  if (running && (e.key === 'v' || e.key === 'V')) { ui.toggleBestiary(); return; }
  // M 键切换小地图刷怪分区
  if (e.key === 'm' || e.key === 'M') { ui.toggleMinimapZones(); return; }
  if (e.key === 'Enter') { e.preventDefault(); ui.focusChat(); return; }
  if (/^[0-9]$/.test(e.key)) {
    ui.equipEntry(e.key === '0' ? 9 : Number(e.key) - 1);
  }
});

// ---------------------------------------------------------------------------
// 主循环
// ---------------------------------------------------------------------------
function frame(): void {
  requestAnimationFrame(frame);
  const now = performance.now();
  const dt = Math.min(0.05, (now - lastT) / 1000);
  lastT = now;
  fpsFrames++;
  fpsAcc += dt;
  if (fpsAcc >= 0.5) {
    const fpsEl = document.getElementById('spfps');
    if (fpsEl) fpsEl.textContent = String(Math.round(fpsFrames / fpsAcc));
    fpsFrames = 0;
    fpsAcc = 0;
  }
  if (!running) return;

  // 云端战绩每 60 秒自动同步(强制开启,排行榜与后台都依赖这些数据);不阻塞模拟,失败只提示
  cloudSyncAcc += dt;
  if (cloudSyncAcc >= 60) {
    cloudSyncAcc = 0;
    void uploadStats();
  }

  // 世界永远运行:原版没有暂停,ESC 只是设置窗
  sim.tick(dt);
  const s = sim.self;
  const transitionWasActive = portalTransition.active;
  if (s) portalTransition.update(dt, camera, s);
  if (transitionWasActive && !portalTransition.active) sim.portalLocked = false;
  const selfEnt = sim.selfEnt();
  const chatFocused = ui.isChatFocused();
  const settingsOn = ui.anyModalOpen();

  // 箭头头实时追踪鼠标(不走输入延迟);花朵/花瓣仍走延迟队列
  // 取指针下方一点作为箭头尖,既不遮住指针,也保证尖端始终指向鼠标
  const [mx, my] = camera.screenToWorld(input.mouseX, input.mouseY + 12);
  const mdx = mx - self.x;
  const mdy = my - self.y;
  const md = Math.hypot(mdx, mdy);
  if (md * camera.zoom > 14) self.pointerAng = Math.atan2(mdy, mdx);
  self.pointerLen = Math.max(34, md);

  inputAcc += dt;
  if (inputAcc >= 0.05 && s && !s.dead && !chatFocused) {
    inputAcc = 0;
    if (settingsOn || portalTransition.active) {
      // 设置窗/传送过场期间只把玩家输入归零:花朵停下,但世界照常运行
      sim.send({ t: 'in', x: 0, y: 0, expand: 0 });
    } else {
      const [dx, dy] = input.vector(self.x, self.y, camera);
      sim.send({ t: 'in', x: dx, y: dy, expand: currentStance() });
    }
  }
  if (selfEnt) {
    self.x = selfEnt.x;
    self.y = selfEnt.y;
    self.ang = selfEnt.ang ?? self.ang;
    camera.follow(self.x, self.y, dt);
  }
  if (s && !s.dead) {
    // 与 sim 同一套等分圆周:空槽不占位,花瓣始终均匀分布
    const rot = rotationSpeed(s.slotList);
    const phase = rot * sim.orbitPhase();
    const active = s.slotList.map((slot, i) => ({ slot, i })).filter((x) => x.slot && !x.slot.broken);
    for (let k = 0; k < active.length; k++) {
      self.slotAngles[active[k].i] = ((k / active.length) * TAU + phase) % TAU;
    }
    // 花朵朝向走延迟队列;箭头头单独由 self.pointerAng 实时追踪鼠标
    self.ang = sim.appliedMoveAng;
    self.hpPct = s.maxHp > 0 ? s.hp / s.maxHp : 0;
    self.invuln = s.invuln > 0;
    hitFx(s, now);
  }

  particles.update(dt);
  const selfView = {
    x: self.x, y: self.y, ang: self.ang, pointerAng: self.pointerAng, pointerLen: self.pointerLen, mapId: sim.mapId,
    hideSelf: portalTransition.drawingSelf,
    hpPct: self.hpPct, invuln: self.invuln, slotAngles: self.slotAngles,
    stance: sim.stanceMood(),
  };
  renderer.drawWorld(dpr, camera, selfView, now / 1000);
  renderer.drawEntitiesLayer(dpr, camera, sim, selfView, now / 1000, particles);
  renderer.drawPanel(dpr);
  renderer.drawTooltip(dpr, camera);
  ui.tickSlots();

  minimapAcc += dt;
  if (minimapAcc >= 0.25) {
    minimapAcc = 0;
    ui.drawMinimapFrame(sim.mapId);
    ui.setStats(visitStats.online, visitStats.visits, s?.playSeconds ?? 0);
    const hpEl = document.getElementById('hptext');
    if (hpEl && s && s.maxHp > 0) hpEl.textContent = `${t('hud.hp')}${((s.hp / s.maxHp) * 100).toFixed(2)}%`;
    // 右下延迟面板显示等效 RTT(含轻微抖动),与注入的输入延迟一致
    ui.setLatency(sim.lastLatencyMs);
    const spLat = document.getElementById('splatency');
    if (spLat) spLat.textContent = sim.lastLatencyMs > 0 ? t('latency.ms', { ms: sim.lastLatencyMs }) : t('settings.offline');
    ui.setZoneText(zoneNameAt(self.x, self.y));
  }
  listAcc += dt;
  if (listAcc >= 0.5) { listAcc = 0; ui.updatePlayerList(); }
}

/** 命中反馈:花瓣与怪物重叠时火花 + 音效(节流) */
function hitFx(s: { slotList: ({ id: string; cdPct: number } | null)[] }, now: number): void {
  if (now - lastHitSfx < 70) return;
  const orbit = orbitRadius(s.slotList);
  for (let i = 0; i < s.slotList.length; i++) {
    const slot = s.slotList[i];
    if (!slot) continue;
    if (getPetal(slot.id).kind === 'ranged' && slot.cdPct > 0) continue;
    const ang = self.slotAngles[i] ?? 0;
    const px = self.x + Math.cos(ang) * orbit;
    const py = self.y + Math.sin(ang) * orbit;
    for (const e of sim.ents.values()) {
      if (e.kind !== 'm' || e.species === undefined) continue;
      const def2 = MOBS[e.species];
      if (!def2) continue;
      const dx = e.x - px, dy = e.y - py;
      const hitR = (e.r ?? def2.radius) + 13;
      if (dx * dx + dy * dy < hitR * hitR) {
        lastHitSfx = now;
        sfx.play('hit');
        particles.spark(px, py, '#fff8d6', ang + Math.PI, 3);
        return;
      }
    }
  }
}

function resize(): void {
  renderer.resize(dpr);
  portalTransition.resize(dpr);
  camera.resize(window.innerWidth, window.innerHeight);
}
resize();

// ---------------------------------------------------------------------------
// 调试钩子(仅供 solo-check / shot 端到端验证,不是玩法接口)
// ---------------------------------------------------------------------------
type DebugWindow = {
  __glorr?: LocalSim;
  __map?: unknown;
  __gardenCanvas?: HTMLCanvasElement | null;
  __content?: unknown;
};
const g = window as unknown as DebugWindow;
g.__glorr = sim;
g.__map = {
  boulders: BOULDERS.length,
  lake: LAKE,
  spawn: PLAYER_SPAWN,
  blockedLake: blocked(0, 0, 0),
  blockedSpawn: blocked(PLAYER_SPAWN[0], PLAYER_SPAWN[1], 26),
  inputLatency: INPUT_LATENCY,
  inputLatencyRange: [INPUT_LATENCY_MIN, INPUT_LATENCY_MAX],
  observedLatency: sim.lastLatencyMs,
  get minimapZones() { return ui.isMinimapZones(); },
  get mapId() { return sim.mapId; },
  get playerPos() { return { x: sim.selfEnt()?.x ?? 0, y: sim.selfEnt()?.y ?? 0 }; },
  get fx() { return renderer.fxCounts; },
  get regenPerSec() { return sim.regenPerSec(); },
  get pickupRadius() { return sim.pickupRadiusNow(); },
  killSelf(): void {
    const core = sim as unknown as { killPlayer(): void };
    core.killPlayer();
  },
  forceRespawn(): void {
    sim.send({ t: 'respawn' });
  },
  get slots() {
    const s = sim.self;
    return {
      slots: s?.slots ?? 0,
      main: s?.slotList.length ?? 0,
      sub: s?.subSlotList.length ?? 0,
      // 主/副槽同位置花瓣 id,用于验证交换
      pairs: (s?.slotList ?? []).map((m, i) => [m?.id ?? null, s?.subSlotList[i]?.id ?? null]),
    };
  },
  swapSlot: (i: number) => sim.send({ t: 'swapSlot', slot: i }),
  get visitStats() { return { online: visitStats.online, visits: visitStats.visits }; },
  get language() { return lang(); },
  get cloud() {
    return { configured: isConfigured(), signedIn: !!loadSession(), provider: loadConfig().provider };
  },
  get stats() {
    const s = sim.self;
    return s ? { level: s.level, totalXp: s.totalXp, playSeconds: s.playSeconds, kills: s.kills } : null;
  },
  quit: quitToMenu,
  /** 自检钩子:未登录时跳过登录页进入主页(仅端到端验证用) */
  enterMenu: () => enterMenu(),
  /** 自检钩子:验证击杀必有掉落、自己的蛛网不减速自己 */
  get dropCount() { return (sim as unknown as { drops: Map<number, unknown> }).drops.size; },
  killFirstMob(): boolean {
    const core = sim as unknown as {
      mobs: Map<number, unknown>;
      killMob(m: unknown): void;
    };
    const first = core.mobs.values().next().value;
    if (!first) return false;
    core.killMob(first);
    return true;
  },
  /** 自检钩子:采样某稀有度怪物多次掉落的稀有度,验证下限=怪物稀有度-3 */
  sampleDropRarities(mobRarity: number, n = 24): number[] {
    const core = sim as unknown as {
      defId: string;
      drops: Map<number, { rarity: number }>;
      rollDrop(m: { defId: string; rarity: number; x: number; y: number }): void;
    };
    const oldIds = new Set(core.drops.keys());
    const pendingDelete: number[] = [];
    const fake = { defId: 'rock', rarity: mobRarity, x: 0, y: 0 };
    for (let i = 0; i < n; i++) core.rollDrop(fake);
    const out: number[] = [];
    for (const [id, d] of core.drops) {
      if (!oldIds.has(id)) {
        out.push(d.rarity);
        pendingDelete.push(id);
      }
    }
    // 清掉本次采样生成的掉落,不影响后续断言
    for (const id of pendingDelete) core.drops.delete(id);
    return out;
  },
  dropFloor: dropRarityFloor,
  levelFromXp: (xp: number) => levelFromTotalXp(xp),
  ownWebDoesNotSlow(): boolean {
    const core = sim as unknown as {
      x: number; y: number; time: number; slowUntil: number;
      webs: Map<number, unknown>;
      updateWebs(): void;
    };
    const before = core.slowUntil;
    core.webs.set(-1, { id: -1, x: core.x, y: core.y, r: 70, until: core.time + 3, fromPlayer: true });
    core.updateWebs();
    const after = core.slowUntil;
    core.webs.delete(-1);
    return after === before;
  },
  maps: MAPS.map((m) => ({ id: m.id, name: m.name, half: m.half, portals: m.portals.length, zones: m.zones.length })),
  portals: MAPS.find((m) => m.id === 'garden')?.portals ?? [],
  switchMap: (id: string) => sim.switchMap(id),
  get portalTransition() { return portalTransition.debugState; },
  triggerPortal: (to: string, x: number, y: number) => portalTransition.start(to, x, y, self.ang),
  get pointerAng() { return self.pointerAng; },
  get pointerLen() { return self.pointerLen; },
  get pointerTip() {
    const tx = self.x + Math.cos(self.pointerAng) * self.pointerLen;
    const ty = self.y + Math.sin(self.pointerAng) * self.pointerLen;
    return camera.worldToScreen(tx, ty);
  },
  get pointerScreen() { return [input.mouseX, input.mouseY]; },
  get movedAng() { return self.ang; },
  sizeCurve: [0, 1, 2, 3, 4].map((r) => mobRadius(30, r)),
  biomes: BIOMES.map((b) => ({ id: b.id, name: b.name, species: b.species.length })),
  rarityWeights: {
    zones: ZONES.map((z) => ({ id: z.id, w: z.rarityW })),
    biomes: BIOMES.map((b) => ({ id: b.id, w: b.rarityW })),
  },
  spawnBiome: biomeAt(PLAYER_SPAWN[0], PLAYER_SPAWN[1])?.id ?? 'garden',
  traitCoverage: Object.keys(MOB_TRAITS).length,
};
g.__gardenCanvas = getGardenCanvas();
import { CONTENT_STATS } from '@/data/areas';
g.__content = CONTENT_STATS;

void PLAYER;

requestAnimationFrame(frame);
