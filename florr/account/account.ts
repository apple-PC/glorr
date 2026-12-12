// glorr 账号页:云端账号(注册/登录/档案) + 本机存档
// 战绩同步走内置 Supabase 排行榜;不再使用 GitHub 仓库存放玩家数据。
import { RARITY_COLORS, START_KIT, rarityName } from '@/data/rules';
import { getPetal } from '@/data/petals';
import { applyI18n, t } from '@/i18n';
import {
  cloudAuth, clearSession, fetchLeaderboard, fetchProfile, isConfigured, loadConfig, loadSession,
  listInbox, unreadCount, listFriends, sendMail, markMailRead, deleteMail,
  acceptFriendRequest, removeFriend, myUid,
  type BoardSort, type MailRow, type FriendRow,
} from '@/cloud/cloud';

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
  void refreshBadge();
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

// ---------- 邮箱 / 好友 / 私聊 ----------

const friendUids = new Set<string>();
let inboxCache: MailRow[] = [];
let friendsCache: FriendRow[] = [];
let chatTarget: FriendRow | null = null;

function setSocialMsg(text: string, kind: 'err' | 'ok' | '' = ''): void {
  setMsg('social-msg', text, kind);
}

function fmtMailTime(v: string): string {
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) return '';
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getMonth() + 1}/${d.getDate()} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** 刷新未读红点 */
async function refreshBadge(): Promise<void> {
  const badge = $('mailbadge');
  try {
    const n = await unreadCount();
    if (n > 0) {
      badge.textContent = String(n > 99 ? 99 : n);
      badge.classList.remove('hidden');
    } else {
      badge.classList.add('hidden');
    }
  } catch {
    badge.classList.add('hidden');
  }
}

function renderInbox(): void {
  const list = $('inbox-list');
  list.innerHTML = '';
  if (!inboxCache.length) {
    list.innerHTML = `<div class="empty">${t('mail.empty')}</div>`;
    return;
  }
  const me = myUid();
  for (const m of inboxCache) {
    const incoming = m.toUid === me;
    const item = document.createElement('div');
    item.className = `mail-item${!m.read && incoming ? ' unread' : ''}`;
    const top = document.createElement('div');
    top.className = 'mi-top';
    const who = document.createElement('b');
    who.textContent = incoming ? m.fromName : m.toName;
    const kind = document.createElement('span');
    kind.className = 'mi-kind';
    kind.textContent = m.kind === 'friend_req' ? t('mail.friendReq') : t('mail.chatLabel');
    const time = document.createElement('span');
    time.className = 'mi-time';
    time.textContent = fmtMailTime(m.createdAt);
    top.append(who, kind, time);
    const body = document.createElement('div');
    body.className = 'mi-body';
    body.textContent = m.kind === 'friend_req' ? (m.body || t('mail.friendReqBody')) : m.body;
    item.append(top, body);
    const actions = document.createElement('div');
    actions.className = 'mi-actions';
    if (incoming && m.kind === 'friend_req' && !friendUids.has(m.fromUid)) {
      const accept = document.createElement('button');
      accept.className = 'green';
      accept.textContent = t('mail.accept');
      accept.addEventListener('click', (e) => { e.stopPropagation(); void acceptMail(m); });
      actions.appendChild(accept);
    }
    if (incoming && m.kind === 'friend_req') {
      const del = document.createElement('button');
      del.className = 'danger';
      del.textContent = t('common.close');
      del.addEventListener('click', (e) => { e.stopPropagation(); void removeMail(m); });
      actions.appendChild(del);
    }
    if (m.kind === 'chat') {
      const peer = incoming ? m.fromUid : m.toUid;
      const peerName = incoming ? m.fromName : m.toName;
      if (peer && peer !== me) {
        const reply = document.createElement('button');
        reply.textContent = t('mail.reply');
        reply.addEventListener('click', (e) => { e.stopPropagation(); openChat({ uid: peer, name: peerName, createdAt: m.createdAt }); });
        actions.appendChild(reply);
      }
      const del = document.createElement('button');
      del.className = 'danger';
      del.textContent = t('common.close');
      del.addEventListener('click', (e) => { e.stopPropagation(); void removeMail(m); });
      actions.appendChild(del);
    }
    if (actions.children.length) item.appendChild(actions);
    if (incoming && !m.read) {
      item.addEventListener('click', () => {
        void markMailRead(m.id).then(() => { m.read = true; item.classList.remove('unread'); void refreshBadge(); });
      });
    }
    list.appendChild(item);
  }
}

function renderFriends(): void {
  const list = $('friends-list');
  list.innerHTML = '';
  if (!friendsCache.length) {
    list.innerHTML = `<div class="empty">${t('mail.noFriends')}</div>`;
    return;
  }
  for (const f of friendsCache) {
    const item = document.createElement('div');
    item.className = 'mail-item';
    const top = document.createElement('div');
    top.className = 'mi-top';
    const b = document.createElement('b');
    b.textContent = f.name;
    top.appendChild(b);
    const actions = document.createElement('div');
    actions.className = 'mi-actions';
    const chat = document.createElement('button');
    chat.className = 'green';
    chat.textContent = t('mail.chat');
    chat.addEventListener('click', () => openChat(f));
    const del = document.createElement('button');
    del.className = 'danger';
    del.textContent = t('mail.remove');
    del.addEventListener('click', () => void unfriend(f));
    actions.append(chat, del);
    item.append(top, actions);
    list.appendChild(item);
  }
}

async function loadSocial(): Promise<void> {
  setSocialMsg(t('common.loading') + '…');
  try {
    [inboxCache, friendsCache] = await Promise.all([listInbox(), listFriends()]);
    friendUids.clear();
    for (const f of friendsCache) friendUids.add(f.uid);
    renderInbox();
    renderFriends();
    setSocialMsg('');
    void refreshBadge();
    if (!$('acc-board-panel').classList.contains('hidden')) void loadBoard();
  } catch (e) {
    setSocialMsg(e instanceof Error ? e.message : String(e), 'err');
  }
}

async function acceptMail(m: MailRow): Promise<void> {
  try {
    await acceptFriendRequest(m);
    setSocialMsg(t('mail.acceptOk'), 'ok');
    await loadSocial();
  } catch (e) { setSocialMsg(e instanceof Error ? e.message : String(e), 'err'); }
}

async function removeMail(m: MailRow): Promise<void> {
  try { await deleteMail(m.id); await loadSocial(); }
  catch (e) { setSocialMsg(e instanceof Error ? e.message : String(e), 'err'); }
}

async function unfriend(f: FriendRow): Promise<void> {
  try {
    await removeFriend(f.uid);
    setSocialMsg(t('mail.removeOk'), 'ok');
    await loadSocial();
  } catch (e) { setSocialMsg(e instanceof Error ? e.message : String(e), 'err'); }
}

async function addFriendFromBoard(uid: string, name: string, btn: HTMLButtonElement): Promise<void> {
  if (friendUids.has(uid)) return;
  try {
    await sendMail('friend_req', uid, name);
    btn.textContent = t('mail.sent');
    btn.disabled = true;
    setSocialMsg(t('mail.sentOk'), 'ok');
  } catch (e) { setSocialMsg(e instanceof Error ? e.message : String(e), 'err'); }
}

function openChat(peer: FriendRow): void {
  chatTarget = peer;
  $('chat-title').textContent = `${t('mail.chatWith')} ${peer.name}`;
  $('chat-modal').classList.remove('hidden');
  void loadChat();
}

async function loadChat(): Promise<void> {
  const log = $('chat-log');
  log.innerHTML = '';
  if (!chatTarget) return;
  try {
    const me = myUid();
    const mails = await listInbox();
    const thread = mails.filter((m) => m.kind === 'chat'
      && ((m.fromUid === me && m.toUid === chatTarget!.uid) || (m.toUid === me && m.fromUid === chatTarget!.uid)))
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    for (const m of thread) {
      const d = document.createElement('div');
      d.className = `chatmsg ${m.fromUid === me ? 'mine' : 'theirs'}`;
      const body = document.createElement('span');
      body.textContent = m.body;
      const time = document.createElement('span');
      time.className = 'cm-time';
      time.textContent = fmtMailTime(m.createdAt);
      d.append(body, time);
      log.appendChild(d);
      if (m.toUid === me && !m.read) void markMailRead(m.id).then(() => void refreshBadge());
    }
    log.scrollTop = log.scrollHeight;
  } catch (e) {
    log.innerHTML = `<div class="empty">${e instanceof Error ? e.message : String(e)}</div>`;
  }
}

async function sendChat(): Promise<void> {
  if (!chatTarget) return;
  const input = $('chat-text') as HTMLInputElement;
  const text = input.value.trim();
  if (!text) return;
  try {
    await sendMail('chat', chatTarget.uid, chatTarget.name, text);
    input.value = '';
    await loadChat();
  } catch (e) { setSocialMsg(e instanceof Error ? e.message : String(e), 'err'); }
}

function showSocialTab(which: 'inbox' | 'friends'): void {
  $('tab-inbox').classList.toggle('active', which === 'inbox');
  $('tab-friends').classList.toggle('active', which === 'friends');
  $('inbox-list').classList.toggle('hidden', which !== 'inbox');
  $('friends-list').classList.toggle('hidden', which !== 'friends');
}

function bindSocial(): void {
  const openPanel = (tab: 'inbox' | 'friends') => {
    $('social-panel').classList.remove('hidden');
    showSocialTab(tab);
    void loadSocial();
  };
  $('mailbtn').addEventListener('click', () => openPanel('inbox'));
  $('mail-open').addEventListener('click', () => openPanel('inbox'));
  $('friends-open').addEventListener('click', () => openPanel('friends'));
  $('tab-inbox').addEventListener('click', () => showSocialTab('inbox'));
  $('tab-friends').addEventListener('click', () => showSocialTab('friends'));
  $('chat-close').addEventListener('click', () => { $('chat-modal').classList.add('hidden'); chatTarget = null; void refreshBadge(); });
  $('chat-send').addEventListener('click', () => void sendChat());
  ($('chat-text') as HTMLInputElement).addEventListener('keydown', (e) => {
    if ((e as KeyboardEvent).key === 'Enter') void sendChat();
  });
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
      row.innerHTML = `<span>${i + 1}</span><span></span><span>${r.level}</span><span></span><span></span>`;
      (row.children[1] as HTMLElement).textContent = r.name;
      (row.children[3] as HTMLElement).textContent = value;
      const actCell = row.children[4] as HTMLElement;
      const me = myUid();
      if (r.uid && r.uid !== me) {
        const add = document.createElement('button');
        add.className = 'board-add';
        add.type = 'button';
        add.textContent = t('board.addFriend');
        const linked = friendUids.has(r.uid);
        if (linked) { add.textContent = t('board.added'); add.disabled = true; }
        add.addEventListener('click', () => void addFriendFromBoard(r.uid, r.name, add));
        actCell.appendChild(add);
      } else {
        actCell.textContent = r.uid === me ? t('board.me') : '—';
      }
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
  bindSocial();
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
