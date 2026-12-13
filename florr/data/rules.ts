// glorr 全局常量 —— 数值参考 florr.io 官方 Wiki(2026-10 核对)
import { t } from '@/i18n';

export const TICK_HZ = 30;
export const DT = 1 / TICK_HZ;
export const TICK_MS = 1000 / TICK_HZ;

// ---------- 原版手感:输入延迟 ----------
/**
 * 输入反馈延迟:每条指令独立随机 100~250ms(模拟网络抖动 + tick 对齐)。
 * 延迟作用在模拟入口:移动/姿态/方向箭头共用同一条队列,不会出现"花慢箭快"。
 */
export const INPUT_LATENCY_MIN = 0.1; // 秒
export const INPUT_LATENCY_MAX = 0.25; // 秒
/** 面板显示用的平均值(实际值逐条随机) */
export const INPUT_LATENCY = (INPUT_LATENCY_MIN + INPUT_LATENCY_MAX) / 2;

// ---------- 怪物体型(视觉与碰撞共用) ----------
/** 高稀有度怪显著更大:约每级 ×1.45(近似,非 wiki 精确值) */
export const MOB_SIZE_MULT = [1, 1.45, 2.1, 3.05, 4.42, 6.4, 9.3, 13.5, 19.5, 28];
/** 统一体型函数:渲染半径、碰撞半径、命中判定都走这里,保证所见即所碰 */
export function mobRadius(base: number, rarity: number): number {
  const mul = MOB_SIZE_MULT[rarity] ?? Math.pow(1.45, rarity);
  return Math.min(base * mul, 210); // 封顶,避免极端巨型怪把通道堵死
}

// ---------- 稀有度体系(与花瓣/怪物共享) ----------
export const RARITY_IDS = [
  'common', 'unusual', 'rare', 'epic', 'legendary',
  'mythic', 'ultra', 'super', 'eternal', 'unique',
] as const;
export type RarityId = (typeof RARITY_IDS)[number];

export const RARITY_NAMES = [
  '普通', '罕见', '稀有', '史诗', '传奇', '神话', '究极', '超级', '永恒', '唯一',
] as const;

// 主色 / 描边暗色(对齐 Florr 观感)
export const RARITY_COLORS = [
  '#7EEF6D', '#FFE65D', '#4D52E3', '#861FDE', '#DE1F1F',
  '#1FDBDE', '#FF2B75', '#2BFFA3', '#F5F5F5', '#555555',
];
export const RARITY_DARK = [
  '#3f9e33', '#c9a92e', '#2f34a8', '#5f179b', '#9c1616',
  '#159a9c', '#c11d55', '#1cb87c', '#cccccc', '#3a3a3a',
];

export function rarityName(i: number): string {
  return Number.isInteger(i) && i >= 0 && i < RARITY_NAMES.length ? t(`rarity.${i}`) : t('rarity.unknown');
}

/** 依据背景亮度选可读文字色 */
export function textOn(hex: string): string {
  const c = hex.replace('#', '');
  const r = parseInt(c.substring(0, 2), 16) / 255;
  const g = parseInt(c.substring(2, 4), 16) / 255;
  const b = parseInt(c.substring(4, 6), 16) / 255;
  const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return lum > 0.55 ? '#1a1a1a' : '#f2f2f2';
}

// ---------- 花瓣槽位 ----------
export const MAX_SLOTS = 10;
/** 槽位数 = min(5 + 最高稀有度等级, 10),与 Florr 一致 */
export function slotsForRarity(maxRarity: number): number {
  return Math.min(5 + Math.max(0, maxRarity), MAX_SLOTS);
}

// ---------- 合成 ----------
export const CRAFT_INPUT = 5;
/** 合成成功率(按"从哪一级"索引,唯一不可合成) */
export const CRAFT_SUCCESS = [0.64, 0.32, 0.16, 0.08, 0.04, 0.02, 0.01, 0.001];
export const ETERNAL = 8; // 永恒
export const UNIQUE = 9;  // 唯一(仅锻造,不开放合成)

// ---------- 属性缩放曲线 ----------
/** 伤害/耐久:每级 ×3(Common 1x → Eternal 6561x) */
export function statScale(i: number): number {
  return Math.pow(3, i);
}
/** 治疗类:3^i 到神话,之后每级 ×√3(对齐 Florr 治疗曲线) */
export function healScale(i: number): number {
  return i <= 5 ? Math.pow(3, i) : Math.pow(3, 5) * Math.pow(Math.sqrt(3), i - 5);
}

// ---------- 掉落物存续(秒):统一 1 分钟后刷新消失 ----------
export const DROP_DESPAWN = [60, 60, 60, 60, 60, 60, 60, 60, 60, 60];

// ---------- 玩家 ----------
export const PLAYER = {
  radius: 22,
  baseHp: 100,
  speed: 290,          // 世界单位/秒
  accel: 9,            // 速度趋近速率(1/s)
  petalOrbit: 48,      // 花瓣轨道半径
  baseRotation: 1.9,   // 基础旋转速度 rad/s
  spawnInvuln: 2.0,    // 复活无敌秒数
  pickupRadius: 46,
  invCap: 999, // 原版背包无硬性小上限:槽位放不下的花瓣都进背包
  xpBase: 10,
  xpPow: 1.45,
  deathDropAll: true,  // 死亡掉落全部携带花瓣
  respawnDelay: 2.5,
  /** 花瓣受击耐久损耗系数(平衡模拟实测:0.6 新手死亡螺旋,0.45 仍有压力但可换手) */
  petalWear: 0.45,
};
export function xpForLevel(lv: number): number {
  return Math.floor(PLAYER.xpBase * Math.pow(lv, PLAYER.xpPow));
}

/** 等级只由累计经验推导,云端不再保存等级字段 */
export const MAX_LEVEL = 5000;
let cumulativeXpTable: number[] | null = null;
/** cumulativeXpTable[n] = 从 1 级升到 n 级所需的累计经验 */
function cumulativeXp(): number[] {
  if (cumulativeXpTable) return cumulativeXpTable;
  const table = new Array<number>(MAX_LEVEL + 2).fill(0);
  for (let lv = 1; lv <= MAX_LEVEL; lv++) {
    table[lv + 1] = table[lv] + xpForLevel(lv);
  }
  cumulativeXpTable = table;
  return table;
}
/** 升到指定等级所需的累计经验 */
export function totalXpForLevel(level: number): number {
  const lv = Math.max(1, Math.min(MAX_LEVEL, Math.floor(Number(level) || 1)));
  return cumulativeXp()[lv];
}
/** 累计经验 → 等级(二进制查找,云端读取与后台换算共用同一套曲线) */
export function levelFromTotalXp(totalXp: number): number {
  const xp = Math.max(0, Math.floor(Number(totalXp) || 0));
  const table = cumulativeXp();
  let lo = 1;
  let hi = MAX_LEVEL;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (table[mid] <= xp) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}
/** 当前等级内已获得的经验(云端只存累计经验,用它还原本局 xp 条) */
export function xpWithinLevel(totalXp: number): number {
  const xp = Math.max(0, Math.floor(Number(totalXp) || 0));
  const level = levelFromTotalXp(xp);
  return Math.max(0, xp - totalXpForLevel(level));
}

// ---------- 世界/地图 ----------
export const WORLD = {
  radius: 3200,
  half: 3200,
  safeRadius: 520,
};
export const VIEW_HEIGHT = 1500; // 客户端视口对应的世界高度(缩放基准)

// ---------- PvE 掉落资格 ----------
export const DROP_MIN_CONTRIB = 0.15; // 伤害占比门槛
export const DROP_TOP_N = 4;          // 前 N 名
export const DROP_SUPER_CONTRIB = 0.01; // 超级以上怪物放宽
export const DROP_SUPER_TOP_N = 25;

// ---------- 怪物稀有度属性倍率(近似指数 2.6^i) ----------
// 服务端旧用(保留兼容)
export const MOB_STAT_MULT = [1, 2.6, 6.8, 17.6, 45.9, 119, 310, 806, 2096];
export const MOB_XP_MULT = [1, 1, 3, 22, 206, 3100, 131000, 6800000, 26244000];
// 依据 florr wiki:生物血量/伤害/护甲按稀有度分别缩放
// 血量:1 → 3.75 → 13.5 → 54 → 324 → 3159 → 145800 → 4374000 → 26244000
export const MOB_HP_MULT = [1, 3.75, 13.5, 54, 324, 3159, 145800, 4374000, 26244000];
// 伤害:每级 ×3
export const MOB_DMG_MULT = [1, 3, 9, 27, 81, 243, 729, 2187, 6561];
// 护甲:1 → 2 → 7 → 22 → 65 → 194 → 583(超级以上封顶)
export const MOB_ARMOR_MULT = [1, 2, 7, 22, 65, 194, 583, 583, 583];
export const MOB_MAX_DROP_RARITY = 6; // 怪物掉落花瓣最高究极
/** 掉落稀有度下限:最低只能比怪物稀有度低 3 级(如 5 级怪最低掉 2 级花瓣) */
export const MOB_DROP_RARITY_FLOOR_GAP = 3;
export function dropRarityFloor(mobRarity: number): number {
  return Math.max(0, Math.floor(mobRarity) - MOB_DROP_RARITY_FLOOR_GAP);
}

// ---------- 花园环形分区 ----------
export interface RingDef {
  id: string;
  r0: number;
  r1: number;
  density: number;      // 目标常驻怪物数
  pvp: boolean;         // 是否开启玩家对战
  species: string[];    // 刷怪表
  rarityW: number[];    // 怪物稀有度权重(索引=稀有度)
}
export const RINGS: RingDef[] = [
  { id: 'C0', r0: 0, r1: 520, density: 0, pvp: false, species: [], rarityW: [] },
  { id: 'C1', r0: 520, r1: 1000, density: 26, pvp: false, species: ['baby_ant', 'worker_ant', 'ladybug', 'rock'], rarityW: [82, 17, 1] },
  { id: 'C2', r0: 1000, r1: 1450, density: 30, pvp: false, species: ['worker_ant', 'ladybug', 'bee', 'rock'], rarityW: [66, 30, 3.6, 0.4] },
  { id: 'C3', r0: 1450, r1: 1900, density: 32, pvp: false, species: ['ladybug', 'bee', 'hornet', 'rock', 'spider', 'centipede'], rarityW: [48, 39, 10, 2.5, 0.5] },
  { id: 'C4', r0: 1900, r1: 2400, density: 34, pvp: false, species: ['bee', 'hornet', 'spider', 'rock', 'bumblebee', 'centipede'], rarityW: [32, 44, 18, 5, 1] },
  { id: 'C5', r0: 2400, r1: 2900, density: 36, pvp: true, species: ['hornet', 'spider', 'bumblebee', 'bee', 'rock'], rarityW: [22, 39, 29, 8.5, 1.4, 0.1] },
  { id: 'C6', r0: 2900, r1: 3400, density: 38, pvp: true, species: ['spider', 'bumblebee', 'hornet', 'rock'], rarityW: [14, 34, 36, 12, 3.4, 0.5, 0.1] },
  { id: 'C7', r0: 3400, r1: 3900, density: 40, pvp: true, species: ['bumblebee', 'spider', 'hornet'], rarityW: [8, 24, 40, 20, 7, 0.9, 0.1] },
  { id: 'C8', r0: 3900, r1: 4400, density: 42, pvp: true, species: ['bumblebee', 'spider', 'hornet'], rarityW: [4, 16, 41, 28, 10, 0.9, 0.1] },
  { id: 'C9', r0: 4400, r1: 4600, density: 44, pvp: true, species: ['bumblebee', 'spider', 'hornet'], rarityW: [1, 8, 24, 34, 24, 8, 1] },
];

export function ringAt(r: number): RingDef | undefined {
  for (const ring of RINGS) if (r >= ring.r0 && r < ring.r1) return ring;
  return undefined;
}
export function isPvp(_x: number, _y: number): boolean {
  // 花园为纯 PvE 区域(现代 florr 的 PvP 在裂隙)
  return false;
}

// ---------- 观战/服务端基础 ----------
export const ROOM_CAPACITY = 60;
export const SNAPSHOT_RANGE = 2600; // 实体同步半径
export const START_KIT = ['basic', 'basic', 'basic', 'basic', 'rose'];
