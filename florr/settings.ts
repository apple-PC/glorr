// glorr 玩家设置:默认值对齐 Thoita(操作/画面/音频),localStorage 持久化。
// 只保留单机版真正会生效的项目,不放置无对应实现的假开关。
export type TextureQuality = 'auto' | '256' | '512' | 'sdf';

export interface Settings {
  /** 鼠标移动:关闭后只能用 WASD / 方向键移动 */
  mouseMovement: boolean;
  /** 反转攻击按钮:左键与右键的攻击/防御含义互换 */
  invertAttack: boolean;
  /** 反转防御按钮 */
  invertDefend: boolean;
  /** 显示伤害数字 */
  damageCounter: boolean;
  /** 显示帧诊断信息(延迟/在线) */
  showFrameDiagnostics: boolean;
  /** 高画质渲染:使用设备像素比 */
  hqp: boolean;
  /** 纹理画质 */
  entityTextureQuality: TextureQuality;
  /** 隐藏特殊花瓣特效 */
  hideSpecialPetalEffects: boolean;
  /** 音乐 */
  music: boolean;
}

const KEY = 'glorr.settings';

export const DEFAULT_SETTINGS: Readonly<Settings> = Object.freeze({
  mouseMovement: true,
  invertAttack: false,
  invertDefend: false,
  damageCounter: true,
  showFrameDiagnostics: true,
  hqp: true,
  entityTextureQuality: 'auto',
  hideSpecialPetalEffects: false,
  music: false,
});

const BOOL_KEYS = [
  'mouseMovement', 'invertAttack', 'invertDefend', 'damageCounter',
  'showFrameDiagnostics', 'hqp', 'hideSpecialPetalEffects', 'music',
] as const;
const QUALITIES: TextureQuality[] = ['auto', '256', '512', 'sdf'];

export function loadSettings(): Settings {
  const out: Settings = { ...DEFAULT_SETTINGS };
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return out;
    const obj = JSON.parse(raw) as Record<string, unknown>;
    for (const k of BOOL_KEYS) if (typeof obj[k] === 'boolean') out[k] = obj[k] as boolean;
    if (QUALITIES.includes(obj.entityTextureQuality as TextureQuality)) {
      out.entityTextureQuality = obj.entityTextureQuality as TextureQuality;
    }
  } catch { /* 存储损坏或禁用时回退默认值 */ }
  return out;
}

export function saveSettings(s: Settings): void {
  try { localStorage.setItem(KEY, JSON.stringify(s)); } catch { /* 隐私模式忽略 */ }
  listeners.forEach((fn) => fn(s));
}

const listeners = new Set<(s: Settings) => void>();
export function onSettingsChange(fn: (s: Settings) => void): void { listeners.add(fn); }
