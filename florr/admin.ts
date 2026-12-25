// glorr 管理后台:管理员账号走 Supabase Auth,仅两个 uid 可登录;数据读写全部走 Supabase。
import { loadConfig } from '@/cloud/cloud';
import { getPetal, petalExists } from '@/data/petals';
import { RARITY_COLORS, levelFromTotalXp, rarityName } from '@/data/rules';

const $ = (id: string) => document.getElementById(id)!;
const CLOUD = loadConfig();
const SESSION_KEY = 'glorr.admin.session';
const ADMIN_IDS = [
  'c0151cb9-a7e5-44ed-9480-06d519b72a2a', // midapple2022@outlook.com
  '12f8e9bd-8fde-42a2-b819-4a713c08af35', // opmax@gmail.com
];

interface CloudPetal {
  id: string;
  rarity: number;
}

interface ProfileRow {
  id: string;
  display_name: string;
  total_xp: number;
  play_seconds: number;
  kills: number;
  updated_at: string;
  save: { inv: CloudPetal[]; slotsList: (CloudPetal | null)[]; subSlotsList: (CloudPetal | null)[] } | null;
}

let adminEmail = '';
let rows: ProfileRow[] = [];

function setMsg(text: string, ok = false): void {
  const el = $('msg');
  el.textContent = text;
  el.className = `msg${ok ? ' ok' : ''}`;
}

// ---------- 自建对话框(替代浏览器原生 prompt/confirm) ----------

interface DialogOptions {
  title: string;
  text: string;
  /** 传入则显示输入框,值为默认值 */
  input?: string;
  inputType?: string;
  inputPlaceholder?: string;
  /** 输入框下方的实时换算提示,仅在有输入框时显示 */
  hint?: (value: string) => string;
  confirmText?: string;
  danger?: boolean;
  /** 返回错误字符串表示校验失败,不关闭对话框 */
  validate?: (value: string) => string;
}

let dialogResolve: ((v: string | null) => void) | null = null;
let dialogValidate: ((v: string) => string) | null = null;
let dialogHint: ((v: string) => string) | null = null;

function refreshDialogHint(): void {
  const hint = $('dlg-hint');
  if (!dialogHint) {
    hint.classList.add('hidden');
    hint.textContent = '';
    return;
  }
  const value = ($('dlg-input') as HTMLInputElement).value;
  hint.textContent = dialogHint(value);
  hint.classList.remove('hidden');
}

function closeDialog(value: string | null): void {
  $('dialog-modal').classList.add('hidden');
  $('dlg-msg').textContent = '';
  $('dlg-hint').classList.add('hidden');
  $('dlg-hint').textContent = '';
  const r = dialogResolve;
  dialogResolve = null;
  dialogValidate = null;
  dialogHint = null;
  r?.(value);
}

/** 自建模态:确认/输入。取消返回 null,确认返回输入值(无输入框返回 '') */
function dialog(opt: DialogOptions): Promise<string | null> {
  $('dlg-title').textContent = opt.title;
  $('dlg-text').textContent = opt.text;
  const input = $('dlg-input') as HTMLInputElement;
  const withInput = opt.input !== undefined;
  input.classList.toggle('hidden', !withInput);
  if (withInput) {
    input.type = opt.inputType ?? 'text';
    input.value = opt.input ?? '';
    input.placeholder = opt.inputPlaceholder ?? '';
  }
  dialogHint = withInput ? opt.hint ?? null : null;
  const ok = $('dlg-ok') as HTMLButtonElement;
  ok.textContent = opt.confirmText ?? '确定';
  ok.classList.toggle('primary', !opt.danger);
  ok.classList.toggle('danger', !!opt.danger);
  dialogValidate = opt.validate ?? null;
  $('dialog-modal').classList.remove('hidden');
  refreshDialogHint();
  if (withInput) { input.focus(); input.select(); }
  return new Promise((resolve) => { dialogResolve = resolve; });
}

$('dlg-ok').addEventListener('click', () => {
  const input = $('dlg-input') as HTMLInputElement;
  const value = input.classList.contains('hidden') ? '' : input.value;
  if (dialogValidate) {
    const err = dialogValidate(value);
    if (err) { $('dlg-msg').textContent = err; return; }
  }
  closeDialog(value);
});
$('dlg-cancel').addEventListener('click', () => closeDialog(null));
$('dlg-x').addEventListener('click', () => closeDialog(null));
$('dialog-modal').addEventListener('click', (e) => { if (e.target === $('dialog-modal')) closeDialog(null); });
($('dlg-input') as HTMLInputElement).addEventListener('keydown', (e) => {
  if ((e as KeyboardEvent).key === 'Enter') ($('dlg-ok') as HTMLButtonElement).click();
});
($('dlg-input') as HTMLInputElement).addEventListener('input', refreshDialogHint);

function fmtUptime(sec: number): string {
  if (!sec) return '0m';
  if (sec < 60) return `${sec}s`;
  if (sec < 3600) return `${Math.floor(sec / 60)}m`;
  if (sec < 86400) return `${Math.floor(sec / 3600)}h ${Math.floor((sec % 3600) / 60)}m`;
  return `${Math.floor(sec / 86400)}d ${Math.floor((sec % 86400) / 3600)}h`;
}

function fmtTime(v: string | number | undefined): string {
  if (!v) return '—';
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) return '—';
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

function escapeHtml(s: string): string {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
}

// ---------- 可视化 ----------

const CHART_COLORS = ['#2563eb', '#3b82f6', '#60a5fa', '#93c5fd', '#bfdbfe'];

interface ChartItem {
  label: string;
  value: number;
}

function chartEmpty(id: string): void {
  const el = $(id);
  el.replaceChildren();
  const empty = document.createElement('div');
  empty.className = 'chart-empty';
  empty.textContent = '暂无玩家数据';
  el.appendChild(empty);
}

function renderVBars(id: string, items: ChartItem[]): void {
  if (!items.length || items.every((i) => i.value === 0)) return chartEmpty(id);
  const el = $(id);
  el.replaceChildren();
  const max = Math.max(1, ...items.map((i) => i.value));
  const wrap = document.createElement('div');
  wrap.className = 'vbars';
  items.forEach((item, i) => {
    const col = document.createElement('div');
    col.className = 'vbar';
    col.title = `${item.label}：${item.value}`;
    const num = document.createElement('span');
    num.className = 'vnum';
    num.textContent = String(item.value);
    const track = document.createElement('div');
    track.className = 'vtrack';
    const fill = document.createElement('div');
    fill.className = 'vfill';
    fill.style.height = `${Math.max(2, Math.round((item.value / max) * 100))}%`;
    fill.style.background = CHART_COLORS[Math.min(i, CHART_COLORS.length - 1)];
    track.appendChild(fill);
    const label = document.createElement('span');
    label.className = 'vlabel';
    label.textContent = item.label;
    col.append(num, track, label);
    wrap.appendChild(col);
  });
  el.appendChild(wrap);
}

function renderHBars(id: string, items: ChartItem[]): void {
  if (!items.length || items.every((i) => i.value === 0)) return chartEmpty(id);
  const el = $(id);
  el.replaceChildren();
  const max = Math.max(1, ...items.map((i) => i.value));
  const wrap = document.createElement('div');
  wrap.className = 'hbars';
  items.forEach((item, i) => {
    const row = document.createElement('div');
    row.className = 'hrow';
    const name = document.createElement('span');
    name.className = 'hname';
    name.textContent = item.label;
    name.title = item.label;
    const track = document.createElement('div');
    track.className = 'htrack';
    const fill = document.createElement('div');
    fill.className = 'hfill';
    fill.style.width = `${Math.max(2, Math.round((item.value / max) * 100))}%`;
    fill.style.background = CHART_COLORS[Math.min(i, CHART_COLORS.length - 1)];
    track.appendChild(fill);
    const val = document.createElement('span');
    val.className = 'hval';
    val.textContent = item.value.toLocaleString('zh-CN');
    row.append(name, track, val);
    wrap.appendChild(row);
  });
  el.appendChild(wrap);
}

function renderDonut(id: string, items: ChartItem[]): void {
  const total = items.reduce((n, i) => n + i.value, 0);
  if (!total) return chartEmpty(id);
  const el = $(id);
  el.replaceChildren();
  const wrap = document.createElement('div');
  wrap.className = 'donut';
  const ring = document.createElement('div');
  ring.className = 'ring';
  let acc = 0;
  const stops: string[] = [];
  const legend = document.createElement('div');
  legend.className = 'legend';
  items.forEach((item, i) => {
    const color = CHART_COLORS[i % CHART_COLORS.length];
    const from = (acc / total) * 360;
    acc += item.value;
    if (item.value > 0) stops.push(`${color} ${from}deg ${(acc / total) * 360}deg`);
    const line = document.createElement('div');
    line.title = `${item.label}：${item.value}`;
    const dot = document.createElement('i');
    dot.style.background = color;
    const label = document.createElement('span');
    label.textContent = item.label;
    const count = document.createElement('b');
    count.textContent = String(item.value);
    line.append(dot, label, count);
    legend.appendChild(line);
  });
  ring.style.background = `conic-gradient(${stops.join(',')})`;
  const center = document.createElement('div');
  center.className = 'center';
  const totalEl = document.createElement('b');
  totalEl.textContent = String(total);
  const totalLabel = document.createElement('span');
  totalLabel.textContent = '玩家';
  center.append(totalEl, totalLabel);
  ring.appendChild(center);
  wrap.append(ring, legend);
  el.appendChild(wrap);
}

function levelBuckets(): ChartItem[] {
  const buckets = [0, 0, 0, 0, 0];
  for (const r of rows) {
    const lv = levelFromTotalXp(Number(r.total_xp) || 0);
    buckets[lv <= 5 ? 0 : lv <= 10 ? 1 : lv <= 15 ? 2 : lv <= 20 ? 3 : 4]++;
  }
  return ['1-5', '6-10', '11-15', '16-20', '21+'].map((label, i) => ({ label, value: buckets[i] }));
}

function activeBuckets(): ChartItem[] {
  const buckets = [0, 0, 0, 0];
  const now = Date.now();
  for (const r of rows) {
    const t = new Date(r.updated_at).getTime();
    if (Number.isNaN(t)) continue;
    const days = Math.max(0, Math.floor((now - t) / 86400000));
    buckets[days === 0 ? 0 : days <= 3 ? 1 : days <= 7 ? 2 : 3]++;
  }
  return ['24小时内', '1-3天', '4-7天', '7天以上'].map((label, i) => ({ label, value: buckets[i] }));
}

function timeBuckets(): ChartItem[] {
  const buckets = [0, 0, 0, 0];
  for (const r of rows) {
    const s = Math.max(0, Number(r.play_seconds) || 0);
    buckets[s < 3600 ? 0 : s < 21600 ? 1 : s < 86400 ? 2 : 3]++;
  }
  return ['<1小时', '1-6小时', '6-24小时', '>24小时'].map((label, i) => ({ label, value: buckets[i] }));
}

function topFive(field: 'total_xp' | 'kills'): ChartItem[] {
  return [...rows]
    .sort((a, b) => (Number(b[field]) || 0) - (Number(a[field]) || 0))
    .slice(0, 5)
    .map((r) => ({ label: r.display_name, value: Math.max(0, Number(r[field]) || 0) }));
}

function renderCharts(): void {
  renderVBars('chart-level', levelBuckets());
  renderDonut('chart-active', activeBuckets());
  renderHBars('chart-xp', topFive('total_xp'));
  renderHBars('chart-kills', topFive('kills'));
  renderVBars('chart-time', timeBuckets());
}

$('toggle-charts').addEventListener('click', () => {
  const hiddenNow = $('charts').classList.toggle('hidden');
  $('toggle-charts').textContent = hiddenNow ? '展开图表' : '收起图表';
});

// ---------- Supabase Auth 登录 ----------

function normalizeEmail(input: string): string {
  const v = input.trim().toLowerCase();
  return v === 'opmax' ? 'opmax@gmail.com' : v;
}

async function login(): Promise<void> {
  const email = normalizeEmail(($('admin-user') as HTMLInputElement).value);
  const password = ($('admin-pass') as HTMLInputElement).value;
  const msg = $('login-msg');
  msg.textContent = '登录中…';
  try {
    const res = await fetch(`${CLOUD.supabaseUrl}/auth/v1/token?grant_type=password`, {
      method: 'POST',
      headers: { apikey: CLOUD.supabaseKey, 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password }),
    });
    if (!res.ok) throw new Error('账号或密码错误');
    const j = await res.json() as { access_token?: string; user?: { id?: string; email?: string } };
    const uid = j.user?.id ?? '';
    if (!j.access_token || !ADMIN_IDS.includes(uid)) throw new Error('该账号不是管理员');
    adminEmail = j.user?.email || email;
    sessionStorage.setItem(SESSION_KEY, JSON.stringify({
      token: j.access_token, uid, email: adminEmail, password,
    }));
    msg.textContent = '';
    showDash();
    void loadRows();
  } catch (err) {
    msg.textContent = err instanceof Error ? err.message : String(err);
  }
}

function restoreSession(): boolean {
  try {
    const raw = sessionStorage.getItem(SESSION_KEY);
    if (!raw) return false;
    const s = JSON.parse(raw) as { token: string; uid: string; email: string };
    if (!s.token || !ADMIN_IDS.includes(s.uid)) return false;
    adminEmail = s.email;
    return true;
  } catch {
    return false;
  }
}

function showDash(): void {
  $('loginview').classList.add('hidden');
  $('dashview').classList.remove('hidden');
  $('who').textContent = adminEmail;
}

function logout(): void {
  sessionStorage.removeItem(SESSION_KEY);
  $('dashview').classList.add('hidden');
  $('loginview').classList.remove('hidden');
  ($('admin-pass') as HTMLInputElement).value = '';
  $('login-msg').textContent = '';
}

/** 从会话读取本管理员登录时保存的密码(仅本机本会话,Supabase 不存明文) */
function savedPassword(): string {
  try {
    return String((JSON.parse(sessionStorage.getItem(SESSION_KEY) || '{}') as { password?: string }).password ?? '');
  } catch { return ''; }
}

function viewPassword(): void {
  const pw = savedPassword();
  void dialog({
    title: '查看管理员密码',
    text: pw
      ? `当前会话使用的管理员密码：\n\n${pw}\n\n（仅本机本会话可见；Supabase 服务端只保存哈希，无法找回明文。）`
      : '当前会话没有保存密码记录。请退出后重新登录，即可在本机查看。',
    confirmText: '知道了',
  });
}

async function changePassword(): Promise<void> {
  const current = savedPassword();
  const next = await dialog({
    title: '修改管理员密码',
    text: current
      ? `当前密码：${current}\n请输入新密码（至少 6 位）。修改后请使用新密码登录。`
      : '请输入新密码（至少 6 位）。修改后请使用新密码登录。',
    input: '',
    inputType: 'password',
    inputPlaceholder: '新密码',
    confirmText: '确认修改',
    validate: (v) => (v.length >= 6 ? '' : '新密码至少 6 位'),
  });
  if (next === null) return;
  const again = await dialog({
    title: '确认新密码',
    text: '请再次输入新密码以确认。',
    input: '',
    inputType: 'password',
    inputPlaceholder: '再次输入新密码',
    confirmText: '提交',
    validate: (v) => (v === next ? '' : '两次输入的密码不一致'),
  });
  if (again === null) return;
  try {
    const c = loadConfig();
    const token = (JSON.parse(sessionStorage.getItem(SESSION_KEY) || '{}') as { token?: string }).token || '';
    if (!token) throw new Error('登录已过期,请重新登录');
    const res = await fetch(`${c.supabaseUrl}/auth/v1/user`, {
      method: 'PUT',
      headers: { apikey: c.supabaseKey, Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: next }),
    });
    if (!res.ok) throw new Error(`修改失败(${res.status}) ${(await res.text()).slice(0, 120)}`);
    // 同步更新本地保存的密码,方便下次查看
    const s = JSON.parse(sessionStorage.getItem(SESSION_KEY) || '{}') as Record<string, unknown>;
    s.password = next;
    sessionStorage.setItem(SESSION_KEY, JSON.stringify(s));
    setMsg('密码已修改,请使用新密码登录', true);
    void dialog({ title: '修改成功', text: '密码已更新。为确保安全,即将退出,请用新密码重新登录。', confirmText: '好的' });
    logout();
  } catch (err) {
    setMsg(err instanceof Error ? err.message : String(err));
  }
}

$('loginform').addEventListener('submit', (e) => {
  e.preventDefault();
  void login();
});
$('logout').addEventListener('click', logout);
$('view-pass').addEventListener('click', viewPassword);
$('change-pass').addEventListener('click', () => void changePassword());

// ---------- 数据 ----------

async function supa(method: string, path: string, body?: unknown): Promise<unknown> {
  const token = (() => {
    try {
      return (JSON.parse(sessionStorage.getItem(SESSION_KEY) || '{}') as { token?: string }).token || '';
    } catch {
      return '';
    }
  })();
  if (!token) throw new Error('登录已过期,请重新登录');
  const res = await fetch(CLOUD.supabaseUrl + path, {
    method,
    headers: {
      apikey: CLOUD.supabaseKey,
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      ...(body !== undefined ? { Prefer: 'return=representation' } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  if (!res.ok) throw new Error(`${res.status} ${(await res.text()).slice(0, 160)}`);
  const text = await res.text();
  return text ? JSON.parse(text) : null;
}

async function loadRows(): Promise<void> {
  setMsg('加载中…');
  try {
    const data = await supa(
      'GET',
      '/rest/v1/profiles?select=id,display_name,total_xp,play_seconds,kills,updated_at,save&order=total_xp.desc&limit=200',
    ) as ProfileRow[];
    rows = Array.isArray(data) ? data : [];
    render();
    renderCharts();
    setMsg(`已加载 ${rows.length} 名玩家`, true);
  } catch (err) {
    setMsg(err instanceof Error ? err.message : String(err));
  }
}

function petalChip(p: CloudPetal | null): HTMLElement {
  const chip = document.createElement('span');
  chip.className = 'petal-chip';
  if (!p) {
    chip.textContent = '空';
    chip.classList.add('empty');
    return chip;
  }
  chip.style.background = RARITY_COLORS[p.rarity] ?? '#8a8f95';
  chip.textContent = `${petalExists(p.id) ? getPetal(p.id).name : p.id}·${rarityName(p.rarity)}`;
  chip.title = chip.textContent;
  return chip;
}

function showInventory(row: ProfileRow): void {
  $('inv-title').textContent = `${row.display_name} 的背包`;
  const body = $('inv-body');
  body.replaceChildren();
  if (!row.save) {
    const empty = document.createElement('div');
    empty.className = 'chart-empty';
    empty.textContent = '该玩家尚未上传背包数据';
    body.appendChild(empty);
  } else {
    const counts = new Map<string, { p: CloudPetal; n: number }>();
    for (const p of row.save.inv) {
      if (!p) continue;
      const k = `${p.id}:${p.rarity}`;
      const cur = counts.get(k);
      if (cur) cur.n++;
      else counts.set(k, { p, n: 1 });
    }
    const addSection = (title: string, note: string): HTMLElement => {
      const sec = document.createElement('section');
      const h = document.createElement('h4');
      h.textContent = title;
      const n = document.createElement('div');
      n.className = 'inv-note';
      n.textContent = note;
      sec.append(h, n);
      body.appendChild(sec);
      return sec;
    };
    const invSec = addSection('背包', `共 ${row.save.inv.length} 个花瓣`);
    const sorted = [...counts.values()].sort((a, b) => b.p.rarity - a.p.rarity);
    if (!sorted.length) {
      const none = document.createElement('div');
      none.className = 'chart-empty';
      none.textContent = '背包为空';
      invSec.appendChild(none);
    }
    for (const { p, n } of sorted) {
      const chip = petalChip(p);
      chip.textContent += ` ×${n}`;
      invSec.appendChild(chip);
    }
    const slotSec = addSection('主槽', '当前装备的花瓣');
    if (!row.save.slotsList.length) {
      const none = document.createElement('div');
      none.className = 'chart-empty';
      none.textContent = '无装备';
      slotSec.appendChild(none);
    }
    for (const p of row.save.slotsList) slotSec.appendChild(petalChip(p));
    const subSec = addSection('副槽', '备用装备');
    if (!row.save.subSlotsList.length) {
      const none = document.createElement('div');
      none.className = 'chart-empty';
      none.textContent = '无装备';
      subSec.appendChild(none);
    }
    for (const p of row.save.subSlotsList) subSec.appendChild(petalChip(p));
  }
  $('inventory-modal').classList.remove('hidden');
}

$('inv-close').addEventListener('click', () => $('inventory-modal').classList.add('hidden'));
$('inventory-modal').addEventListener('click', (e) => {
  if (e.target === $('inventory-modal')) $('inventory-modal').classList.add('hidden');
});

function render(): void {
  const keyword = ($('search') as HTMLInputElement).value.trim().toLowerCase();
  const shown = keyword ? rows.filter((r) => r.display_name.toLowerCase().includes(keyword)) : rows;

  $('st-players').textContent = String(rows.length);
  $('st-xp').textContent = rows.reduce((n, r) => n + (Number(r.total_xp) || 0), 0).toLocaleString('zh-CN');
  $('st-time').textContent = fmtUptime(rows.reduce((n, r) => n + (Number(r.play_seconds) || 0), 0));
  $('st-kills').textContent = rows.reduce((n, r) => n + (Number(r.kills) || 0), 0).toLocaleString('zh-CN');

  const tbody = $('rows');
  tbody.innerHTML = '';
  if (!shown.length) {
    tbody.innerHTML = `<tr><td colspan="7">${keyword ? '没有匹配的玩家' : '暂无玩家数据'}</td></tr>`;
    return;
  }
  for (const row of shown) {
    const tr = document.createElement('tr');
    tr.innerHTML =
      `<td>${escapeHtml(row.display_name)}</td><td>${levelFromTotalXp(Number(row.total_xp) || 0)}</td>` +
      `<td>${(Number(row.total_xp) || 0).toLocaleString('zh-CN')}</td>` +
      `<td>${fmtUptime(Number(row.play_seconds) || 0)}</td><td>${row.kills}</td>` +
      `<td>${fmtTime(row.updated_at)}</td>`;
    const td = document.createElement('td');
    addBtn(td, '背包', () => showInventory(row));
    addBtn(td, '改经验', () => void editProfile(row, 'total_xp', '累计经验', row.total_xp));
    addBtn(td, '改时长', () => void editProfile(row, 'play_seconds', '游玩时长(秒)', row.play_seconds));
    addBtn(td, '改击杀', () => void editProfile(row, 'kills', '击杀数', row.kills));
    addBtn(td, '重置', () => void resetProfile(row));
    addBtn(td, '删除', () => void deletePlayer(row), true);
    tr.appendChild(td);
    tbody.appendChild(tr);
  }
}

function addBtn(parent: HTMLElement, label: string, fn: () => void, danger = false): void {
  const b = document.createElement('button');
  b.className = `act${danger ? ' danger' : ''}`;
  b.textContent = label;
  b.addEventListener('click', fn);
  parent.appendChild(b);
}

async function editProfile(
  row: ProfileRow,
  field: 'total_xp' | 'play_seconds' | 'kills',
  label: string,
  current: number,
): Promise<void> {
  const input = await dialog({
    title: '修改玩家数据',
    text: `设置 ${row.display_name} 的${label}`,
    input: String(current),
    inputType: 'number',
    confirmText: '保存',
    hint: field === 'total_xp'
      ? (v) => {
        const xp = Number(v);
        return Number.isFinite(xp)
          ? `按经验曲线换算:当前输入对应等级 ${levelFromTotalXp(xp)}（等级不单独保存）`
          : '按经验曲线换算:请输入有效经验值';
      }
      : undefined,
    validate: (v) => (/^-?\d+(\.\d+)?$/.test(v.trim()) ? '' : '请输入有效数字'),
  });
  if (input === null) return;
  const num = Math.max(0, Math.round(Number(input) || 0));
  try {
    const out = await supa('PATCH', `/rest/v1/profiles?id=eq.${encodeURIComponent(row.id)}`, {
      [field]: num,
      updated_at: new Date().toISOString(),
    });
    if (Array.isArray(out) && out.length === 0) throw new Error('没有权限修改该玩家');
    setMsg(`已修改 ${row.display_name} 的${label}`, true);
    await loadRows();
  } catch (err) {
    setMsg(err instanceof Error ? err.message : String(err));
  }
}

async function resetProfile(row: ProfileRow): Promise<void> {
  const ok = await dialog({
    title: '重置战绩',
    text: `确定重置 ${row.display_name} 的战绩?\n经验、时长、击杀将清零,等级随经验回到 1 级,此操作不可恢复。`,
    confirmText: '确认重置',
    danger: true,
  });
  if (ok === null) return;
  try {
    const out = await supa('PATCH', `/rest/v1/profiles?id=eq.${encodeURIComponent(row.id)}`, {
      total_xp: 0, play_seconds: 0, kills: 0, updated_at: new Date().toISOString(),
    });
    if (Array.isArray(out) && out.length === 0) throw new Error('没有权限修改该玩家');
    setMsg(`已重置 ${row.display_name}`, true);
    await loadRows();
  } catch (err) {
    setMsg(err instanceof Error ? err.message : String(err));
  }
}

async function deletePlayer(row: ProfileRow): Promise<void> {
  const pw = await dialog({
    title: '验证管理员密码',
    text: `删除玩家 ${row.display_name} 需要验证管理员密码（${adminEmail}）：`,
    input: '',
    inputType: 'password',
    inputPlaceholder: '管理员密码',
    confirmText: '验证',
    validate: (v) => (v ? '' : '请输入管理员密码'),
  });
  if (pw === null) return;
  try {
    const res = await fetch(`${CLOUD.supabaseUrl}/auth/v1/token?grant_type=password`, {
      method: 'POST',
      headers: { apikey: CLOUD.supabaseKey, 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: adminEmail, password: pw }),
    });
    if (!res.ok) {
      setMsg('管理员密码错误，删除已取消');
      return;
    }
    const ok = await dialog({
      title: '确认删除',
      text: `确认删除 ${row.display_name}?\n账号与战绩将一并移除,不可恢复!`,
      confirmText: '确认删除',
      danger: true,
    });
    if (ok === null) return;
    const out = await supa('DELETE', `/rest/v1/profiles?id=eq.${encodeURIComponent(row.id)}`);
    if (Array.isArray(out) && out.length === 0) throw new Error('没有权限删除该玩家');
    setMsg(`已删除 ${row.display_name}`, true);
    await loadRows();
  } catch (err) {
    setMsg(err instanceof Error ? err.message : String(err));
  }
}

$('refresh').addEventListener('click', () => void loadRows());
$('search').addEventListener('input', render);

if (restoreSession()) {
  showDash();
  void loadRows();
}
