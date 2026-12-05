// glorr 管理后台:适配当前纯前端架构(Supabase 云端 + GitHub 仓库存档 + 本机存档)
// 只读模式使用内置 publishable key;管理模式需管理员输入 service_role key,仅存本机。
import { START_KIT } from '@/data/rules';
import { loadConfig } from '@/cloud/cloud';

const $ = (id: string) => document.getElementById(id)!;
const CLOUD = loadConfig();
const SERVICE_KEY = 'glorr.admin.serviceKey';

let manageKey = localStorage.getItem(SERVICE_KEY) || '';
let manageMode = !!manageKey;
const logs: { time: number; text: string }[] = [];

interface ProfileRow {
  id: string;
  display_name: string;
  level: number;
  total_xp: number;
  play_seconds: number;
  kills: number;
  updated_at: string;
}

function apiKey(): string {
  return manageMode ? manageKey : CLOUD.supabaseKey;
}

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

function log(text: string): void {
  logs.unshift({ time: Date.now(), text });
  const ul = $('loglist');
  ul.innerHTML = '';
  for (const entry of logs.slice(0, 40)) {
    const li = document.createElement('li');
    const t = document.createElement('time');
    t.textContent = fmtTime(entry.time);
    li.append(t, document.createTextNode(entry.text));
    ul.appendChild(li);
  }
}

function updateModeUi(): void {
  $('dash-who').textContent = manageMode ? '管理模式 · 可编辑云端数据' : '只读模式 · 公开排行榜数据';
  $('btn-admin-mode').textContent = manageMode ? '退出管理模式' : '切换管理模式';
  $('dash-logout').classList.toggle('hidden', !manageMode);
  $('cloud-note').textContent = manageMode
    ? '管理模式：可修改云端玩家等级/经验/时长/击杀，或删除玩家。操作直接写入 Supabase。'
    : '当前为只读模式：可查看公开排行榜。点击「切换管理模式」并输入 Supabase service_role key（仅存本机）后，可编辑或删除云端玩家。';
}

async function supa(method: string, path: string, body?: unknown): Promise<unknown> {
  const key = apiKey();
  const headers: Record<string, string> = {
    apikey: key,
    Authorization: `Bearer ${key}`,
    'Content-Type': 'application/json',
  };
  const res = await fetch(CLOUD.supabaseUrl + path, {
    method,
    headers,
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  if (!res.ok) throw new Error(`${res.status} ${(await res.text()).slice(0, 160)}`);
  const text = await res.text();
  return text ? JSON.parse(text) : null;
}

// ---------- 云端玩家 ----------

async function loadCloud(): Promise<void> {
  const msg = $('cloud-msg');
  msg.textContent = '加载中…';
  msg.className = 'msg';
  try {
    const rows = await supa(
      'GET',
      '/rest/v1/profiles?select=id,display_name,level,total_xp,play_seconds,kills,updated_at&order=total_xp.desc&limit=200',
    ) as ProfileRow[];
    const data = Array.isArray(rows) ? rows : [];
    renderCloud(data);
    msg.textContent = `已加载 ${data.length} 名云端玩家`;
    msg.className = 'msg ok-text';
  } catch (err) {
    msg.textContent = err instanceof Error ? err.message : String(err);
    msg.className = 'msg';
  }
}

function renderCloud(rows: ProfileRow[]): void {
  const keyword = ($('cloud-search') as HTMLInputElement).value.trim().toLowerCase();
  const shown = keyword ? rows.filter((r) => r.display_name.toLowerCase().includes(keyword)) : rows;

  $('st-players').textContent = String(rows.length);
  $('st-xp').textContent = rows.reduce((sum, r) => sum + (Number(r.total_xp) || 0), 0).toLocaleString('zh-CN');
  $('st-time').textContent = fmtUptime(rows.reduce((sum, r) => sum + (Number(r.play_seconds) || 0), 0));
  $('st-kills').textContent = rows.reduce((sum, r) => sum + (Number(r.kills) || 0), 0).toLocaleString('zh-CN');

  const tbody = document.querySelector('#cloudtable tbody')!;
  tbody.innerHTML = '';
  if (shown.length === 0) {
    tbody.innerHTML = `<tr><td colspan="7">${keyword ? '没有匹配的玩家' : '云端还没有玩家数据'}</td></tr>`;
    return;
  }
  for (const row of shown) {
    const tr = document.createElement('tr');
    tr.innerHTML =
      `<td>${escapeHtml(row.display_name)}</td><td>${row.level}</td>` +
      `<td>${(Number(row.total_xp) || 0).toLocaleString('zh-CN')}</td>` +
      `<td>${fmtUptime(Number(row.play_seconds) || 0)}</td><td>${row.kills}</td>` +
      `<td>${fmtTime(row.updated_at)}</td>`;
    const td = document.createElement('td');
    if (manageMode) {
      addBtn(td, '改等级', '', () => void editProfile(row, 'level', '等级(1-200)', row.level));
      addBtn(td, '改经验', '', () => void editProfile(row, 'total_xp', '累计经验', row.total_xp));
      addBtn(td, '改时长', '', () => void editProfile(row, 'play_seconds', '游玩时长(秒)', row.play_seconds));
      addBtn(td, '改击杀', '', () => void editProfile(row, 'kills', '击杀数', row.kills));
      addBtn(td, '重置', '', () => void resetProfile(row));
      addBtn(td, '删除玩家', 'danger', () => void deletePlayer(row));
    } else {
      td.textContent = '只读';
    }
    tr.appendChild(td);
    tbody.appendChild(tr);
  }
}

function addBtn(parent: HTMLElement, label: string, cls: string, fn: () => void): void {
  const b = document.createElement('button');
  b.className = `actbtn ${cls}`.trim();
  b.textContent = label;
  b.addEventListener('click', fn);
  parent.appendChild(b);
}

function escapeHtml(s: string): string {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
}

async function editProfile(row: ProfileRow, field: 'level' | 'total_xp' | 'play_seconds' | 'kills', label: string, current: number): Promise<void> {
  const input = window.prompt(`设置 ${row.display_name} 的${label}`, String(current));
  if (input === null) return;
  const num = Math.max(0, Math.round(Number(input) || 0));
  try {
    await supa('PATCH', `/rest/v1/profiles?id=eq.${encodeURIComponent(row.id)}`, {
      [field]: field === 'level' ? Math.max(1, num) : num,
      updated_at: new Date().toISOString(),
    });
    log(`修改 ${row.display_name} 的${label}为 ${num}`);
    await loadCloud();
  } catch (err) {
    window.alert(err instanceof Error ? err.message : String(err));
  }
}

async function resetProfile(row: ProfileRow): Promise<void> {
  if (!window.confirm(`重置 ${row.display_name} 的云端战绩?`)) return;
  try {
    await supa('PATCH', `/rest/v1/profiles?id=eq.${encodeURIComponent(row.id)}`, {
      level: 1, total_xp: 0, play_seconds: 0, kills: 0, updated_at: new Date().toISOString(),
    });
    log(`重置 ${row.display_name} 的云端战绩`);
    await loadCloud();
  } catch (err) {
    window.alert(err instanceof Error ? err.message : String(err));
  }
}

async function deletePlayer(row: ProfileRow): Promise<void> {
  if (!window.confirm(`删除云端玩家 ${row.display_name}?账号与战绩将一并移除,不可恢复!`)) return;
  try {
    // profiles.id 即 auth.users.id,删除用户会级联删除档案
    await supa('DELETE', `/auth/v1/users/${encodeURIComponent(row.id)}`);
    log(`删除云端玩家 ${row.display_name}`);
    await loadCloud();
  } catch (err) {
    window.alert(err instanceof Error ? err.message : String(err));
  }
}

// ---------- 管理模式切换 ----------

$('btn-admin-mode').addEventListener('click', () => {
  if (manageMode) {
    manageMode = false;
    manageKey = '';
    localStorage.removeItem(SERVICE_KEY);
    updateModeUi();
    log('已退出管理模式');
    void loadCloud();
    return;
  }
  const input = window.prompt('输入 Supabase service_role key（仅存本机浏览器，不会上传）');
  if (!input || !input.trim()) return;
  const candidate = input.trim();
  void (async () => {
    try {
      const res = await fetch(`${CLOUD.supabaseUrl}/rest/v1/profiles?select=id&limit=1`, {
        headers: { apikey: candidate, Authorization: `Bearer ${candidate}` },
      });
      if (!res.ok) throw new Error(`密钥验证失败 (${res.status})`);
      manageKey = candidate;
      manageMode = true;
      localStorage.setItem(SERVICE_KEY, manageKey);
      updateModeUi();
      log('已切换到管理模式');
      await loadCloud();
      renderLocal();
    } catch (err) {
      window.alert(err instanceof Error ? err.message : String(err));
    }
  })();
});

$('dash-logout').addEventListener('click', () => $('btn-admin-mode').click());
$('cloud-refresh').addEventListener('click', () => void loadCloud());
$('cloud-search').addEventListener('keydown', (e) => {
  if ((e as KeyboardEvent).key === 'Enter') void loadCloud();
});

// ---------- GitHub 仓库存档 ----------

const GH_TOKEN_KEY = 'glorr.admin.ghToken';
const GH_REPO_KEY = 'glorr.admin.ghRepo';
const GH_DIR = 'glorr-saves';

function ghB64(s: string): string {
  const bytes = new TextEncoder().encode(s);
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}
function ghB64d(s: string): string {
  const bin = atob(s.replace(/\s/g, ''));
  const u = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
  return new TextDecoder().decode(u);
}
function ghUrl(repo: string, path: string): string {
  return `https://api.github.com/repos/${repo}/contents/${path.split('/').map(encodeURIComponent).join('/')}`;
}
function ghHeaders(token: string, json = false): Record<string, string> {
  const h: Record<string, string> = { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json' };
  if (json) h['content-type'] = 'application/json';
  return h;
}
async function ghList(token: string, repo: string): Promise<{ name: string; path: string; sha: string }[]> {
  const res = await fetch(ghUrl(repo, GH_DIR), { headers: ghHeaders(token) });
  if (res.status === 404) return [];
  if (!res.ok) throw new Error(`列目录失败(${res.status})`);
  const arr = await res.json() as { name: string; path: string; sha: string; type: string }[];
  return arr.filter((x) => x.type === 'file' && x.name.endsWith('.json'));
}
async function ghRead(token: string, repo: string, path: string): Promise<Record<string, unknown>> {
  const res = await fetch(ghUrl(repo, path), { headers: ghHeaders(token) });
  if (!res.ok) throw new Error(`读取失败(${res.status})`);
  const j = await res.json() as { content?: string };
  if (!j.content) throw new Error('文件无内容');
  return JSON.parse(ghB64d(j.content)) as Record<string, unknown>;
}
async function ghWrite(token: string, repo: string, path: string, obj: unknown, sha?: string): Promise<void> {
  const body: Record<string, unknown> = { message: `glorr admin: ${path}`, content: ghB64(JSON.stringify(obj, null, 2)) };
  if (sha) body.sha = sha;
  const res = await fetch(ghUrl(repo, path), { method: 'PUT', headers: ghHeaders(token, true), body: JSON.stringify(body) });
  if (!res.ok) throw new Error(`写入失败(${res.status}) ${await res.text()}`);
}
async function ghDelete(token: string, repo: string, path: string, sha: string): Promise<void> {
  const res = await fetch(ghUrl(repo, path), {
    method: 'DELETE',
    headers: ghHeaders(token, true),
    body: JSON.stringify({ message: `glorr admin delete: ${path}`, sha }),
  });
  if (!res.ok) throw new Error(`删除失败(${res.status})`);
}

function setGhMsg(text: string, kind: 'ok' | 'err' | '' = ''): void {
  const el = $('gh-msg');
  el.textContent = text;
  el.className = `msg${kind ? ` ${kind === 'ok' ? 'ok-text' : ''}` : ''}`;
}

async function loadGh(): Promise<void> {
  const token = ($('gh-token') as HTMLInputElement).value.trim();
  const repo = ($('gh-repo') as HTMLInputElement).value.trim() || 'apple-PC/glorr';
  if (!token) {
    setGhMsg('请填写 GitHub Token(需 contents 读写权限)', 'err');
    return;
  }
  localStorage.setItem(GH_TOKEN_KEY, token);
  localStorage.setItem(GH_REPO_KEY, repo);
  setGhMsg('加载中…');
  try {
    const entries = await ghList(token, repo);
    const tbody = document.querySelector('#ghtable tbody')!;
    tbody.innerHTML = '';
    if (entries.length === 0) {
      tbody.innerHTML = '<tr><td colspan="7">仓库里还没有存档(游玩端 /account 上传后出现)</td></tr>';
      setGhMsg('无存档文件');
      return;
    }
    for (const entry of entries) {
      const data = await ghRead(token, repo, entry.path);
      const name = String(data.name ?? entry.name.replace(/\.json$/, ''));
      const lv = Number(data.level ?? 1);
      const xp = Number(data.xp ?? 0);
      const kills = Number(data.kills ?? 0);
      const inv = Array.isArray(data.inv) ? (data.inv as unknown[]) : [];
      const slots = Array.isArray(data.slotsList) ? (data.slotsList as unknown[]).filter(Boolean) : [];
      const upd = Number(data.updatedAt ?? 0);
      const tr = document.createElement('tr');
      tr.innerHTML = `<td>${escapeHtml(name)}</td><td>${lv}</td><td>${xp}</td><td>${kills}</td><td>${inv.length + slots.length}</td><td>${fmtTime(upd)}</td>`;
      const td = document.createElement('td');
      addBtn(td, '改等级', '', () => {
        const v = window.prompt(`设置 ${name} 的等级(1-200)`, String(lv));
        if (!v) return;
        const n = Math.max(1, Math.min(200, Math.round(Number(v) || 1)));
        void (async () => {
          try {
            await ghWrite(token, repo, entry.path, { ...data, level: n, updatedAt: Date.now() }, entry.sha);
            log(`修改仓库存档 ${name} 等级为 ${n}`);
            await loadGh();
          } catch (err) {
            setGhMsg(err instanceof Error ? err.message : String(err), 'err');
          }
        })();
      });
      addBtn(td, '重置存档', 'danger', () => {
        if (!window.confirm(`重置 ${name} 的仓库存档?`)) return;
        void (async () => {
          try {
            await ghWrite(token, repo, entry.path, {
              name, level: 1, xp: 0, kills: 0,
              inv: START_KIT.map((id) => ({ id, rarity: 0 })),
              slotsList: [], updatedAt: Date.now(),
            }, entry.sha);
            log(`重置仓库存档 ${name}`);
            await loadGh();
          } catch (err) {
            setGhMsg(err instanceof Error ? err.message : String(err), 'err');
          }
        })();
      });
      addBtn(td, '删除', 'danger', () => {
        if (!window.confirm(`删除仓库中的 ${name} 存档?此操作不可恢复!`)) return;
        void (async () => {
          try {
            await ghDelete(token, repo, entry.path, entry.sha);
            log(`删除仓库存档 ${name}`);
            await loadGh();
          } catch (err) {
            setGhMsg(err instanceof Error ? err.message : String(err), 'err');
          }
        })();
      });
      tr.appendChild(td);
      tbody.appendChild(tr);
    }
    setGhMsg(`已加载 ${entries.length} 份存档`, 'ok');
    log(`加载 GitHub 仓库存档 ${entries.length} 份`);
  } catch (err) {
    setGhMsg(err instanceof Error ? err.message : String(err), 'err');
  }
}

// ---------- 本机存档 ----------

interface LocalUser {
  name: string;
  level?: number;
  xp?: number;
  kills?: number;
  inv?: { id: string; rarity: number }[];
  slotsList?: ({ id: string; rarity: number } | null)[];
}

function localUsers(): Record<string, LocalUser> {
  try {
    const obj = JSON.parse(localStorage.getItem('glorr.users') || '{}') as Record<string, LocalUser>;
    return obj && typeof obj === 'object' ? obj : {};
  } catch {
    return {};
  }
}

function renderLocal(): void {
  const users = localUsers();
  const names = Object.keys(users);
  const cur = localStorage.getItem('glorr.currentAccount') || '';
  const tbody = document.querySelector('#localtable tbody')!;
  tbody.innerHTML = '';
  if (names.length === 0) {
    tbody.innerHTML = '<tr><td colspan="6">本机还没有账号(游玩端 /account 注册后会出现在这里)</td></tr>';
    return;
  }
  for (const name of names) {
    const u = users[name];
    const isCur = name === cur;
    const inv = Array.isArray(u.inv) ? u.inv : [];
    const slots = Array.isArray(u.slotsList) ? u.slotsList.filter(Boolean) : [];
    const tr = document.createElement('tr');
    tr.innerHTML =
      `<td>${escapeHtml(name)}${isCur ? ' <span class="tag admin">当前</span>' : ''}</td>` +
      `<td>${u.level ?? 1}</td><td>${u.xp ?? 0}</td><td>${u.kills ?? 0}</td><td>${inv.length + slots.length}</td>`;
    const td = document.createElement('td');
    addBtn(td, '设为当前', '', () => {
      localStorage.setItem('glorr.currentAccount', name);
      localStorage.setItem('glorr.save', JSON.stringify({
        level: u.level ?? 1, xp: u.xp ?? 0, kills: u.kills ?? 0,
        inv: u.inv ?? START_KIT.map((id) => ({ id, rarity: 0 })),
        slotsList: u.slotsList ?? [],
      }));
      log(`切换本机账号为 ${name}`);
      renderLocal();
    });
    addBtn(td, '清空存档', 'danger', () => {
      if (!window.confirm(`清空 ${name} 的本机存档?`)) return;
      u.level = 1; u.xp = 0; u.kills = 0;
      u.inv = START_KIT.map((id) => ({ id, rarity: 0 }));
      u.slotsList = [];
      localStorage.setItem('glorr.users', JSON.stringify(users));
      if (isCur) localStorage.removeItem('glorr.save');
      log(`清空本机存档 ${name}`);
      renderLocal();
    });
    addBtn(td, '删除', 'danger', () => {
      if (!window.confirm(`删除本机账号 ${name}?此操作不可恢复!`)) return;
      delete users[name];
      localStorage.setItem('glorr.users', JSON.stringify(users));
      if (isCur) localStorage.removeItem('glorr.currentAccount');
      log(`删除本机账号 ${name}`);
      renderLocal();
    });
    tr.appendChild(td);
    tbody.appendChild(tr);
  }
}

// ---------- 启动 ----------

const ghTokenEl = document.getElementById('gh-token') as HTMLInputElement | null;
const ghRepoEl = document.getElementById('gh-repo') as HTMLInputElement | null;
if (ghTokenEl) ghTokenEl.value = localStorage.getItem(GH_TOKEN_KEY) || '';
if (ghRepoEl) ghRepoEl.value = localStorage.getItem(GH_REPO_KEY) || 'apple-PC/glorr';
document.getElementById('gh-load')?.addEventListener('click', () => void loadGh());

updateModeUi();
renderLocal();
void loadCloud();
log('管理后台已就绪');
