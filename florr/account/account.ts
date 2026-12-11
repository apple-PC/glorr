// glorr 账号页:云端账号(注册/登录/档案) + 本机存档
// 战绩同步走内置 Supabase 排行榜;不再使用 GitHub 仓库存放玩家数据。
import { RARITY_COLORS, START_KIT, rarityName } from '@/data/rules';
import { getPetal } from '@/data/petals';
import { applyI18n, t } from '@/i18n';
import { cloudAuth, clearSession, fetchLeaderboard, fetchProfile, isConfigured, loadConfig, loadSession, type BoardSort } from '@/cloud/cloud';

const USERS_KEY = 'glorr.users';
const CUR_KEY = 'glorr.currentAccount';
const SAVE_KEY = 'glorr.save';

interface SavedChar {
  level: number;
  xp: number;
  totalXp: number;
  playSeconds: number;
  kills: number;
  inv: { id: string; rarity: number }[];
  slotsList: ({ id: string; rarity: number } | null)[];
  subSlotsList: ({ id: string; rarity: number } | null)[];
}
interface UserRecord extends SavedChar {
  name: string;
  salt: string;
  hash: string;
  createdAt: number;
}

const $ = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;

applyI18n();

// ---------- 存储 ----------

function loadUsers(): Record<string, UserRecord> {
  try {
    const raw = localStorage.getItem(USERS_KEY);
    const obj = raw ? (JSON.parse(raw) as Record<string, UserRecord>) : {};
    return obj && typeof obj === 'object' ? obj : {};
  } catch {
    return {};
  }
}
function saveUsers(u: Record<string, UserRecord>): void {
  localStorage.setItem(USERS_KEY, JSON.stringify(u));
}
function getCurrent(): string {
  return localStorage.getItem(CUR_KEY) || '';
}
function readSave(): SavedChar | null {
  try {
    const raw = localStorage.getItem(SAVE_KEY);
    if (!raw) return null;
    const d = JSON.parse(raw) as Partial<SavedChar>;
    return {
      level: d.level ?? 1,
      xp: d.xp ?? 0,
      totalXp: d.totalXp ?? d.xp ?? 0,
      playSeconds: d.playSeconds ?? 0,
      kills: d.kills ?? 0,
      inv: Array.isArray(d.inv) ? d.inv : [],
      slotsList: Array.isArray(d.slotsList) ? d.slotsList : [],
      subSlotsList: Array.isArray(d.subSlotsList) ? d.subSlotsList : [],
    };
  } catch {
    return null;
  }
}
function writeSave(c: SavedChar): void {
  localStorage.setItem(
    SAVE_KEY,
    JSON.stringify({
      level: c.level,
      xp: c.xp,
      totalXp: c.totalXp,
      playSeconds: c.playSeconds,
      kills: c.kills,
      inv: c.inv,
      slotsList: c.slotsList,
      subSlotsList: c.subSlotsList,
    }),
  );
}

function randSalt(): string {
  const a = new Uint8Array(8);
  if (typeof crypto !== 'undefined' && crypto.getRandomValues) crypto.getRandomValues(a);
  else for (let i = 0; i < a.length; i++) a[i] = Math.floor(Math.random() * 256);
  return [...a].map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function hashPw(salt: string, pw: string): Promise<string> {
  const s = `${salt}:${pw}`;
  if (typeof crypto !== 'undefined' && crypto.subtle) {
    const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
    return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
  }
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
  return `fb${(h >>> 0).toString(16)}`;
}

// ---------- 视图切换 ----------

function showAuth(): void {
  $('authview').classList.remove('hidden');
  $('profileview').classList.add('hidden');
}
function showProfile(): void {
  $('authview').classList.add('hidden');
  $('profileview').classList.remove('hidden');
}

function setMsg(id: string, text: string, kind: 'err' | 'ok' | '' = ''): void {
  const el = $(id);
  el.textContent = text;
  el.className = `msg${kind ? ` ${kind}` : ''}`;
}

// ---------- 档案渲染 ----------

async function renderProfile(): Promise<void> {
  const name = getCurrent();
  const users = loadUsers();
  const u = name ? users[name] : undefined;
  const cloud = loadSession();
  if (!cloud && !u) {
    showAuth();
    return;
  }

  // 云端战绩是权威数据;背包/槽位仍取本机存档,不互相覆盖
  let remote: Awaited<ReturnType<typeof fetchProfile>> = null;
  if (cloud) {
    try { remote = await fetchProfile(); } catch { remote = null; }
  }
  let char: SavedChar = readSave() ?? u ?? {
    level: 1, xp: 0, totalXp: 0, playSeconds: 0, kills: 0,
    inv: [], slotsList: [], subSlotsList: [],
  };
  if (remote) {
    char = {
      ...char,
      level: remote.level,
      totalXp: remote.totalXp,
      playSeconds: remote.playSeconds,
      kills: remote.kills,
      inv: remote.save?.inv ?? char.inv,
      slotsList: remote.save?.slotsList ?? char.slotsList,
      subSlotsList: remote.save?.subSlotsList ?? char.subSlotsList,
    };
    writeSave(char);
  }
  showProfile();
  $('pname').textContent = remote?.name || cloud?.name || u?.name || name || '—';
  $('pmeta').textContent = `${t('common.level')} ${char.level} · ${t('common.xp')} ${char.totalXp} · ${t('common.kills')} ${char.kills}`;

  // 背包/装备聚合(本机存档)
  const inv = $('pinv');
  inv.innerHTML = '';
  const counts = new Map<string, number>();
  for (const it of char.inv) {
    if (!it) continue;
    const k = `${it.id}:${it.rarity}`;
    counts.set(k, (counts.get(k) ?? 0) + 1);
  }
  for (const s of char.slotsList) {
    if (!s) continue;
    const k = `${s.id}:${s.rarity}`;
    counts.set(k, (counts.get(k) ?? 0) + 1);
  }
  if (counts.size === 0) {
    inv.innerHTML = `<span class="empty">${t('craft.empty')}</span>`;
    return;
  }
  const entries = [...counts.entries()].sort((a, b) => {
    const ra = Number(a[0].split(':')[1]);
    const rb = Number(b[0].split(':')[1]);
    return rb - ra;
  });
  for (const [key, n] of entries) {
    const [id, rarityS] = key.split(':');
    const rarity = Number(rarityS);
    const def = getPetal(id);
    const chip = document.createElement('span');
    chip.className = 'chip';
    chip.style.background = RARITY_COLORS[rarity] ?? '#ccc';
    chip.innerHTML = `${def?.name ?? id}·${rarityName(rarity)} <small>×${n}</small>`;
    inv.appendChild(chip);
  }
}

// ---------- 注册 / 登录 / 退出 ----------

let mode: 'login' | 'register' = 'login';

function setMode(next: 'login' | 'register'): void {
  mode = next;
  $('tab-login').classList.toggle('active', next === 'login');
  $('tab-register').classList.toggle('active', next === 'register');
  ($('acc-go') as HTMLButtonElement).textContent = next === 'login' ? t('account.login') : t('account.registerGo');
  ($('acc-pass') as HTMLInputElement).placeholder = next === 'login' ? t('account.password') : t('account.passwordSet');
  setMsg('acc-msg', '');
}

async function makeUser(name: string, pw: string): Promise<UserRecord> {
  const salt = randSalt();
  return {
    name, salt, hash: await hashPw(salt, pw),
    level: 1, xp: 0, totalXp: 0, playSeconds: 0, kills: 0,
    inv: START_KIT.map((id) => ({ id, rarity: 0 })),
    slotsList: [], subSlotsList: [], createdAt: Date.now(),
  };
}

async function submit(): Promise<void> {
  const name = ($('acc-name') as HTMLInputElement).value.trim();
  const pw = ($('acc-pass') as HTMLInputElement).value;
  if (name.length < 2 || name.length > 12) {
    setMsg('acc-msg', t('account.nameRule'), 'err');
    return;
  }
  if (/[^\w\u4e00-\u9fa5-]/.test(name)) {
    setMsg('acc-msg', t('account.nameChars'), 'err');
    return;
  }
  if (pw.length < 6) {
    setMsg('acc-msg', t('account.pwRule'), 'err');
    return;
  }
  const users = loadUsers();
  const cfg = loadConfig();

  // 云端优先:配置存在时用 Supabase/Firebase 认证,本地档案仅作离线缓存
  if (isConfigured(cfg)) {
    try {
      await cloudAuth(cfg, name, pw, mode === 'register');
      if (!users[name]) {
        users[name] = await makeUser(name, pw);
        saveUsers(users);
      }
      localStorage.setItem(CUR_KEY, name);
      // 绝不用初始档案覆盖本机存档;只按云端战绩修正统计字段
      const local = readSave();
      let remote: Awaited<ReturnType<typeof fetchProfile>> = null;
      try { remote = await fetchProfile(); } catch { /* 登录已成功,档案读取失败不阻断 */ }
      if (remote) {
        writeSave({
          level: remote.level,
          xp: local?.xp ?? 0,
          totalXp: remote.totalXp,
          playSeconds: remote.playSeconds,
          kills: remote.kills,
          inv: remote.save?.inv ?? local?.inv ?? users[name].inv,
          slotsList: remote.save?.slotsList ?? local?.slotsList ?? users[name].slotsList,
          subSlotsList: remote.save?.subSlotsList ?? local?.subSlotsList ?? users[name].subSlotsList,
        });
      } else if (!local) {
        writeSave(users[name]);
      }
      setMsg('acc-msg', t(remote ? 'account.restored' : mode === 'register' ? 'account.registerOk' : 'account.loginOk'), 'ok');
      window.setTimeout(() => void renderProfile(), 350);
    } catch (e) {
      setMsg('acc-msg', t('account.cloudError', { msg: e instanceof Error ? e.message : String(e) }), 'err');
    }
    return;
  }

  // 未配置云端:保留本机账号(界面明确提示)
  if (mode === 'register') {
    if (users[name]) {
      setMsg('acc-msg', t('account.taken'), 'err');
      return;
    }
    const user = await makeUser(name, pw);
    users[name] = user;
    saveUsers(users);
    localStorage.setItem(CUR_KEY, name);
    writeSave(user);
    setMsg('acc-msg', t('account.registerOk'), 'ok');
    window.setTimeout(() => void renderProfile(), 350);
    return;
  }

  const user = users[name];
  if (!user) {
    setMsg('acc-msg', t('account.noUser'), 'err');
    return;
  }
  const hash = await hashPw(user.salt, pw);
  if (hash !== user.hash) {
    setMsg('acc-msg', t('account.badPw'), 'err');
    return;
  }
  localStorage.setItem(CUR_KEY, name);
  writeSave(user);
  setMsg('acc-msg', t('account.loginOk'), 'ok');
  window.setTimeout(() => void renderProfile(), 300);
}

/** 退出前把当前游戏存档写回账号记录,避免进度丢失 */
function persistCurrent(): void {
  const name = getCurrent();
  if (!name) return;
  const users = loadUsers();
  const u = users[name];
  if (!u) return;
  const char = readSave();
  if (char) {
    u.level = char.level;
    u.xp = char.xp;
    u.kills = char.kills;
    u.inv = char.inv;
    u.slotsList = char.slotsList;
    saveUsers(users);
  }
}

function logout(): void {
  persistCurrent();
  clearSession();
  localStorage.removeItem(CUR_KEY);
  setMsg('acc-msg', '');
  showAuth();
}

// ---------- 内嵌排行榜(不跳转主游戏界面) ----------

let boardSort: BoardSort = 'totalXp';

async function loadBoard(): Promise<void> {
  const list = $('acc-board-list');
  const msg = $('acc-board-msg');
  list.innerHTML = '';
  if (!isConfigured()) { msg.textContent = t('board.off'); return; }
  msg.textContent = t('common.loading') + '…';
  try {
    const rows = await fetchLeaderboard(boardSort);
    msg.textContent = rows.length ? '' : t('board.empty');
    for (const [i, r] of rows.entries()) {
      const value = boardSort === 'playSeconds'
        ? t('board.time', { h: Math.floor(r.playSeconds / 3600), m: Math.floor((r.playSeconds % 3600) / 60) })
        : String(boardSort === 'kills' ? r.kills : Math.floor(r.totalXp));
      const row = document.createElement('div');
      row.className = 'brow';
      row.innerHTML = `<span>${i + 1}</span><span></span><span>${r.level}</span><span></span>`;
      (row.children[1] as HTMLElement).textContent = r.name;
      (row.children[3] as HTMLElement).textContent = value;
      list.appendChild(row);
    }
  } catch (e) {
    msg.textContent = t('board.fail', { msg: e instanceof Error ? e.message : String(e) });
  }
}

function bindBoard(): void {
  const panel = $('acc-board-panel');
  $('acc-board').addEventListener('click', () => {
    const show = panel.classList.contains('hidden');
    panel.classList.toggle('hidden', !show);
    $('acc-board').textContent = show ? t('common.close') : t('common.leaderboard');
    if (show) void loadBoard();
  });
  document.querySelectorAll<HTMLElement>('#acc-board-tabs .btab').forEach((tab) => {
    tab.addEventListener('click', () => {
      boardSort = tab.dataset.sort as BoardSort;
      document.querySelectorAll('#acc-board-tabs .btab').forEach((b) => b.classList.remove('active'));
      tab.classList.add('active');
      void loadBoard();
    });
  });
}

// ---------- 绑定 ----------

function bind(): void {
  bindBoard();
  $('tab-login').addEventListener('click', () => setMode('login'));
  $('tab-register').addEventListener('click', () => setMode('register'));
  $('acc-go').addEventListener('click', () => void submit());
  for (const id of ['acc-name', 'acc-pass']) {
    $(id).addEventListener('keydown', (e) => {
      if ((e as KeyboardEvent).key === 'Enter') void submit();
    });
  }
  $('logout').addEventListener('click', () => logout());

  $('tab-login').classList.add('active');
}

bind();

// 进入时:有当前账号则显示档案,否则登录页
if (getCurrent() && loadUsers()[getCurrent()]) {
  void renderProfile();
} else if (loadSession()) {
  void renderProfile();
} else {
  showAuth();
}
