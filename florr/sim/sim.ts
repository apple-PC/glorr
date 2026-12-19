// glorr 单机本地模拟:在浏览器内跑完整权威模拟(怪物 AI / 花瓣轨道 / 碰撞 / 掉落 / 合成 / 升级 / 背包)
// 实现与 Net 相同的 GameConn 公共接口,渲染层与 UI 无需感知是单机还是联机。
import * as C from '@/data/rules';
import { biomeAt, blocked, randomSpawnPoint, PLAYER_SPAWN, ZONES, mapData } from '@/sim/geometry';
import { getMob, SPECIES_INDEX } from '@/data/mobs';
import {
  getPetal,
  petalMaxHp,
  petalDmg,
  petalHealPerSec,
  petalOnHitHeal,
  rotationSpeed,
  orbitRadius,
  pickupRadius,
} from '@/data/petals';
import type { ClientMsg } from '@/sim/protocol';
import type { PetalDef, PetalInst, SlotWire } from '@/sim/types';
import type { EntState, EvKind, GameConn, OtherInfo, SelfState } from '@/sim/conn';
import { lang, onLangChange } from '@/i18n';

const TAU = Math.PI * 2;
const SAVE_KEY = 'glorr.save';
const ACCOUNT_KEY = 'glorr.currentAccount';
/** 磁力天赋每级永久增加的拾取半径(世界单位) */
const MAGNET_TALENT_BONUS = 22;
/** 花瓣进入拾取范围后吸附到花心的时间(秒) */
const PICKUP_ATTRACT_TIME = 0.2;

function dist(ax: number, ay: number, bx: number, by: number): number {
  return Math.hypot(ax - bx, ay - by);
}
function dist2(ax: number, ay: number, bx: number, by: number): number {
  const dx = ax - bx;
  const dy = ay - by;
  return dx * dx + dy * dy;
}
function rand(a: number, b: number): number {
  return a + Math.random() * (b - a);
}
function weightedPick(w: number[]): number {
  let sum = 0;
  for (const x of w) sum += x;
  if (sum <= 0) return 0;
  let r = Math.random() * sum;
  for (let i = 0; i < w.length; i++) {
    r -= w[i];
    if (r <= 0) return i;
  }
  return w.length - 1;
}

/** 花瓣破碎后的再生冷却(秒);远程按装填时间,近战/治疗/增益给固定冷却 */
function reloadFor(def: PetalDef): number {
  // florr:花瓣破碎后按冷却再生,基础花瓣约 2.5s
  if (def.reload > 0) return def.reload;
  return 2.5;
}

interface SlotState {
  id: string;
  rarity: number;
  hp: number;
  maxHp: number;
  hitCd: number;
  reloadT: number;
  /** 破碎待再生 */
  broken: boolean;
  /** 再生剩余冷却(秒) */
  regenT: number;
}
interface MobEnt {
  id: number;
  defId: string;
  species: number;
  /** 所属刷怪区,越区游荡后仍保留出生区(用于配额补给) */
  zoneId: string;
  rarity: number;
  /** 随稀有度放大的实际半径(视觉/碰撞/命中共用) */
  radius: number;
  /** 受击闪白剩余秒数 */
  hitFlash: number;
  /** 定向越区游荡剩余秒数(>0 正在跨区移动) */
  roamT: number;
  /** 越区游荡冷却秒数 */
  roamCd: number;
  /** 冲锋剩余时间 / 冷却 / 锁定方向 */
  dashT: number;
  dashCd: number;
  dashAng: number;
  /** 召唤冷却 */
  summonCd: number;
  /** 分裂/召唤代际(1 代不再分裂) */
  generation: number;
  hp: number;
  maxHp: number;
  x: number;
  y: number;
  ang: number;
  target: number;
  retaliateUntil: number;
  attackCd: number;
  shotCd: number;
  wanderAng: number;
  wanderT: number;
}
interface DropEnt {
  id: number;
  petalId: string;
  rarity: number;
  x: number;
  y: number;
  bornAt: number;
  /** 掉落物出现后约 0.5s 才可拾取(florr 机制) */
  pickableAt: number;
  /** 进入拾取范围后的吸附进度(秒):0.2s 内靠近玩家并缩小 */
  attractT?: number;
  attractFromX?: number;
  attractFromY?: number;
}
interface ProjEnt {
  id: number;
  x: number;
  y: number;
  vx: number;
  vy: number;
  kind: string;
  dmg: number;
  range: number;
  traveled: number;
  fromMob: boolean;
  /** homing 标签:飞行中缓慢追踪最近目标 */
  homing?: boolean;
}
interface WebEnt {
  id: number;
  x: number;
  y: number;
  r: number;
  until: number;
  /** 自己射出的蛛网不黏自己(修复蛛网黏住玩家) */
  fromPlayer: boolean;
}

export class LocalSim implements GameConn {
  readonly solo = true;
  connected = true;
  selfId = 1;
  self: SelfState | null = null;
  ents = new Map<number, EntState>();
  othersLoadout = new Map<number, [string, number][]>();
  othersInfo = new Map<number, OtherInfo>();
  latency = C.INPUT_LATENCY * 1000;
  /** 最近一次实际生效的输入延迟(毫秒,逐条随机) */
  lastLatencyMs = Math.round(C.INPUT_LATENCY * 1000);
  /** 只在延迟队列到期时更新的移动朝向:渲染的箭头与模拟共用,保证花/箭同步 */
  appliedMoveAng = -Math.PI / 2;
  /** 输入延迟队列:指令带到期时间,模拟时间到点才生效(还原原版约 400ms 的 RTT 手感) */
  private inputQueue: { x: number; y: number; expand: -1 | 0 | 1; at: number; wait: number }[] = [];

  onWelcome: (() => void) | null = null;
  onYou: ((s: SelfState) => void) | null = null;
  onEv: ((k: EvKind, v?: number) => void) | null = null;
  onEntGone: ((e: EntState) => void) | null = null;
  onClose: (() => void) | null = null;
  onChat: ((from: string, text: string) => void) | null = null;
  onAuthOk: ((info: { token: string; name: string; level: number; kills: number; admin: boolean }) => void) | null = null;
  onAuthErr: ((reason: string) => void) | null = null;
  onFloat: ((x: number, y: number, text: string, color: string) => void) | null = null;
  onMapChange: ((id: string, name: string) => void) | null = null;
  /** 进入传送门范围时交给表现层播放过场;过场到全黑时再由表现层调用 switchMap */
  onPortalEnter: ((to: string, x: number, y: number) => void) | null = null;
  /** 过场期间禁止再次触发传送 */
  portalLocked = false;

  /** 当前地图 id(花园/沙漠/海洋/下水道/工厂) */
  mapId = 'garden';
  private mapCooldown = 0;
  /** 传送门是否就绪:出生/重生点若正好压在传送门上,必须先离开再返回,避免刚复活就被送回花园 */
  private portalArmed = false;

  private name = lang() === 'en' ? 'You' : '你';
  private x = 0;
  private y = 0;
  private vx = 0;
  private vy = 0;
  private ang = -Math.PI / 2;
  private hp = C.PLAYER.baseHp;
  private maxHp = C.PLAYER.baseHp;
  private level = 1;
  private xp = 0;
  /** 排行榜:累计经验(不会随升级清零) */
  private totalXp = 0;
  /** 排行榜:累计游玩秒数(仅在游戏运行时累计) */
  private playSeconds = 0;
  private kills = 0;
  private slotList: (SlotState | null)[] = new Array(C.MAX_SLOTS).fill(null);
  /** 副槽:与主槽等长,同样随等级解锁,不参与战斗(原版第二排花瓣) */
  private subSlotList: (SlotState | null)[] = new Array(C.MAX_SLOTS).fill(null);
  private slots = 5;
  private inv: PetalInst[] = [];
  private dead = false;
  private invulnUntil = 0;
  private respawnAt = 0;
  private slowUntil = 0;
  private poisonUntil = 0;
  private poisonRate = 0;
  private speedUntil = 0;
  private magnetUntil = 0;
  private healUntil = 0;
  private talentReady: Record<string, number> = {};
  /** 天赋等级(永久强化) */
  talents: Record<string, number> = {};
  /** 姿态:+1 完全张开(攻击),0 常态,-1 完全收拢(防御) */
  private stance = 0;
  private stanceTarget: -1 | 0 | 1 = 0;
  private inputX = 0;
  private inputY = 0;
  private time = 0;
  private nextId = 2;
  private nextUid = 1;
  private mobs = new Map<number, MobEnt>();
  private drops = new Map<number, DropEnt>();
  private projs = new Map<number, ProjEnt>();
  private webs = new Map<number, WebEnt>();
  private saveT = 0;

  constructor() {
    this.load();
    this.x = PLAYER_SPAWN[0];
    this.y = PLAYER_SPAWN[1];
    this.updateSlots();
    this.autoEquip();
    this.maintainMobs();
    this.syncEnts();
    this.emitYou();
    onLangChange(() => {
      if (this.name === '你' || this.name === 'You') {
        this.setName(lang() === 'en' ? 'You' : '你');
      }
    });
  }

  // ---------- GameConn 接口 ----------

  connect(): Promise<void> {
    return Promise.resolve();
  }
  register(): void {
    /* 单机无账号服务器 */
  }
  login(): void {
    /* 单机无账号服务器 */
  }
  whoami(): void {
    /* 单机无账号服务器 */
  }
  join(): void {
    /* 单机无需加入房间 */
  }

  send(msg: ClientMsg): void {
    switch (msg.t) {
      case 'in':
        // 每条指令独立随机 100~250ms,模拟真实 RTT 抖动;箭头与花瓣共用这条队列
        const wait = rand(C.INPUT_LATENCY_MIN, C.INPUT_LATENCY_MAX);
        this.lastLatencyMs = Math.round(wait * 1000);
        this.latency = this.lastLatencyMs;
        this.inputQueue.push({
          x: msg.x,
          y: msg.y,
          expand: (msg.expand ?? 0) as -1 | 0 | 1,
          at: this.time + wait,
          wait,
        });
        break;
      case 'equip':
        this.equip(msg.uid, msg.slot, msg.row ?? 'main');
        break;
      case 'unequip':
        this.unequip(msg.slot, msg.row ?? 'main');
        break;
      case 'swapSlot':
        this.swapSlot(msg.slot);
        break;
      case 'moveSlot':
        this.moveSlot(msg.from, msg.to, msg.fromRow, msg.toRow);
        break;
      case 'drop':
        this.dropItem(msg.uid);
        break;
      case 'craft':
        this.craft(msg.id, msg.rarity);
        break;
      case 'respawn':
        if (this.dead) {
          this.respawnAt = 0;
          this.doRespawn();
        }
        break;
      default:
        break;
    }
  }

  close(): void {
    /* 单机无连接 */
  }

  /** 主动技能(加速 / 磁铁 / 治疗):天赋等级越高,持续越久、冷却越短 */
  talent(kind: 'speed' | 'magnet' | 'heal'): void {
    if (this.dead) return;
    if (this.time < (this.talentReady[kind] ?? 0)) return;
    const lv = this.talents[kind] ?? 0;
    const cd = Math.max(8, 20 * (1 - 0.06 * lv));
    const durMul = 1 + 0.18 * lv;
    this.talentReady[kind] = this.time + cd;
    if (kind === 'speed') this.speedUntil = this.time + 5 * durMul;
    else if (kind === 'magnet') this.magnetUntil = this.time + 6 * durMul;
    else this.healUntil = this.time + 4 * durMul;
  }

  /** 攻击/防御姿态:张开(+1)把花瓣甩出去,RMB 收拢(-1)把花瓣贴到花心挡伤害 */
  setStance(v: -1 | 0 | 1): void {
    this.stanceTarget = v;
  }

  /** 当前姿态意图:攻击 1 / 防御 -1 / 普通 0(供表情渲染) */
  stanceMood(): -1 | 0 | 1 {
    return this.stanceTarget;
  }

  /** 花瓣轨道半径缩放(渲染与判定共用同一系数) */
  stanceScale(): number {
    // 攻击姿态把花瓣明显甩出去(约 2 倍轨道),防御则贴回花心
    return 1 + 0.95 * Math.max(0, this.stance) - 0.42 * Math.max(0, -this.stance);
  }

  /** 花瓣轨道相位:渲染层据此均匀分布,与模拟同一时间基准 */
  orbitPhase(): number {
    return this.time;
  }

  /** 云端登录后同步显示名(本地游戏与排行榜使用同一名字) */
  setName(name: string): void {
    if (!name || name === this.name) return;
    this.name = name;
    this.emitYou();
  }

  /** 用云端战绩覆盖本机进度;仅在登录成功并成功读取云端档案后调用 */
  applyCloudStats(p: { level?: number; totalXp: number; playSeconds: number; kills: number }): void {
    // 等级不信任云端字段,始终由累计经验推导,避免跨设备/后台改档造成等级漂移
    const totalXp = Math.max(0, Math.floor(p.totalXp));
    const level = C.levelFromTotalXp(totalXp);
    this.level = level;
    this.totalXp = totalXp;
    this.playSeconds = Math.max(0, Math.floor(p.playSeconds));
    this.kills = Math.max(0, Math.floor(p.kills));
    this.xp = C.xpWithinLevel(totalXp);
    this.updateSlots();
    this.hp = this.maxHp;
    this.dead = false;
    this.save();
    this.emitYou();
  }

  /** 导出背包与装备栏,供云端保存 */
  exportSave(): {
    inv: { id: string; rarity: number }[];
    slotsList: ({ id: string; rarity: number } | null)[];
    subSlotsList: ({ id: string; rarity: number } | null)[];
  } {
    return {
      inv: this.inv.map((it) => ({ id: it.id, rarity: it.rarity })),
      slotsList: this.slotList.map((s) => (s ? { id: s.id, rarity: s.rarity } : null)),
      subSlotsList: this.subSlotList.map((s) => (s ? { id: s.id, rarity: s.rarity } : null)),
    };
  }

  /** 登录成功后用云端背包覆盖本机存档 */
  applyCloudSave(save: {
    inv: { id: string; rarity: number }[];
    slotsList: ({ id: string; rarity: number } | null)[];
    subSlotsList: ({ id: string; rarity: number } | null)[];
  }): void {
    const valid = (v: unknown): { id: string; rarity: number } | null => {
      if (!v || typeof v !== 'object') return null;
      const o = v as Record<string, unknown>;
      return typeof o.id === 'string' && o.id ? { id: o.id, rarity: Math.max(0, Math.floor(Number(o.rarity) || 0)) } : null;
    };
    this.inv = (Array.isArray(save.inv) ? save.inv : [])
      .map(valid)
      .filter((x): x is { id: string; rarity: number } => !!x)
      .map((it) => ({ uid: this.nextUid++, id: it.id, rarity: it.rarity }));
    const fill = (src: unknown): ({ id: string; rarity: number } | null)[] => {
      const list = Array.isArray(src) ? src : [];
      return Array.from({ length: C.MAX_SLOTS }, (_, i) => valid(list[i]));
    };
    const slots = fill(save.slotsList);
    const subSlots = fill(save.subSlotsList);
    this.slotList = slots.map((s) => (s ? this.makeSlot(s) : null));
    this.subSlotList = subSlots.map((s) => (s ? this.makeSlot(s) : null));
    this.updateSlots();
    this.save();
    this.emitYou();
  }

  /** 应用天赋等级(来自 UI,持久化在 localStorage) */
  applyTalents(t: Record<string, number>): void {
    this.talents = { ...t };
    const ratio = this.maxHp > 0 ? this.hp / this.maxHp : 1;
    this.maxHp = C.PLAYER.baseHp * (1 + 0.08 * (this.talents.hp ?? 0));
    this.hp = Math.min(this.maxHp, this.maxHp * ratio);
  }

  private dmgMul(): number {
    return 1 + 0.06 * (this.talents.dmg ?? 0);
  }

  /** 当前装备(含副槽)的每秒治疗量,供模拟与自检共用 */
  regenPerSec(): number {
    let heal = 0;
    for (const s of [...this.slotList, ...this.subSlotList]) {
      if (!s || s.broken) continue;
      const def = getPetal(s.id);
      if (def.onHitHeal && !def.healPerSec) continue; // 玫瑰是命中回血,不做被动再生
      heal += petalHealPerSec(def, s.rarity);
    }
    return heal;
  }

  /** 当前实际拾取半径:花瓣加成 + 磁力天赋永久加成 + 技能临时加成 */
  pickupRadiusNow(): number {
    const equipped = [...this.slotList, ...this.subSlotList].filter(
      (s): s is SlotState => !!s && !s.broken,
    );
    const skill = this.time < this.magnetUntil ? 120 : 0;
    return pickupRadius(equipped) + MAGNET_TALENT_BONUS * (this.talents.magnet ?? 0) + skill;
  }

  renderPos(e: EntState): [number, number] {
    return [e.x, e.y];
  }

  selfEnt(): EntState | undefined {
    return this.ents.get(this.selfId);
  }

  // ---------- 主循环 ----------

  tick(dt: number): void {
    dt = Math.min(Math.max(dt, 0), 0.05);
    this.time += dt;
    this.playSeconds += dt;
    // 到期的输入指令按顺序生效;同一批次只采纳最新一条(中间态无需逐帧回放)
    let pending: (typeof this.inputQueue)[number] | undefined;
    while (this.inputQueue.length && this.inputQueue[0].at <= this.time) {
      pending = this.inputQueue.shift();
    }
    if (pending) {
      this.inputX = pending.x;
      this.inputY = pending.y;
      if (Math.hypot(pending.x, pending.y) > 0.01) {
        this.appliedMoveAng = Math.atan2(pending.y, pending.x);
      }
      this.setStance(pending.expand);
    }
    this.stance += (this.stanceTarget - this.stance) * Math.min(1, 9 * dt);
    if (!this.dead) this.updatePlayer(dt);
    this.mapCooldown = Math.max(0, this.mapCooldown - dt);
    if (!this.dead && !this.portalLocked && this.mapCooldown <= 0) {
      const portals = mapData(this.mapId).portals;
      let entered = false;
      for (const p of portals) {
        if (!p.to) continue;
        const d = Math.hypot(this.x - p.x, this.y - p.y);
        // 只有“离开传送圈后再踩上去”才算主动传送,防止在出生/复活点反复弹回花园
        if (d < 46 && this.portalArmed) {
          this.portalArmed = false;
          entered = true;
          if (this.onPortalEnter) this.onPortalEnter(p.to, p.x, p.y);
          else this.switchMap(p.to);
          break;
        }
      }
      if (!entered) {
        // 迟滞 66px:彻底离开传送圈后才重新武装,在边缘抖动不会反复触发
        let clear = true;
        for (const p of portals) {
          if (p.to && Math.hypot(this.x - p.x, this.y - p.y) < 66) { clear = false; break; }
        }
        if (clear) this.portalArmed = true;
      }
    }
    this.updateMobs(dt);
    this.separateBodies();
    this.updatePetals(dt);
    this.updateBroken(dt);
    this.updateProjectiles(dt);
    this.updateWebs();
    this.updateDrops(dt);
    this.maintainMobs();
    this.syncEnts();
    this.emitYou();
    if (this.dead && this.respawnAt > 0 && this.time >= this.respawnAt) this.doRespawn();
    this.saveT += dt;
    if (this.saveT > 3) {
      this.saveT = 0;
      this.save();
    }
  }

  // ---------- 玩家 ----------

  private updatePlayer(dt: number): void {
    const boost = this.time < this.speedUntil ? 1.6 : 1;
    const spd = C.PLAYER.speed * boost * (this.time < this.slowUntil ? 0.62 : 1);
    const len = Math.hypot(this.inputX, this.inputY);
    if (len > 0) {
      const nx = this.inputX / len;
      const ny = this.inputY / len;
      this.ang = Math.atan2(ny, nx);
      const k = Math.min(1, C.PLAYER.accel * dt);
      this.vx += (nx * spd - this.vx) * k;
      this.vy += (ny * spd - this.vy) * k;
    } else {
      const fk = Math.min(1, C.PLAYER.accel * 1.6 * dt);
      this.vx -= this.vx * fk;
      this.vy -= this.vy * fk;
    }
    const ox = this.x;
    const oy = this.y;
    this.x += this.vx * dt;
    this.y += this.vy * dt;
    if (blocked(this.x, this.y, C.PLAYER.radius, this.mapId)) {
      this.x = ox;
      this.y = oy;
      this.vx *= 0.2;
      this.vy *= 0.2;
    }
    // 治疗类花瓣持续回血:主/副槽都计入(副槽也是随身花瓣),破碎的不再回血
    const heal = this.regenPerSec();
    if (heal > 0) this.hp = Math.min(this.maxHp, this.hp + heal * dt);
    if (this.time < this.healUntil) this.hp = Math.min(this.maxHp, this.hp + 30 * dt);
    // 中毒(蜘蛛)
    if (this.time < this.poisonUntil) {
      this.hp -= this.poisonRate * dt;
      if (this.hp <= 0) this.killPlayer();
    }
  }

  private damagePlayer(dmg: number, fromX: number, fromY: number): void {
    if (this.dead || this.time < this.invulnUntil) return;
    // 收拢花瓣的防御姿态:减伤 30%
    if (this.stance < 0) dmg *= 1 - 0.3 * Math.min(1, -this.stance);
    this.hp -= dmg;
    this.onFloat?.(this.x + rand(-6, 6), this.y - 34, `-${Math.round(dmg)}`, '#ff8a8a');
    if (this.hp <= 0) {
      this.killPlayer();
    } else {
      const a = Math.atan2(this.y - fromY, this.x - fromX);
      this.vx += Math.cos(a) * 150;
      this.vy += Math.sin(a) * 150;
    }
  }

  /** 死亡:不掉落任何花瓣,保留等级/经验/装备,仅原地重生 */
  private killPlayer(): void {
    this.dead = true;
    this.hp = 0;
    this.respawnAt = this.time + C.PLAYER.respawnDelay;
    this.onEv?.('death');
    this.save();
  }

  /** 死亡掉落:装备槽 + 背包全部变为地面掉落物(修复"掉落并非预期") */
  private dropAll(): void {
    for (const s of this.slotList) {
      if (s && !s.broken) this.spawnDrop(s.id, s.rarity, this.x + rand(-26, 26), this.y + rand(-26, 26));
    }
    for (const it of this.inv) {
      this.spawnDrop(it.id, it.rarity, this.x + rand(-30, 30), this.y + rand(-30, 30));
    }
    this.slotList = new Array(C.MAX_SLOTS).fill(null);
    this.inv = [];
  }

  private doRespawn(): void {
    const spawn = mapData(this.mapId).spawn;
    this.x = spawn[0];
    this.y = spawn[1];
    this.vx = 0;
    this.vy = 0;
    this.ang = -Math.PI / 2;
    this.dead = false;
    this.hp = this.maxHp;
    this.invulnUntil = this.time + C.PLAYER.spawnInvuln;
    this.respawnAt = 0;
    // 在原地图复活;出生点若压着传送圈,不立即弹回花园
    this.mapCooldown = 2;
    this.portalArmed = false;
    this.slowUntil = 0;
    // 死亡不掉落:保留装备与背包,重置耐久与冷却
    for (const s of this.slotList) {
      if (!s) continue;
      s.hp = s.maxHp;
      s.broken = false;
      s.regenT = 0;
      s.hitCd = 0;
      s.reloadT = 0;
    }
    this.onEv?.('respawn');
    this.emitYou();
    this.save();
  }

  // ---------- 怪物 ----------

  private updateMobs(dt: number): void {
    const now = this.time;
    for (const m of this.mobs.values()) {
      if (m.hitFlash > 0) m.hitFlash = Math.max(0, m.hitFlash - dt);
      const def = getMob(m.defId);
      const dmgMult = C.MOB_DMG_MULT[m.rarity] ?? 1;
      const behavior: 'passive' | 'neutral' | 'aggressive' | 'static' =
        def.behavior === 'passive' && def.neutralFrom !== undefined && m.rarity >= def.neutralFrom
          ? 'neutral'
          : def.behavior;
      let hasTarget = false;
      if (behavior === 'aggressive') {
        if (!this.dead && dist(m.x, m.y, this.x, this.y) <= def.aggro) hasTarget = true;
      } else if (behavior === 'neutral') {
        if (now < m.retaliateUntil && !this.dead) hasTarget = true;
      }
      m.target = hasTarget ? this.selfId : 0;

      // 特性①冲锋:蓄势后短距离高速直线突进(兵蚁/火蚁/蝎子/螳螂等)
      m.dashCd -= dt;
      if (m.target && def.traits.includes('charge') && m.dashT <= 0 && m.dashCd <= 0) {
        const d = dist(m.x, m.y, this.x, this.y);
        if (d > 110 && d < 460) {
          m.dashT = 0.42;
          m.dashCd = rand(4.5, 7);
          m.dashAng = Math.atan2(this.y - m.y, this.x - m.x);
        }
      }
      // 特性②召唤:蚁后/主宰/机械花周期性带出小怪;召唤物不再召唤
      if (m.target && def.traits.includes('summon') && m.generation < 1 && this.mobs.size < 190) {
        m.summonCd -= dt;
        if (m.summonCd <= 0) {
          m.summonCd = 16;
          const minion = def.family === 'termite' ? 'worker_termite' : 'worker_ant';
          for (let k = 0; k < 2; k++) {
            this.spawnMob(minion, m.zoneId, m.x + rand(-46, 46), m.y + rand(-46, 46), Math.max(0, m.rarity - 1), 1);
          }
          this.onFloat?.(m.x, m.y - 34, '召唤', '#d5f5a4');
        }
      }
      // 特性③再生:脱战后缓慢回血(幽灵/冥界甲虫)
      if (!m.target && def.traits.includes('regen') && m.hp < m.maxHp) {
        m.hp = Math.min(m.maxHp, m.hp + m.maxHp * 0.012 * dt);
      }

      if (m.dashT > 0) {
        m.dashT -= dt;
        const ox = m.x;
        const oy = m.y;
        m.x += Math.cos(m.dashAng) * def.speed * 3.4 * dt;
        m.y += Math.sin(m.dashAng) * def.speed * 3.4 * dt;
        m.ang = m.dashAng;
        if (blocked(m.x, m.y, Math.min(80, m.radius), this.mapId)) {
          m.x = ox;
          m.y = oy;
          m.dashT = 0;
        }
      } else if (behavior !== 'static' && def.speed > 0) {
        const ox = m.x;
        const oy = m.y;
        if (m.target) {
          const a = Math.atan2(this.y - m.y, this.x - m.x);
          const d = dist(m.x, m.y, this.x, this.y);
          if (def.ranged || def.traits.includes('kite')) {
            // 黄蜂等远程怪 / 放风筝特性:保持距离
            const range = def.ranged?.range ?? 360;
            const want = range * 0.62;
            if (d < want * 0.85) {
              m.ang = a + Math.PI;
              m.x -= Math.cos(a) * def.speed * dt;
              m.y -= Math.sin(a) * def.speed * dt;
            } else if (d > range * 0.95) {
              m.ang = a;
              m.x += Math.cos(a) * def.speed * dt;
              m.y += Math.sin(a) * def.speed * dt;
            } else {
              m.ang = a;
            }
          } else {
            m.ang = a;
            m.x += Math.cos(a) * def.speed * dt;
            m.y += Math.sin(a) * def.speed * dt;
          }
        } else {
          // 偶尔越区游荡:外圈怪往中心逛、内圈怪往外逛,还原原版"漏网之怪"的鲜活感
          m.roamCd -= dt;
          if (m.roamT > 0) {
            m.roamT -= dt;
            if (m.roamT <= 0) m.roamCd = rand(35, 75);
          } else if (m.roamCd <= 0 && Math.random() < 0.0008) {
            const r = Math.hypot(m.x, m.y);
            const dir = r > 1600 ? Math.atan2(-m.y, -m.x) : Math.atan2(m.y, m.x);
            m.wanderAng = dir + rand(-0.45, 0.45);
            m.wanderT = rand(10, 18);
            m.roamT = m.wanderT;
          } else {
            m.wanderT -= dt;
            if (m.wanderT <= 0) {
              m.wanderT = rand(1.5, 3.5);
              m.wanderAng = Math.random() * TAU;
            }
          }
          m.ang = m.wanderAng;
          const moveMul = m.roamT > 0 ? 1.1 : 0.35;
          m.x += Math.cos(m.wanderAng) * def.speed * moveMul * dt;
          m.y += Math.sin(m.wanderAng) * def.speed * moveMul * dt;
        }
        if (blocked(m.x, m.y, Math.min(80, m.radius), this.mapId)) {
          m.x = ox;
          m.y = oy;
          m.wanderT = 0;
        }
      }

      // 接触:花瓣能挡下一部分冲击,但会被磨损直至破碎;大型怪越过花瓣直接咬花心
      m.attackCd -= dt;
      // 物理分离后玩家不会与怪重叠,但贴身仍在攻击范围内
      if (
        !this.dead &&
        m.attackCd <= 0 &&
        dist(m.x, m.y, this.x, this.y) < m.radius + C.PLAYER.radius * 1.25
      ) {
        m.attackCd = 0.9;
        const blocker = this.petalAt(m.x, m.y, m.radius);
        const biteThrough = m.radius >= 56 || m.rarity >= 4;
        if (blocker && !biteThrough) {
          // 原版怪物撞花瓣会消耗耐久,破碎后退出轨道并冷却再生
          const hitDef = getPetal(blocker.s.id);
          blocker.s.hp -= def.dmg * C.PLAYER.petalWear * 1.5;
          if (blocker.s.hp <= 0) {
            blocker.s.broken = true;
            blocker.s.regenT = reloadFor(hitDef);
            this.onEv?.('break', blocker.i);
          }
          // 花瓣只吸收大部分,花心仍受轻伤,否则永远无法被击杀
          this.damagePlayer(def.dmg * dmgMult * 0.35, m.x, m.y);
          const a = Math.atan2(m.y - this.y, m.x - this.x);
          m.x += Math.cos(a) * 8;
          m.y += Math.sin(a) * 8;
        } else {
          this.damagePlayer(def.dmg * dmgMult, m.x, m.y);
          if (def.poison || def.traits.includes('poison')) {
            this.poisonRate = (def.poison ?? 30) * dmgMult;
            this.poisonUntil = this.time + 3;
          }
        }
      }

      // 远程怪
      if (def.ranged) {
        m.shotCd -= dt;
        if (!this.dead && m.shotCd <= 0 && dist(m.x, m.y, this.x, this.y) < def.ranged.range) {
          m.shotCd = def.ranged.cd;
          const a = Math.atan2(this.y - m.y, this.x - m.x);
          this.spawnProj(
            m.x,
            m.y,
            Math.cos(a) * def.ranged.speed,
            Math.sin(a) * def.ranged.speed,
            'sting',
            def.ranged.dmg * dmgMult,
            def.ranged.range,
            true,
          );
        }
      }
    }
  }

  /**
   * 实体碰撞箱:怪物之间按半径互相推开,玩家也被大怪顶开。
   * 没有这一步时怪会叠在一起穿过玩家,看起来"没有碰撞箱"。
   */
  private separateBodies(): void {
    const arr = [...this.mobs.values()];
    for (let i = 0; i < arr.length; i++) {
      const a = arr[i];
      for (let j = i + 1; j < arr.length; j++) {
        const b = arr[j];
        const min = a.radius + b.radius;
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const d2 = dx * dx + dy * dy;
        if (d2 >= min * min) continue;
        const d = Math.sqrt(d2) || 0.001;
        const overlap = min - d;
        const ux = dx / d;
        const uy = dy / d;
        // 质量按半径平方:大怪几乎不动,小怪被弹开
        const ma = a.radius * a.radius;
        const mb = b.radius * b.radius;
        const tot = ma + mb;
        const ax = a.x - ux * overlap * (mb / tot);
        const ay = a.y - uy * overlap * (mb / tot);
        const bx = b.x + ux * overlap * (ma / tot);
        const by = b.y + uy * overlap * (ma / tot);
        if (!blocked(ax, ay, Math.min(26, a.radius), this.mapId)) { a.x = ax; a.y = ay; }
        if (!blocked(bx, by, Math.min(26, b.radius), this.mapId)) { b.x = bx; b.y = by; }
      }
    }
    if (this.dead) return;
    for (const m of this.mobs.values()) {
      const min = m.radius + C.PLAYER.radius * 0.9;
      const dx = this.x - m.x;
      const dy = this.y - m.y;
      const d2 = dx * dx + dy * dy;
      if (d2 >= min * min) continue;
      const d = Math.sqrt(d2) || 0.001;
      const overlap = min - d;
      const ux = dx / d;
      const uy = dy / d;
      const px = this.x + ux * overlap * 0.8;
      const py = this.y + uy * overlap * 0.8;
      if (!blocked(px, py, C.PLAYER.radius, this.mapId)) {
        this.x = px;
        this.y = py;
        this.vx *= 0.55;
        this.vy *= 0.55;
      } else {
        // 玩家背后是墙时改为推开怪物
        m.x -= ux * overlap * 0.5;
        m.y -= uy * overlap * 0.5;
      }
    }
  }

  /** 踩传送门切换地图:实体按新地图重建,玩家在新出生点出现 */
  switchMap(id: string): void {
    const m = mapData(id);
    if (m.id === this.mapId) return;
    this.mapId = m.id;
    this.mobs.clear();
    this.drops.clear();
    this.projs.clear();
    this.webs.clear();
    this.x = m.spawn[0];
    this.y = m.spawn[1];
    this.vx = 0;
    this.vy = 0;
    this.invulnUntil = this.time + C.PLAYER.spawnInvuln;
    this.mapCooldown = 2;
    // 传送落点可能正好是下一张图的传送圈:必须走出圈再进入才再次传送
    this.portalArmed = false;
    this.maintainMobs();
    this.syncEnts();
    this.emitYou();
    this.onMapChange?.(m.id, m.name);
  }

  private maintainMobs(): void {
    const target = 110;
    if (this.mobs.size >= target) return;
    // 分区配额:优先补最缺的区,避免随机撒点造成某区空、某区挤(分区取自当前地图)
    const zones = mapData(this.mapId).zones;
    const totalW = zones.reduce((s, z) => s + z.weight, 0) || 1;
    const counts = new Map<string, number>();
    for (const z of zones) counts.set(z.id, 0);
    for (const m of this.mobs.values()) counts.set(m.zoneId, (counts.get(m.zoneId) ?? 0) + 1);
    for (let i = 0; i < 3 && this.mobs.size < target; i++) {
      let need = zones[0];
      let worst = -Infinity;
      for (const z of zones) {
        const lack = (z.weight / totalW) * target - (counts.get(z.id) ?? 0);
        if (lack > worst) {
          worst = lack;
          need = z;
        }
      }
      const spot = randomSpawnPoint(need.id, this.mapId);
      if (!spot) continue;
      // 不在玩家眼前凭空冒怪(原版刷怪发生在镜头外)
      if (dist(spot.x, spot.y, this.x, this.y) < 720) continue;
      // 四角生态区只在花园地图生效;其它地图坐标与花园矩形重叠,不可套用其生物池
      const biome = this.mapId === 'garden' ? biomeAt(spot.x, spot.y) : null;
      const pool = biome ? biome.species : spot.zone.species;
      const speciesId = pool[Math.floor(Math.random() * pool.length)];
      if (!speciesId) continue;
      const rarity = weightedPick(biome ? biome.rarityW : spot.zone.rarityW);
      this.spawnMob(speciesId, spot.zone.id, spot.x, spot.y, rarity);
      counts.set(spot.zone.id, (counts.get(spot.zone.id) ?? 0) + 1);
    }
  }

  /** 统一生成入口:普通刷怪 / 召唤 / 分裂共用同一套半径/血量曲线 */
  private spawnMob(
    speciesId: string,
    zoneId: string,
    x: number,
    y: number,
    rarity: number,
    generation = 0,
    sizeMul = 1,
  ): MobEnt | null {
    const def = getMob(speciesId);
    const id = this.nextId++;
    const hpMult = (C.MOB_HP_MULT[rarity] ?? 1) * sizeMul;
    const m: MobEnt = {
      id,
      defId: speciesId,
      species: SPECIES_INDEX.get(speciesId) ?? 0,
      zoneId,
      rarity,
      radius: C.mobRadius(def.radius, rarity) * sizeMul,
      hitFlash: 0,
      roamT: 0,
      roamCd: rand(0, 30),
      dashT: 0,
      dashCd: rand(1, 6),
      dashAng: 0,
      summonCd: rand(6, 14),
      generation,
      hp: def.hp * hpMult,
      maxHp: def.hp * hpMult,
      x, y,
      ang: Math.random() * TAU,
      target: 0,
      retaliateUntil: 0,
      attackCd: rand(0, 1),
      shotCd: rand(0, 2),
      wanderAng: Math.random() * TAU,
      wanderT: rand(1, 3),
    };
    this.mobs.set(id, m);
    return m;
  }

  private damageMob(m: MobEnt, rawDmg: number): void {
    const def = getMob(m.defId);
    const dmg = rawDmg * this.dmgMul();
    const armor = (def.armor ?? 0) * (C.MOB_ARMOR_MULT[m.rarity] ?? 1);
    const real = Math.max(1, dmg - armor);
    m.hp -= real;
    m.hitFlash = 0.16;
    this.onFloat?.(m.x + rand(-6, 6), m.y - 22, String(Math.round(real)), '#ffffff');
    if (def.behavior === 'neutral') {
      m.retaliateUntil = this.time + 6;
      m.target = this.selfId;
    }
    if (m.hp <= 0) this.killMob(m);
  }

  private killMob(m: MobEnt): void {
    const def = getMob(m.defId);
    const gainedXp = def.xp * (C.MOB_XP_MULT[m.rarity] ?? 1);
    this.xp += gainedXp;
    this.totalXp += gainedXp;
    while (this.xp >= C.xpForLevel(this.level)) {
      this.xp -= C.xpForLevel(this.level);
      this.level++;
      this.updateSlots();
      this.onEv?.('levelup', this.level);
    }
    this.kills++;
    // 掉落数量维持原版手感(普通怪 1 片、稀有怪更多、15% 额外);爆率提升体现在"掉落与怪物同等级"的概率上(见 rollDrop)
    const n = 1 + (m.rarity >= 2 ? 1 : 0) + (Math.random() < 0.15 ? 1 : 0);
    for (let i = 0; i < n; i++) this.rollDrop(m);
    // 特性④分裂:水母/泡泡死亡后分成两只更小的同类(只分裂一代)
    if (def.traits.includes('split') && m.generation < 1 && this.mobs.size < 190) {
      for (let k = 0; k < 2; k++) {
        this.spawnMob(
          m.defId, m.zoneId,
          m.x + rand(-24, 24), m.y + rand(-24, 24),
          Math.max(0, m.rarity - 1), m.generation + 1, 0.62,
        );
      }
    }
    this.mobs.delete(m.id);
    const e = this.ents.get(m.id);
    if (e) {
      this.onEntGone?.(e);
      this.ents.delete(m.id);
    }
  }

  /**
   * 击杀掉落:保证每次至少产出一片花瓣。
   * 旧实现在高稀有度花瓣的 minRarity 高于怪物稀有度时两次抽样都 continue,
   * 于是出现"打完什么都不掉"的概率 bug;现在先过滤合法花瓣,再保底普通花瓣。
   */
  private rollDrop(m: MobEnt): void {
    const def = getMob(m.defId);
    const cap = Math.min(m.rarity, C.MOB_MAX_DROP_RARITY);
    // 掉落稀有度下限:不低于「花瓣自身最低稀有度」与「怪物稀有度-3」中的较大者
    const floor = C.dropRarityFloor(m.rarity);
    const eligible = def.drops.filter((d) => getPetal(d[0]).minRarity <= cap);
    for (let attempt = 0; attempt < 3 && eligible.length; attempt++) {
      const wi = weightedPick(eligible.map((d) => d[1]));
      const petalId = eligible[wi][0];
      const pdef = getPetal(petalId);
      const lo = Math.max(pdef.minRarity, floor);
      // 该花瓣最低稀有度已高于本次掉落上限(极端保底场景)则跳过
      if (lo > cap) continue;
      const w: number[] = [];
      // 爆率=「掉落与怪物同等级(或接近)花瓣」的概率:越接近怪物稀有度 cap 权重越高。
      // 同等级权重最高,低等级逐级递减但仍有小概率,保留随机性。
      for (let r = lo; r <= cap; r++) {
        const gap = cap - r;
        w.push(gap === 0 ? 8 : Math.max(0.5, 3 - gap * 1.2));
      }
      const rar = lo + weightedPick(w);
      this.spawnDrop(petalId, rar, m.x + rand(-24, 24), m.y + rand(-24, 24));
      return;
    }
    // 保底:没有合法掉落表时给一片基础花瓣,稀有度同样不低于下限
    const fallbackRarity = Math.min(Math.max(floor, 0), C.MOB_MAX_DROP_RARITY);
    this.spawnDrop('basic', fallbackRarity, m.x + rand(-24, 24), m.y + rand(-24, 24));
  }

  private spawnDrop(petalId: string, rarity: number, x: number, y: number): void {
    const id = this.nextId++;
    this.drops.set(id, { id, petalId, rarity, x, y, bornAt: this.time, pickableAt: this.time + 0.5 });
  }

  // ---------- 花瓣 / 弹丸 / 蛛网 ----------

  private updatePetals(dt: number): void {
    const loadout = this.slotList;
    const R = orbitRadius(loadout) * this.stanceScale();
    const rot = rotationSpeed(loadout);
    // 按"实际装备的花瓣"等分圆周,空槽不占位,避免花瓣挤成一团
    const active = this.activeSlots();
    const count = Math.max(1, active.length);

    for (let k = 0; k < active.length; k++) {
      const { s, i } = active[k];
      const def = getPetal(s.id);
      s.hitCd = Math.max(0, s.hitCd - dt);
      const angle = (k / count) * TAU + rot * this.time;
      const px = this.x + Math.cos(angle) * R;
      const py = this.y + Math.sin(angle) * R;

      if (def.kind === 'ranged') {
        s.reloadT -= dt;
        if (!this.dead && s.reloadT <= 0) {
          s.reloadT = def.reload;
          const n = def.projCount ?? 1;
          for (let k = 0; k < n; k++) {
            const a = angle + (n > 1 ? (k / n) * TAU : 0);
            const kind = def.id === 'web' ? 'web' : def.id === 'peas' ? 'pea' : 'missile';
            this.spawnProj(
              px,
              py,
              Math.cos(a) * (def.projSpeed ?? 380),
              Math.sin(a) * (def.projSpeed ?? 380),
              kind,
              petalDmg(def, s.rarity),
              def.projRange ?? 500,
              false,
              def.tags.includes('homing'),
            );
          }
        }
      } else if (def.kind === 'melee' || (def.kind === 'heal' && (def.onHitHeal ?? 0) > 0)) {
        if (this.dead || s.hitCd > 0) continue;
        for (const m of this.mobs.values()) {
          const md = getMob(m.defId);
          const rr = m.radius + 13;
          if (dist2(m.x, m.y, px, py) < rr * rr) {
            s.hitCd = 0.35;
            this.damageMob(m, petalDmg(def, s.rarity));
            // 碰撞击退:大怪更难顶动,小怪被明显推开
            const kb = Math.atan2(m.y - py, m.x - px);
            const kbDist = Math.max(2, 9 * (26 / Math.max(26, m.radius)));
            m.x += Math.cos(kb) * kbDist;
            m.y += Math.sin(kb) * kbDist;
            if (def.onHitHeal) {
              const h = petalOnHitHeal(def, s.rarity);
              this.hp = Math.min(this.maxHp, this.hp + h);
              this.onFloat?.(this.x, this.y - 30, `+${Math.round(h)}`, '#8dff8d');
            }
            s.hp -= md.dmg * C.PLAYER.petalWear;
            if (s.hp <= 0) {
              s.broken = true;
              s.regenT = reloadFor(def);
              this.onEv?.('break', i);
            }
            break;
          }
        }
      }
    }
  }

  /** 当前在轨道上的花瓣(破碎的不参与等分) */
  private activeSlots(): { s: SlotState; i: number }[] {
    const out: { s: SlotState; i: number }[] = [];
    for (let i = 0; i < this.slotList.length; i++) {
      const s = this.slotList[i];
      if (s && !s.broken) out.push({ s, i });
    }
    return out;
  }

  /** 破碎花瓣的冷却再生:冷却结束恢复满耐久 */
  private updateBroken(dt: number): void {
    for (const s of this.slotList) {
      if (!s || !s.broken) continue;
      s.regenT -= dt;
      if (s.regenT <= 0) {
        s.broken = false;
        s.regenT = 0;
        s.hp = s.maxHp;
      }
    }
  }

  /** 查询某点是否落在某个装备花瓣的命中范围内(用于拦截怪物/弹幕) */
  private petalAt(x: number, y: number, pad: number): { s: SlotState; i: number } | null {
    const loadout = this.slotList;
    const R = orbitRadius(loadout) * this.stanceScale();
    const rot = rotationSpeed(loadout);
    const active = this.activeSlots();
    const count = Math.max(1, active.length);
    for (let k = 0; k < active.length; k++) {
      const { s, i } = active[k];
      const a = (k / count) * TAU + rot * this.time;
      const px = this.x + Math.cos(a) * R;
      const py = this.y + Math.sin(a) * R;
      const rr = pad + 12;
      if (dist2(x, y, px, py) < rr * rr) return { s, i };
    }
    return null;
  }

  private spawnProj(
    x: number,
    y: number,
    vx: number,
    vy: number,
    kind: string,
    dmg: number,
    range: number,
    fromMob: boolean,
    homing = false,
  ): void {
    const id = this.nextId++;
    this.projs.set(id, { id, x, y, vx, vy, kind, dmg, range, traveled: 0, fromMob, homing });
  }

  private updateProjectiles(dt: number): void {
    for (const p of this.projs.values()) {
      // homing 弹道:向最近的怪物温和转向(导弹/魔法导弹/机械导弹)
      if (!p.fromMob && p.homing) {
        let best: MobEnt | null = null;
        let bd = Infinity;
        for (const m of this.mobs.values()) {
          const d = dist2(p.x, p.y, m.x, m.y);
          if (d < bd) { bd = d; best = m; }
        }
        if (best && bd < 560 * 560) {
          const sp = Math.hypot(p.vx, p.vy);
          const targetAng = Math.atan2(best.y - p.y, best.x - p.x);
          const curAng = Math.atan2(p.vy, p.vx);
          let diff = ((targetAng - curAng + Math.PI * 3) % TAU) - Math.PI;
          const na = curAng + diff * Math.min(1, 5 * dt);
          p.vx = Math.cos(na) * sp;
          p.vy = Math.sin(na) * sp;
        }
      }
      const dx = p.vx * dt;
      const dy = p.vy * dt;
      p.x += dx;
      p.y += dy;
      p.traveled += Math.hypot(dx, dy);
      if (p.traveled > p.range) {
        this.projs.delete(p.id);
        continue;
      }
      if (blocked(p.x, p.y, 4, this.mapId)) {
        this.projs.delete(p.id);
        continue;
      }
      if (p.fromMob) {
        // 花瓣可拦截敌方弹幕(防御)
        const blocked = this.petalAt(p.x, p.y, 8);
        if (blocked) {
          blocked.s.hp -= p.dmg * C.PLAYER.petalWear;
          if (blocked.s.hp <= 0) {
            blocked.s.broken = true;
            blocked.s.regenT = reloadFor(getPetal(blocked.s.id));
            this.onEv?.('break', blocked.i);
          }
          this.projs.delete(p.id);
          continue;
        }
        if (!this.dead && dist(p.x, p.y, this.x, this.y) < C.PLAYER.radius + 5) {
          this.damagePlayer(p.dmg, p.x, p.y);
          this.projs.delete(p.id);
        }
        continue;
      }
      let hit = false;
      for (const m of this.mobs.values()) {
        const rr = m.radius + 6;
        if (dist2(p.x, p.y, m.x, m.y) < rr * rr) {
          this.damageMob(m, p.dmg);
          hit = true;
          break;
        }
      }
      if (hit) {
        this.projs.delete(p.id);
        continue;
      }
      if (p.kind === 'web') {
        this.webs.set(p.id, {
          id: p.id, x: p.x, y: p.y, r: 70, until: this.time + 3,
          fromPlayer: !p.fromMob,
        });
        this.projs.delete(p.id);
      }
    }
  }

  private updateWebs(): void {
    for (const w of this.webs.values()) {
      if (this.time >= w.until) {
        this.webs.delete(w.id);
        continue;
      }
      // 自己射出的网不减速自己;只有敌方蛛网才黏住玩家
      if (!w.fromPlayer && !this.dead && dist2(w.x, w.y, this.x, this.y) < w.r * w.r) {
        this.slowUntil = this.time + 0.4;
      }
    }
  }

  private updateDrops(dt: number): void {
    const pr = this.pickupRadiusNow();
    for (const d of this.drops.values()) {
      const limit = C.DROP_DESPAWN[d.rarity] ?? 30;
      if (Number.isFinite(limit) && this.time - d.bornAt > limit) {
        this.drops.delete(d.id);
        this.ents.delete(d.id);
        continue;
      }
      if (this.dead || this.time < d.pickableAt || this.inv.length >= C.PLAYER.invCap) {
        // 不可拾取时取消吸附,花瓣停在地面
        d.attractT = undefined;
        continue;
      }
      const inRange = dist2(d.x, d.y, this.x, this.y) <= pr * pr;
      if (d.attractT === undefined && !inRange) continue;
      if (d.attractT === undefined) {
        d.attractT = 0;
        d.attractFromX = d.x;
        d.attractFromY = d.y;
      }
      d.attractT += dt;
      // 0.2s 内从拾取圈边缘平滑飞向花心,同时渲染层按同一进度缩小
      const p = Math.min(1, d.attractT / PICKUP_ATTRACT_TIME);
      const ease = p * p * (3 - 2 * p);
      d.x = (d.attractFromX ?? d.x) + (this.x - (d.attractFromX ?? d.x)) * ease;
      d.y = (d.attractFromY ?? d.y) + (this.y - (d.attractFromY ?? d.y)) * ease;
      if (p >= 1 || dist2(d.x, d.y, this.x, this.y) < 10 * 10) {
        this.inv.push({ uid: this.nextUid++, id: d.petalId, rarity: d.rarity });
        this.drops.delete(d.id);
        this.ents.delete(d.id);
        this.onEv?.('pickup', d.rarity);
        this.updateSlots();
      }
    }
  }

  // ---------- 背包 / 装备 / 合成 ----------

  /** 取指定栏的槽数组(主/副) */
  private rowList(row: 'main' | 'sub'): (SlotState | null)[] {
    return row === 'sub' ? this.subSlotList : this.slotList;
  }

  /** 花瓣实例 → 槽运行态 */
  private makeSlot(item: { id: string; rarity: number }): SlotState {
    const def = getPetal(item.id);
    const hp = petalMaxHp(def, item.rarity);
    return { id: item.id, rarity: item.rarity, hp, maxHp: hp, hitCd: 0, reloadT: 0, broken: false, regenT: 0 };
  }

  /** 槽运行态 → 背包实例(被顶替/卸下的花瓣都进背包,不丢失) */
  private slotToInv(s: SlotState): void {
    this.inv.push({ uid: this.nextUid++, id: s.id, rarity: s.rarity });
  }

  /** 背包花瓣装备到指定栏的槽;槽里原有花瓣退回背包 */
  private equip(uid: number, slot: number, row: 'main' | 'sub' = 'main'): void {
    if (slot < 0 || slot >= C.MAX_SLOTS || slot >= this.slots) return;
    const idx = this.inv.findIndex((it) => it.uid === uid);
    if (idx < 0) return;
    const list = this.rowList(row);
    const item = this.inv.splice(idx, 1)[0];
    const prev = list[slot];
    list[slot] = this.makeSlot(item);
    if (prev) this.slotToInv(prev);
    this.updateSlots();
    this.emitYou();
    this.save();
  }

  /** 卸下指定栏的槽到背包(拖到槽外/丢弃格都用这条,不再掉到地上) */
  private unequip(slot: number, row: 'main' | 'sub' = 'main'): void {
    if (slot < 0 || slot >= C.MAX_SLOTS) return;
    const list = this.rowList(row);
    const s = list[slot];
    if (!s) return;
    this.slotToInv(s);
    list[slot] = null;
    this.emitYou();
    this.save();
  }

  /** 主槽与副槽同位置交换(单击花瓣触发) */
  private swapSlot(slot: number): void {
    if (slot < 0 || slot >= this.slots || slot >= C.MAX_SLOTS) return;
    const a = this.slotList[slot];
    const b = this.subSlotList[slot];
    if (!a && !b) return;
    this.slotList[slot] = b;
    this.subSlotList[slot] = a;
    this.emitYou();
    this.save();
  }

  /** 槽间移动:空目标=移动,占用=两片都进背包(副槽不可堆叠) */
  private moveSlot(from: number, to: number, fromRow: 'main' | 'sub', toRow: 'main' | 'sub'): void {
    if (from < 0 || from >= C.MAX_SLOTS || to < 0 || to >= C.MAX_SLOTS || to >= this.slots) return;
    const src = this.rowList(fromRow);
    const dst = this.rowList(toRow);
    const s = src[from];
    if (!s) return;
    const prev = dst[to];
    src[from] = null;
    dst[to] = s;
    if (prev) this.slotToInv(prev);
    this.emitYou();
    this.save();
  }

  private dropItem(uid: number): void {
    const idx = this.inv.findIndex((it) => it.uid === uid);
    if (idx < 0) return;
    const item = this.inv.splice(idx, 1)[0];
    this.spawnDrop(item.id, item.rarity, this.x + rand(-24, 24), this.y + rand(-24, 24));
  }

  private craft(id: string, rarity: number): void {
    const matching = this.inv.filter((it) => it.id === id && it.rarity === rarity);
    if (matching.length < C.CRAFT_INPUT) return;
    const take = new Set(matching.slice(0, C.CRAFT_INPUT).map((it) => it.uid));
    this.inv = this.inv.filter((it) => !take.has(it.uid));
    const chance = C.CRAFT_SUCCESS[rarity] ?? 0;
    if (Math.random() < chance) {
      this.inv.push({ uid: this.nextUid++, id, rarity: rarity + 1 });
      this.onEv?.('craft_ok', rarity + 1);
    } else {
      const lost = 1 + Math.floor(Math.random() * 4);
      const keep = Math.max(0, C.CRAFT_INPUT - lost);
      for (let i = 0; i < keep; i++) this.inv.push({ uid: this.nextUid++, id, rarity });
      this.onEv?.('craft_fail');
    }
    this.updateSlots();
    this.save();
  }

  private autoEquip(): void {
    for (let i = 0; i < this.slots && i < C.MAX_SLOTS; i++) {
      if (this.slotList[i]) continue;
      if (this.inv.length === 0) break;
      const item = this.inv.shift()!;
      this.slotList[i] = this.makeSlot(item);
    }
  }

  private updateSlots(): void {
    // 槽位随等级解锁(5 起,每 3 级 +1,上限 10),与 florr 一致
    this.slots = Math.min(C.MAX_SLOTS, 5 + Math.floor((this.level - 1) / 3));
  }

  // ---------- 状态输出 ----------

  private emitYou(): void {
    const wire = (s: SlotState | null): SlotWire | null => {
      if (!s) return null;
      const def = getPetal(s.id);
      if (s.broken) {
        const max = reloadFor(def);
        const cdPct = Math.max(0, Math.min(1, s.regenT / max));
        return { id: s.id, rarity: s.rarity, hpPct: 0, cdPct, broken: true } as SlotWire;
      }
      const cdPct = def.reload > 0 ? Math.max(0, Math.min(1, s.reloadT / def.reload)) : 0;
      return { id: s.id, rarity: s.rarity, hpPct: s.maxHp > 0 ? s.hp / s.maxHp : 0, cdPct } as SlotWire;
    };
    const slotList = this.slotList.map(wire);
    const subSlotList = this.subSlotList.map(wire);
    const s: SelfState = {
      id: this.selfId,
      name: this.name,
      level: this.level,
      xp: this.xp,
      xpNeed: C.xpForLevel(this.level),
      hp: this.hp,
      maxHp: this.maxHp,
      totalXp: Math.floor(this.totalXp),
      playSeconds: Math.floor(this.playSeconds),
      slots: this.slots,
      slotList,
      subSlotList,
      inv: this.inv.map((it) => ({ uid: it.uid, id: it.id, rarity: it.rarity })),
      dead: this.dead,
      kills: this.kills,
      invuln: Math.max(0, this.invulnUntil - this.time),
    };
    this.self = s;
    this.onYou?.(s);
  }

  private syncEnts(): void {
    const now = performance.now();
    // 自己
    let me = this.ents.get(this.selfId);
    if (!me) {
      me = { kind: 'p', x: this.x, y: this.y, px: this.x, py: this.y, stamp: now, bornAt: now };
      this.ents.set(this.selfId, me);
    } else {
      me.px = me.x;
      me.py = me.y;
      me.x = this.x;
      me.y = this.y;
      me.stamp = now;
    }
    me.ang = this.ang;
    me.hpPct = this.maxHp > 0 ? this.hp / this.maxHp : 0;
    me.name = this.name;

    for (const m of this.mobs.values()) {
      let e = this.ents.get(m.id);
      if (!e) {
        e = { kind: 'm', x: m.x, y: m.y, px: m.x, py: m.y, stamp: now, bornAt: now };
        this.ents.set(m.id, e);
      } else {
        e.px = e.x;
        e.py = e.y;
        e.x = m.x;
        e.y = m.y;
        e.stamp = now;
      }
      e.species = m.species;
      e.rarity = m.rarity;
      e.r = m.radius;
      e.hitFlash = m.hitFlash;
      e.hpPct = m.maxHp > 0 ? m.hp / m.maxHp : 0;
    }

    for (const d of this.drops.values()) {
      let e = this.ents.get(d.id);
      if (!e) {
        e = { kind: 'd', x: d.x, y: d.y, px: d.x, py: d.y, stamp: now, bornAt: now };
        this.ents.set(d.id, e);
      } else {
        e.px = e.x;
        e.py = e.y;
        e.x = d.x;
        e.y = d.y;
        e.stamp = now;
      }
      e.petalId = d.petalId;
      e.rarity = d.rarity;
      e.attractPct = d.attractT === undefined ? undefined : Math.min(1, d.attractT / PICKUP_ATTRACT_TIME);
    }

    for (const p of this.projs.values()) {
      let e = this.ents.get(p.id);
      if (!e) {
        e = { kind: 'b', x: p.x, y: p.y, px: p.x, py: p.y, stamp: now, bornAt: now };
        this.ents.set(p.id, e);
      } else {
        e.px = e.x;
        e.py = e.y;
        e.x = p.x;
        e.y = p.y;
        e.stamp = now;
      }
      e.vx = p.vx;
      e.vy = p.vy;
      e.projKind = p.kind;
    }

    for (const w of this.webs.values()) {
      let e = this.ents.get(w.id);
      if (!e) {
        e = { kind: 'w', x: w.x, y: w.y, px: w.x, py: w.y, stamp: now, bornAt: now };
        this.ents.set(w.id, e);
      }
      e.r = w.r;
    }

    // 清理已消失实体
    for (const id of this.ents.keys()) {
      if (id === this.selfId) continue;
      if (this.mobs.has(id) || this.drops.has(id) || this.projs.has(id) || this.webs.has(id)) continue;
      this.ents.delete(id);
    }
  }

  // ---------- 存档 ----------

  private load(): void {
    try {
      const acc = localStorage.getItem(ACCOUNT_KEY);
      if (acc) this.name = acc;
      const raw = localStorage.getItem(SAVE_KEY);
      if (raw) {
        const d = JSON.parse(raw) as {
          level?: number;
          xp?: number;
          totalXp?: number;
          playSeconds?: number;
          kills?: number;
          inv?: { id: string; rarity: number }[];
          slotsList?: ({ id: string; rarity: number } | null)[];
          subSlotsList?: ({ id: string; rarity: number } | null)[];
        };
        this.level = Math.max(1, d.level ?? 1);
        this.xp = Math.max(0, d.xp ?? 0);
        this.totalXp = Math.max(this.xp, d.totalXp ?? 0);
        this.playSeconds = Math.max(0, d.playSeconds ?? 0);
        this.kills = Math.max(0, d.kills ?? 0);
        this.inv = (d.inv ?? [])
          .filter((it) => it && typeof it.id === 'string')
          .map((it) => ({ uid: this.nextUid++, id: it.id, rarity: it.rarity | 0 }));
        if (Array.isArray(d.slotsList)) {
          for (let i = 0; i < d.slotsList.length && i < C.MAX_SLOTS; i++) {
            const s = d.slotsList[i];
            if (s) this.slotList[i] = this.makeSlot(s);
          }
        }
        if (Array.isArray(d.subSlotsList)) {
          for (let i = 0; i < d.subSlotsList.length && i < C.MAX_SLOTS; i++) {
            const s = d.subSlotsList[i];
            if (s) this.subSlotList[i] = this.makeSlot(s);
          }
        }
      }
    } catch {
      /* 存档损坏则从空白开始 */
    }
    const empty = this.inv.length === 0 && this.slotList.every((s) => !s) && this.subSlotList.every((s) => !s);
    if (empty) {
      this.inv = C.START_KIT.map((id) => ({ uid: this.nextUid++, id, rarity: 0 }));
    }
  }

  private save(): void {
    try {
      const data = {
        level: this.level,
        xp: this.xp,
        totalXp: Math.floor(this.totalXp),
        playSeconds: Math.floor(this.playSeconds),
        kills: this.kills,
        inv: this.inv.map((it) => ({ id: it.id, rarity: it.rarity })),
        slotsList: this.slotList.map((s) => (s ? { id: s.id, rarity: s.rarity } : null)),
        subSlotsList: this.subSlotList.map((s) => (s ? { id: s.id, rarity: s.rarity } : null)),
      };
      localStorage.setItem(SAVE_KEY, JSON.stringify(data));
    } catch {
      /* ignore */
    }
  }
}
