// glorr 云端账户/排行榜适配层。
// 支持 Supabase 与 Firebase 的公开 Web 配置;不把任何密钥写进源码。
// 没有配置时所有函数明确返回未配置状态,UI 会提示用户,不会伪造云端数据。
// 等级不落库:云端只保存累计经验,读取时用同一条曲线换算等级。
import { levelFromTotalXp } from '@/data/rules';
export type CloudProvider = 'none' | 'supabase' | 'firebase';

export interface CloudConfig {
  provider: CloudProvider;
  supabaseUrl: string;
  supabaseKey: string;
  firebaseApiKey: string;
  firebaseProjectId: string;
  firebaseAppId: string;
}

export interface CloudSession {
  provider: Exclude<CloudProvider, 'none'>;
  accessToken: string;
  /** Supabase 刷新令牌:access_token 过期后用它换取新会话,避免隔天回来 JWT expired */
  refreshToken?: string;
  /** access_token 到期时间(毫秒时间戳);接近到期时主动刷新 */
  expiresAt?: number;
  userId: string;
  name: string;
  email: string;
}

export interface ProfileStats {
  level: number;
  totalXp: number;
  playSeconds: number;
  kills: number;
}

export type BoardSort = 'totalXp' | 'playSeconds' | 'kills';

export interface LeaderRow extends ProfileStats {
  uid: string;
  name: string;
}

export interface CloudPetal {
  id: string;
  rarity: number;
}

export interface CloudSave {
  inv: CloudPetal[];
  slotsList: (CloudPetal | null)[];
  subSlotsList: (CloudPetal | null)[];
}

export interface CloudProfile extends ProfileStats {
  name: string;
  save: CloudSave | null;
}

const SESSION_KEY = 'glorr.cloud.session';

// 内置公共配置:这是可公开的 publishable key(受 RLS 保护),写进前端让所有玩家自动连上云端。
// 玩家端不提供任何后端地址或密钥的查看/修改入口。
const DEFAULT: CloudConfig = {
  provider: 'supabase',
  supabaseUrl: 'https://pbqagxmxkqgzcgqmreak.supabase.co',
  supabaseKey: 'sb_publishable_0FbghoO0UA2oNTpQnVRncw_F8QbMDqc',
  firebaseApiKey: '', firebaseProjectId: '', firebaseAppId: '',
};

const EMPTY: CloudConfig = {
  provider: 'none', supabaseUrl: '', supabaseKey: '',
  firebaseApiKey: '', firebaseProjectId: '', firebaseAppId: '',
};

export function loadConfig(): CloudConfig {
  return { ...DEFAULT };
}

/** 兼容旧调用:云端配置固定为内置值,玩家端不再允许修改 */
export function saveConfig(_c: CloudConfig): void { /* no-op */ }

export function isConfigured(c: CloudConfig = loadConfig()): boolean {
  if (c.provider === 'supabase') return !!c.supabaseUrl && !!c.supabaseKey;
  if (c.provider === 'firebase') return !!c.firebaseApiKey && !!c.firebaseProjectId;
  return false;
}

export function loadSession(): CloudSession | null {
  try {
    const raw = localStorage.getItem(SESSION_KEY);
    return raw ? (JSON.parse(raw) as CloudSession) : null;
  } catch {
    return null;
  }
}

export function saveSession(s: CloudSession): void {
  localStorage.setItem(SESSION_KEY, JSON.stringify(s));
}

export function clearSession(): void {
  localStorage.removeItem(SESSION_KEY);
}

/** 解析 Supabase token 响应,提取 access/refresh token 与到期时间 */
function tokenInfo(j: Record<string, unknown>): { token: string; refresh: string; expiresAt: number } {
  const token = typeof j.access_token === 'string' ? j.access_token : '';
  const refresh = typeof j.refresh_token === 'string' ? j.refresh_token : '';
  const secs = Number(j.expires_in ?? 3600) || 3600;
  return { token, refresh, expiresAt: Date.now() + secs * 1000 };
}

/** 从 JWT payload 读取 exp(秒),兼容旧会话缺少 expiresAt 字段的情况 */
function jwtExpiresAt(token: string): number {
  try {
    const part = token.split('.')[1];
    if (!part) return 0;
    const norm = part.replace(/-/g, '+').replace(/_/g, '/');
    const json = JSON.parse(atob(norm.padEnd(Math.ceil(norm.length / 4) * 4, '='))) as { exp?: number };
    return typeof json.exp === 'number' && json.exp > 0 ? json.exp * 1000 : 0;
  } catch {
    return 0;
  }
}

/**
 * 确保会话 token 有效:剩余不足 60 秒或已过期时用 refresh_token 换新。
 * 到期时间优先取会话字段,缺失时直接从 access token 的 JWT exp 读取,
 * 避免旧会话被误判为“永不过期”而持续用失效 token 静默上传失败。
 * 返回是否仍持有可用会话(刷新失败且无法续期时返回 false,调用方应提示重新登录)。
 */
export async function ensureFreshSession(): Promise<boolean> {
  const s = loadSession();
  if (!s || s.provider !== 'supabase') return !!s; // firebase 用长期 idToken,跳过
  const expiresAt = s.expiresAt && s.expiresAt > 0 ? s.expiresAt : jwtExpiresAt(s.accessToken);
  // 无法解析到期时间时按已过期处理,宁可提示重新登录也不要静默失败
  const nearExpiry = expiresAt <= 0 || Date.now() >= expiresAt - 60_000;
  if (!nearExpiry) return true;
  if (!s.refreshToken) return false; // 旧会话无刷新令牌,只能重新登录
  const c = loadConfig();
  try {
    const r = await fetch(sbUrl(c, '/auth/v1/token?grant_type=refresh_token'), {
      method: 'POST',
      headers: sbHeaders(c),
      body: JSON.stringify({ refresh_token: s.refreshToken }),
    });
    if (!r.ok) return false;
    const j = await jsonOrThrow(r, '刷新会话失败');
    const info = tokenInfo(j);
    if (!info.token) return false;
    saveSession({
      ...s,
      accessToken: info.token,
      refreshToken: info.refresh || s.refreshToken,
      expiresAt: info.expiresAt,
    });
    return true;
  } catch {
    return false;
  }
}

/** 名称 → 稳定邮箱:Supabase/Firebase Auth 都需要真实域名邮箱,名字仍作为显示名保存。
 *  用哈希前缀避免与真人 Gmail 账号冲突,邮箱本身不发送邮件。 */
function authEmail(name: string): string {
  let hex = '';
  for (let i = 0; i < name.length; i++) hex += name.charCodeAt(i).toString(16).padStart(4, '0');
  return `glorr_${hex.slice(0, 32) || '0'}@gmail.com`;
}

function errText(r: Response, body: string, fallback: string): string {
  if (body) {
    try {
      const j = JSON.parse(body) as {
        message?: string; msg?: string; error_code?: string;
        error?: { message?: string }; error_description?: string;
      };
      const raw = j.message || j.msg || j.error?.message || j.error_description || '';
      // Supabase 鉴权错误是英文,翻译成友好中文;未识别的保留原文便于排查
      const zh: Record<string, string> = {
        weak_password: '密码太短，请至少 6 位',
        user_already_exists: '该名称已被注册，请直接登录或换一个名称',
        invalid_login_credentials: '账号或密码错误',
        email_not_confirmed: '邮箱尚未确认，请联系管理员',
        signup_disabled: '注册暂未开放',
      };
      if (j.error_code && zh[j.error_code]) return zh[j.error_code];
      if (/at least 6 characters/i.test(raw)) return '密码太短，请至少 6 位';
      if (/already registered/i.test(raw)) return '该名称已被注册，请直接登录或换一个名称';
      if (/invalid login credentials/i.test(raw)) return '账号或密码错误';
      return raw || fallback;
    } catch { /* 文本错误 */ }
  }
  return `${fallback}(${r.status})`;
}

async function jsonOrThrow(r: Response, fallback: string): Promise<Record<string, unknown>> {
  const text = await r.text();
  if (!r.ok) throw new Error(errText(r, text, fallback));
  if (!text) return {};
  try { return JSON.parse(text) as Record<string, unknown>; } catch { return {}; }
}

function sbHeaders(c: CloudConfig, token?: string): Record<string, string> {
  const h: Record<string, string> = { apikey: c.supabaseKey, 'Content-Type': 'application/json' };
  if (token) h.Authorization = `Bearer ${token}`;
  return h;
}

function sbUrl(c: CloudConfig, path: string): string {
  return `${c.supabaseUrl.replace(/\/$/, '')}${path}`;
}

function fbAuthUrl(c: CloudConfig, op: 'signUp' | 'signInWithPassword'): string {
  return `https://identitytoolkit.googleapis.com/v1/accounts:${op}?key=${encodeURIComponent(c.firebaseApiKey)}`;
}

function fbFirestoreUrl(c: CloudConfig, path: string): string {
  return `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(c.firebaseProjectId)}/databases/(default)/documents/${path}?key=${encodeURIComponent(c.firebaseApiKey)}`;
}

function fbFields(p: ProfileStats & { name: string }): Record<string, unknown> {
  return {
    displayName: { stringValue: p.name },
    totalXp: { integerValue: String(Math.floor(p.totalXp)) },
    playSeconds: { integerValue: String(Math.floor(p.playSeconds)) },
    kills: { integerValue: String(Math.floor(p.kills)) },
    updatedAt: { integerValue: String(Date.now()) },
  };
}

async function supabaseAuth(c: CloudConfig, name: string, password: string, register: boolean): Promise<CloudSession> {
  const email = authEmail(name);
  if (register) {
    const r = await fetch(sbUrl(c, '/auth/v1/signup'), {
      method: 'POST',
      headers: sbHeaders(c),
      body: JSON.stringify({ email, password, data: { display_name: name } }),
    });
    const j = await jsonOrThrow(r, '注册失败');
    const info = tokenInfo(j);
    const u = (j.user ?? {}) as Record<string, unknown>;
    if (!info.token) throw new Error('注册成功但未获得会话,请关闭 Supabase 邮箱确认后再试');
    return {
      provider: 'supabase', accessToken: info.token, refreshToken: info.refresh,
      expiresAt: info.expiresAt, userId: String(u.id ?? ''), name, email,
    };
  }
  const r = await fetch(sbUrl(c, '/auth/v1/token?grant_type=password'), {
    method: 'POST',
    headers: sbHeaders(c),
    body: JSON.stringify({ email, password }),
  });
  const j = await jsonOrThrow(r, '登录失败');
  const info = tokenInfo(j);
  const u = (j.user ?? {}) as Record<string, unknown>;
  if (!info.token) throw new Error('未获得登录会话');
  const meta = (u.user_metadata ?? {}) as Record<string, unknown>;
  return {
    provider: 'supabase', accessToken: info.token, refreshToken: info.refresh,
    expiresAt: info.expiresAt, userId: String(u.id ?? ''),
    name: typeof meta.display_name === 'string' ? meta.display_name : name, email,
  };
}

async function firebaseAuth(c: CloudConfig, name: string, password: string, register: boolean): Promise<CloudSession> {
  const email = authEmail(name);
  const body: Record<string, unknown> = {
    email, password, returnSecureToken: true,
  };
  if (register) body.displayName = name;
  const r = await fetch(fbAuthUrl(c, register ? 'signUp' : 'signInWithPassword'), {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const j = await jsonOrThrow(r, register ? '注册失败' : '登录失败');
  const token = typeof j.idToken === 'string' ? j.idToken : '';
  const uid = typeof j.localId === 'string' ? j.localId : '';
  if (!token || !uid) throw new Error('未获得登录会话');
  return { provider: 'firebase', accessToken: token, userId: uid, name, email };
}

export async function cloudAuth(
  c: CloudConfig, name: string, password: string, register: boolean,
): Promise<CloudSession> {
  if (!isConfigured(c)) throw new Error('尚未配置云端');
  const s = c.provider === 'supabase'
    ? await supabaseAuth(c, name, password, register)
    : await firebaseAuth(c, name, password, register);
  saveSession(s);
  return s;
}

/** 上传当前战绩;静默失败交由调用方提示,不覆盖本地存档 */
export async function syncStats(profile: ProfileStats, save?: CloudSave): Promise<void> {
  const c = loadConfig();
  if (!isConfigured(c)) throw new Error('尚未配置云端');
  if (!(await ensureFreshSession())) throw new Error('登录已过期,请重新登录账号');
  const s = loadSession();
  if (!s || s.provider !== c.provider) throw new Error('未登录云端账号');
  if (c.provider === 'supabase') {
    const r = await fetch(sbUrl(c, '/rest/v1/profiles'), {
      method: 'POST',
      headers: { ...sbHeaders(c, s.accessToken), Prefer: 'resolution=merge-duplicates' },
      body: JSON.stringify({
        id: s.userId,
        display_name: s.name,
        total_xp: Math.floor(profile.totalXp),
        play_seconds: Math.floor(profile.playSeconds),
        kills: Math.floor(profile.kills),
        updated_at: new Date().toISOString(),
        ...(save ? { save } : {}),
      }),
    });
    await jsonOrThrow(r, '战绩上传失败');
    if (save) {
      // 背包/装备栏放在 Auth user_metadata,不需要玩家执行 SQL 建新列
      const ur = await fetch(sbUrl(c, '/auth/v1/user'), {
        method: 'PUT',
        headers: sbHeaders(c, s.accessToken),
        body: JSON.stringify({
          data: {
            display_name: s.name,
            inv: save.inv,
            slotsList: save.slotsList,
            subSlotsList: save.subSlotsList,
          },
        }),
      });
      await jsonOrThrow(ur, '背包上传失败');
    }
    return;
  }
  if (c.provider === 'firebase') {
    const r = await fetch(fbFirestoreUrl(c, `profiles/${encodeURIComponent(s.userId)}`), {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${s.accessToken}` },
      body: JSON.stringify({ fields: fbFields({ ...profile, name: s.name }) }),
    });
    await jsonOrThrow(r, '战绩上传失败');
  }
}

/** 从 Auth user_metadata 中安全解析背包/槽位 */
function readCloudSave(meta: Record<string, unknown>): CloudSave | null {
  const petal = (v: unknown): CloudPetal | null => {
    if (!v || typeof v !== 'object') return null;
    const o = v as Record<string, unknown>;
    if (typeof o.id !== 'string' || !o.id) return null;
    return { id: o.id.slice(0, 64), rarity: Math.max(0, Math.min(20, Math.floor(Number(o.rarity) || 0))) };
  };
  const list = (v: unknown): (CloudPetal | null)[] | null => {
    if (!Array.isArray(v)) return null;
    return v.slice(0, 200).map(petal);
  };
  const inv = list(meta.inv);
  const slotsList = list(meta.slotsList);
  const subSlotsList = list(meta.subSlotsList);
  if (!inv || !slotsList || !subSlotsList) return null;
  return {
    inv: inv.filter((x): x is CloudPetal => !!x),
    slotsList,
    subSlotsList,
  };
}

/** 读取当前账号的云端档案;没有记录时返回 null(新账号) */
export async function fetchProfile(): Promise<CloudProfile | null> {
  const c = loadConfig();
  if (!isConfigured(c)) throw new Error('尚未配置云端');
  if (!(await ensureFreshSession())) throw new Error('登录已过期,请重新登录账号');
  const s = loadSession();
  if (!s || s.provider !== c.provider) throw new Error('未登录云端账号');
  if (c.provider === 'supabase') {
    const q = `/rest/v1/profiles?id=eq.${encodeURIComponent(s.userId)}&select=display_name,total_xp,play_seconds,kills,save`;
    const r = await fetch(sbUrl(c, q), { headers: sbHeaders(c, s.accessToken) });
    const rows = await jsonOrThrow(r, '读取云端档案失败');
    if (!Array.isArray(rows) || rows.length === 0) return null;
    const o = rows[0] as Record<string, unknown>;
    // 优先读 profiles.save(后台可直接查看),旧账号回退到 Auth user_metadata
    let save = readCloudSave((o.save ?? {}) as Record<string, unknown>);
    if (!save) {
      try {
        const ur = await fetch(sbUrl(c, '/auth/v1/user'), { headers: sbHeaders(c, s.accessToken) });
        if (ur.ok) {
          const u = await jsonOrThrow(ur, '读取云端背包失败');
          save = readCloudSave((u.user_metadata ?? {}) as Record<string, unknown>);
        }
      } catch { /* 旧账号没有云端背包,按无存档处理 */ }
    }
    const totalXp = Math.max(0, Number(o.total_xp ?? 0));
    return {
      name: String(o.display_name ?? s.name),
      level: levelFromTotalXp(totalXp),
      totalXp,
      playSeconds: Math.max(0, Number(o.play_seconds ?? 0)),
      kills: Math.max(0, Number(o.kills ?? 0)),
      save,
    };
  }
  const r = await fetch(fbFirestoreUrl(c, `profiles/${encodeURIComponent(s.userId)}`), {
    headers: { Authorization: `Bearer ${s.accessToken}` },
  });
  const j = await jsonOrThrow(r, '读取云端档案失败');
  const f = (j.fields ?? {}) as Record<string, Record<string, string>>;
  if (!f.totalXp) return null;
  const totalXp = Math.max(0, Number(f.totalXp.integerValue ?? 0));
  return {
    name: f.displayName?.stringValue ?? s.name,
    level: levelFromTotalXp(totalXp),
    totalXp,
    playSeconds: Math.max(0, Number(f.playSeconds?.integerValue ?? 0)),
    kills: Math.max(0, Number(f.kills?.integerValue ?? 0)),
    save: null,
  };
}

/** 排行榜:按指定字段降序取前 20 名 */
export async function fetchLeaderboard(sort: BoardSort): Promise<LeaderRow[]> {
  const c = loadConfig();
  if (!isConfigured(c)) throw new Error('尚未配置云端');
  if (c.provider === 'supabase') {
    // 排行榜是公开数据(RLS 允许 anon 读):只用 publishable key,绝不携带会话 token。
    // 会话 token 过期会返回 "JWT expired" 导致排行榜读取失败,这里从根上避免。
    const q = `/rest/v1/profiles?select=id,display_name,total_xp,play_seconds,kills&order=${sort === 'totalXp' ? 'total_xp' : sort === 'playSeconds' ? 'play_seconds' : 'kills'}.desc&limit=20`;
    const r = await fetch(sbUrl(c, q), { headers: sbHeaders(c) });
    const rows = await jsonOrThrow(r, '读取排行榜失败');
    if (!Array.isArray(rows)) return [];
    return rows.map((x) => {
      const o = x as Record<string, unknown>;
      const totalXp = Number(o.total_xp ?? 0);
      return {
        uid: String(o.id ?? ''),
        name: String(o.display_name ?? '—'),
        level: levelFromTotalXp(totalXp),
        totalXp,
        playSeconds: Number(o.play_seconds ?? 0),
        kills: Number(o.kills ?? 0),
      };
    });
  }
  const order = sort === 'totalXp' ? 'totalXp' : sort === 'playSeconds' ? 'playSeconds' : 'kills';
  // 同为公开数据,不携带可能过期的 token
  const r = await fetch(fbFirestoreUrl(c, `profiles?orderBy=${order}%20desc&limit=20`));
  const j = await jsonOrThrow(r, '读取排行榜失败');
  const docs = Array.isArray(j.documents) ? j.documents as Record<string, unknown>[] : [];
  return docs.map((doc) => {
    const f = (doc.fields ?? {}) as Record<string, Record<string, string>>;
    const totalXp = Number(f.totalXp?.integerValue ?? 0);
    return {
      uid: String(doc.name ?? '').split('/').pop() ?? '',
      name: f.displayName?.stringValue ?? '—',
      level: levelFromTotalXp(totalXp),
      totalXp,
      playSeconds: Number(f.playSeconds?.integerValue ?? 0),
      kills: Number(f.kills?.integerValue ?? 0),
    };
  });
}

// ---------------------------------------------------------------------------
// 邮箱 / 好友 / 私聊(仅 Supabase;表结构见 cloud/social.sql)
// ---------------------------------------------------------------------------

export type MailKind = 'friend_req' | 'chat';

export interface MailRow {
  id: number;
  fromUid: string;
  fromName: string;
  toUid: string;
  toName: string;
  kind: MailKind;
  body: string;
  read: boolean;
  createdAt: string;
}

export interface FriendRow {
  uid: string;
  name: string;
  createdAt: string;
}

interface MailDbRow {
  id: number;
  from_uid: string;
  from_name: string;
  to_uid: string;
  to_name: string;
  kind: string;
  body: string;
  read: boolean;
  created_at: string;
}

function mailFromDb(r: MailDbRow): MailRow {
  return {
    id: Number(r.id),
    fromUid: String(r.from_uid ?? ''), fromName: String(r.from_name ?? ''),
    toUid: String(r.to_uid ?? ''), toName: String(r.to_name ?? ''),
    kind: r.kind === 'chat' ? 'chat' : 'friend_req',
    body: String(r.body ?? ''), read: !!r.read,
    createdAt: String(r.created_at ?? ''),
  };
}

/** 带会话 token 的请求;token 过期时给出可识别的错误,便于 UI 提示重新登录 */
async function sbUser(method: string, path: string, body?: unknown): Promise<unknown> {
  const c = loadConfig();
  if (c.provider !== 'supabase') throw new Error('邮箱功能目前仅支持 Supabase 云端');
  if (!(await ensureFreshSession())) throw new Error('登录已过期,请重新登录账号');
  const s = loadSession();
  if (!s || s.provider !== 'supabase') throw new Error('请先登录云端账号');
  const res = await fetch(sbUrl(c, path), {
    method,
    headers: {
      ...sbHeaders(c, s.accessToken),
      ...(body !== undefined ? { Prefer: 'return=representation' } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  if (!res.ok) {
    const text = await res.text();
    if (/JWT expired|token is expired/i.test(text)) throw new Error('登录已过期,请重新登录账号');
    if (res.status === 404 || /relation .* does not exist|could not find the table/i.test(text)) {
      throw new Error('邮箱数据表尚未创建,请联系管理员在 Supabase 执行 social.sql');
    }
    throw new Error(errText(res, text, '邮箱操作失败'));
  }
  const text = await res.text();
  return text ? JSON.parse(text) : null;
}

/** 读取我的收件箱(收到 + 我发出的),按时间倒序 */
export async function listInbox(): Promise<MailRow[]> {
  const s = loadSession();
  if (!s) return [];
  const uid = s.userId;
  const q = `/rest/v1/glorr_mail?or=(to_uid.eq.${encodeURIComponent(uid)},from_uid.eq.${encodeURIComponent(uid)})&order=created_at.desc&limit=100`;
  const data = await sbUser('GET', q) as MailDbRow[];
  return Array.isArray(data) ? data.map(mailFromDb) : [];
}

/** 未读邮件数(仅收到的、未读) */
export async function unreadCount(): Promise<number> {
  const s = loadSession();
  if (!s) return 0;
  const q = `/rest/v1/glorr_mail?to_uid=eq.${encodeURIComponent(s.userId)}&read=eq.false&select=id`;
  const data = await sbUser('GET', q) as { id: number }[];
  return Array.isArray(data) ? data.length : 0;
}

/** 发好友申请或私聊 */
export async function sendMail(kind: MailKind, toUid: string, toName: string, body = ''): Promise<void> {
  const s = loadSession();
  if (!s) throw new Error('请先登录云端账号');
  if (!toUid) throw new Error('对方没有云端账号,无法发送');
  if (toUid === s.userId) throw new Error('不能给自己发送');
  await sbUser('POST', '/rest/v1/glorr_mail', {
    from_uid: s.userId, from_name: s.name || s.email,
    to_uid: toUid, to_name: toName,
    kind, body: String(body).slice(0, 300),
    read: false,
  });
}

/** 标记邮件已读 */
export async function markMailRead(id: number): Promise<void> {
  await sbUser('PATCH', `/rest/v1/glorr_mail?id=eq.${encodeURIComponent(String(id))}`, { read: true });
}

/** 删除一封邮件 */
export async function deleteMail(id: number): Promise<void> {
  await sbUser('DELETE', `/rest/v1/glorr_mail?id=eq.${encodeURIComponent(String(id))}`);
}

/** 好友列表(关系为单向存储、双向查询:任一方发起即互为好友) */
export async function listFriends(): Promise<FriendRow[]> {
  const s = loadSession();
  if (!s) return [];
  const uid = encodeURIComponent(s.userId);
  const q = `/rest/v1/glorr_friends?or=(user_uid.eq.${uid},friend_uid.eq.${uid})&order=created_at.desc&limit=200`;
  const data = await sbUser('GET', q) as { user_uid: string; user_name: string; friend_uid: string; friend_name: string; created_at: string }[];
  if (!Array.isArray(data)) return [];
  const out: FriendRow[] = [];
  const seen = new Set<string>();
  for (const r of data) {
    const isMe = String(r.user_uid) === s.userId;
    const uid2 = isMe ? String(r.friend_uid) : String(r.user_uid);
    const name = isMe ? String(r.friend_name) : String(r.user_name);
    if (!uid2 || seen.has(uid2)) continue;
    seen.add(uid2);
    out.push({ uid: uid2, name: name || '—', createdAt: String(r.created_at ?? '') });
  }
  return out;
}

/** 接受好友申请:写入一条好友关系(查询时双向生效),并删除该申请邮件 */
export async function acceptFriendRequest(mail: MailRow): Promise<void> {
  const s = loadSession();
  if (!s) throw new Error('请先登录云端账号');
  await sbUser('POST', '/rest/v1/glorr_friends', {
    user_uid: s.userId, user_name: s.name || s.email,
    friend_uid: mail.fromUid, friend_name: mail.fromName,
    created_at: new Date().toISOString(),
  });
  await deleteMail(mail.id);
}

/** 删除好友(删除任一方发起的关系记录) */
export async function removeFriend(friendUid: string): Promise<void> {
  const s = loadSession();
  if (!s) return;
  const uid = encodeURIComponent(s.userId);
  const fuid = encodeURIComponent(friendUid);
  await sbUser('DELETE', `/rest/v1/glorr_friends?or=(and(user_uid.eq.${uid},friend_uid.eq.${fuid}),and(user_uid.eq.${fuid},friend_uid.eq.${uid}))`);
}

/** 当前登录用户 uid */
export function myUid(): string {
  return loadSession()?.userId ?? '';
}

export function providerLabel(p: CloudProvider): string {
  return p === 'supabase' ? 'Supabase' : p === 'firebase' ? 'Firebase' : '—';
}
