// glorr 世界渲染:背景 / 实体 / 粒子 / 浮动文字
import { DROP_DESPAWN, RARITY_COLORS, rarityName, textOn } from '@/data/rules';
import { localizedName, t } from '@/i18n';
import { BIOMES, GARDEN_HALF, LAKE, mapData } from '@/sim/geometry';
import { getGardenCanvas } from '@/view/garden';
import { MOBS } from '@/data/mobs';
import { getPetal, orbitRadius, rotationSpeed } from '@/data/petals';
import type { Camera } from '@/view/camera';
import type { EntState, GameConn } from '@/sim/conn';
import { drawDirectionArrow, drawFlower, drawMob, drawPetal, drawPetalIcon } from '@/view/sprites';
import { clamp, lerp, smoothstep, TAU } from '@/sim/math';

export interface SelfView {
  x: number;
  y: number;
  ang: number;
  /** 鼠标实时指向角:箭头头始终追踪鼠标,不受移动延迟影响 */
  pointerAng: number;
  /** 花朵到鼠标的距离:箭头长度动态变化,箭头头正好落在鼠标处 */
  pointerLen: number;
  /** 当前地图 id */
  mapId: string;
  /** 传送过场期间由过场画布单独绘制花朵,游戏层隐藏本体避免重影 */
  hideSelf?: boolean;
  hpPct: number;
  invuln: boolean;
  slotAngles: number[];
  /** 姿态意图:攻击 1 / 防御 -1 / 普通 0,驱动花朵表情 */
  stance?: -1 | 0 | 1;
}

export interface FloatText {
  x: number;
  y: number;
  text: string;
  life: number;
  color: string;
}

const ZONE_TINT: Record<string, string> = {};
void ZONE_TINT;

interface MobDeathFx {
  species: number;
  x: number;
  y: number;
  r: number;
  rarity: number;
  ang: number;
  at: number;
}
interface DeathHeadFx {
  x: number;
  y: number;
  ang: number;
  at: number;
}

export class Renderer {
  private mobAngles = new Map<number, number>();
  /** 怪物死亡的 0.1s 残影:变红 + 放大 + 渐隐 */
  private mobDeaths: MobDeathFx[] = [];
  /** 玩家死亡时头部保持原地,0.5s 内平滑倾斜 45° */
  private deathHead: DeathHeadFx | null = null;
  private currentMap = 'garden';
  floats: FloatText[] = [];
  /** 显示伤害数字 */
  showDamage = true;
  /** 隐藏核导弹/无花果/灰烬叶等特殊特效 */
  hideSpecialFx = false;
  /** 纹理画质:低画质关闭图像平滑 */
  smoothTextures = true;

  private entityCanvas: HTMLCanvasElement | null = null;
  private panelCanvas: HTMLCanvasElement | null = null;
  private tooltipCanvas: HTMLCanvasElement | null = null;

  constructor(private canvas: HTMLCanvasElement) {
    this.entityCanvas = document.getElementById('entityCanvas') as HTMLCanvasElement | null;
    this.panelCanvas = document.getElementById('panelCanvas') as HTMLCanvasElement | null;
    this.tooltipCanvas = document.getElementById('tooltipCanvas') as HTMLCanvasElement | null;
  }

  resize(dpr: number): void {
    const w = window.innerWidth;
    const h = window.innerHeight;
    for (const c of [this.canvas, this.entityCanvas, this.panelCanvas, this.tooltipCanvas]) {
      if (!c) continue;
      c.width = Math.floor(w * dpr);
      c.height = Math.floor(h * dpr);
      c.style.width = `${w}px`;
      c.style.height = `${h}px`;
    }
  }

  addFloat(x: number, y: number, text: string, color = '#fff'): void {
    this.floats.push({ x, y, text, life: 1.2, color });
  }

  /** 怪物死亡瞬间:在 0.1s 内变红、放大、渐透明 */
  addMobDeath(e: EntState): void {
    if (e.kind !== 'm' || e.species === undefined) return;
    const mvx = e.x - e.px;
    const mvy = e.y - e.py;
    this.mobDeaths.push({
      species: e.species,
      x: e.x,
      y: e.y,
      r: e.r ?? 24,
      rarity: e.rarity ?? 0,
      ang: Math.hypot(mvx, mvy) > 0.4 ? Math.atan2(mvy, mvx) : 0,
      at: performance.now(),
    });
    if (this.mobDeaths.length > 48) this.mobDeaths.shift();
  }

  /** 玩家死亡:头部留在原地并平滑旋转 45° */
  showDeathHead(x: number, y: number, ang: number): void {
    this.deathHead = { x, y, ang, at: performance.now() };
  }

  clearDeathHead(): void {
    this.deathHead = null;
  }

  /** 自检钩子:当前活跃动画数量 */
  get fxCounts(): { mobDeaths: number; deathHead: boolean } {
    return { mobDeaths: this.mobDeaths.length, deathHead: !!this.deathHead };
  }

  /** 世界层:底图 + 地形 + 区域标签 */
  drawWorld(dpr: number, camera: Camera, self: SelfView, time: number): void {
    const c = this.canvas.getContext('2d');
    if (!c) return;
    const w = window.innerWidth;
    const h = window.innerHeight;
    this.currentMap = self.mapId;
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    c.fillStyle = '#1b2a20';
    c.fillRect(0, 0, w, h);
    this.setWorldTransform(c, dpr, camera);
    this.drawBackground(c, camera, w, h, time);
  }

  /** 实体层:掉落/怪物/花瓣/弹丸/粒子 */
  drawEntitiesLayer(
    dpr: number,
    camera: Camera,
    net: GameConn,
    self: SelfView,
    time: number,
    particles: { draw: (c: CanvasRenderingContext2D) => void },
  ): void {
    const c = this.entityCanvas?.getContext('2d');
    if (!c) return;
    const w = window.innerWidth;
    const h = window.innerHeight;
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.clearRect(0, 0, this.entityCanvas!.width, this.entityCanvas!.height);
    this.setWorldTransform(c, dpr, camera);
    this.drawEntities(c, camera, net, self, time);
    particles.draw(c);
    void w; void h;
  }

  /** 面板层:屏幕空间暗角(在 game-surface 外,不被 HUD 上下文裁剪) */
  drawPanel(dpr: number): void {
    const c = this.panelCanvas?.getContext('2d');
    if (!c) return;
    const w = window.innerWidth;
    const h = window.innerHeight;
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.clearRect(0, 0, this.panelCanvas!.width, this.panelCanvas!.height);
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    const vg = c.createRadialGradient(w / 2, h / 2, Math.min(w, h) * 0.42, w / 2, h / 2, Math.max(w, h) * 0.75);
    vg.addColorStop(0, 'rgba(0,0,0,0)');
    vg.addColorStop(1, 'rgba(10,20,8,0.38)');
    c.fillStyle = vg;
    c.fillRect(0, 0, w, h);
  }

  /** 提示层:浮动伤害数字 */
  drawTooltip(dpr: number, camera: Camera): void {
    const c = this.tooltipCanvas?.getContext('2d');
    if (!c) return;
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.clearRect(0, 0, this.tooltipCanvas!.width, this.tooltipCanvas!.height);
    this.setWorldTransform(c, dpr, camera);
    if (this.showDamage) this.drawFloats(c);
    else this.floats.length = 0;
  }

  /** 兼容旧调用:四层一次性绘制(自检/调试用) */
  draw(
    ctx: CanvasRenderingContext2D,
    dpr: number,
    camera: Camera,
    net: GameConn,
    self: SelfView,
    time: number,
    particles: { draw: (c: CanvasRenderingContext2D) => void },
  ): void {
    this.currentMap = self.mapId;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = '#1b2a20';
    ctx.fillRect(0, 0, window.innerWidth, window.innerHeight);
    this.setWorldTransform(ctx, dpr, camera);
    this.drawBackground(ctx, camera, window.innerWidth, window.innerHeight, time);
    this.drawEntities(ctx, camera, net, self, time);
    particles.draw(ctx);
    if (this.showDamage) this.drawFloats(ctx);
    else this.floats.length = 0;
  }

  private setWorldTransform(c: CanvasRenderingContext2D, dpr: number, camera: Camera): void {
    const z = camera.zoom;
    c.setTransform(
      dpr * z, 0, 0, dpr * z,
      dpr * (window.innerWidth / 2 - camera.x * z),
      dpr * (window.innerHeight / 2 - camera.y * z),
    );
  }

  // ---------- 背景 ----------

  private drawBackground(ctx: CanvasRenderingContext2D, cam: Camera, w: number, h: number, time: number): void {
    const m = mapData(this.currentMap);
    const H = m.half;
    // 程序化底图(地形/障碍/传送门)一次性烘焙,这里只 blit
    const garden = getGardenCanvas(this.currentMap);
    if (garden) {
      ctx.imageSmoothingEnabled = this.smoothTextures;
      ctx.drawImage(garden, -H, -H, H * 2, H * 2);
    } else {
      ctx.fillStyle = m.ground;
      ctx.fillRect(-H, -H, H * 2, H * 2);
    }

    // 湖泊水波动画(叠加在底图湖面上)
    if (m.lake) this.drawLake(ctx, time);
    // 传送门:florr 风格白色半透明六边形堆叠 + 白色微粒
    this.drawPortals(ctx, time);
    // 分层刷怪区标签
    this.drawZoneLabels(ctx);
    // 传送门目的地标签(动态语言,不受底图缓存影响)
    this.drawPortalLabels(ctx);
    void cam;
    void w;
    void h;
  }

  /** 湖面动态水波 */
  private drawLake(ctx: CanvasRenderingContext2D, time: number): void {
    const { x, y, rx, ry } = mapData(this.currentMap).lake ?? LAKE;
    ctx.save();
    ctx.beginPath();
    ctx.ellipse(x, y, rx, ry, 0, 0, TAU);
    ctx.clip();
    ctx.globalCompositeOperation = 'lighter';
    for (let i = 0; i < 6; i++) {
      const phase = time * 0.5 + i * 1.7;
      const yy = y - ry + (((phase * 70) % (ry * 2)) + ry * 2) % (ry * 2);
      ctx.strokeStyle = 'rgba(255,255,255,0.05)';
      ctx.lineWidth = 5;
      ctx.beginPath();
      ctx.ellipse(x, yy, rx * 0.92, 7, 0, 0, TAU);
      ctx.stroke();
    }
    ctx.restore();
  }

  /** 分层刷怪区文字标签(淡) */
  private drawZoneLabels(ctx: CanvasRenderingContext2D): void {
    const labels = [
      { r: 1450, t: t('zone.inner') },
      { r: 2100, t: t('zone.mid') },
      { r: 2780, t: t('zone.outer') },
    ];
    ctx.save();
    ctx.fillStyle = 'rgba(255,255,255,0.13)';
    ctx.font = '700 56px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (const l of labels) ctx.fillText(l.t, 0, -l.r);
    ctx.font = '700 72px system-ui, sans-serif';
    for (const b of BIOMES) {
      ctx.fillText(localizedName(b.name, b.en), (b.x0 + b.x1) / 2, (b.y0 + b.y1) / 2);
    }
    ctx.restore();
  }

  /**
   * florr 官方传送门外观:白色半透明六边形层叠旋转 + 白点飞散。
   * 不烘焙进底图,保证六边形持续转动;半径保持较小,与玩家体型接近。
   */
  private drawPortals(ctx: CanvasRenderingContext2D, time: number): void {
    const portals = mapData(this.currentMap).portals;
    if (!portals.length) return;
    ctx.save();
    for (let pi = 0; pi < portals.length; pi++) {
      const p = portals[pi];
      ctx.save();
      ctx.translate(p.x, p.y);
      ctx.globalCompositeOperation = 'screen';
      const layers = [
        { r: 22, alpha: 0.10, spin: 0.28, phase: 0 },
        { r: 16, alpha: 0.16, spin: -0.44, phase: 0.55 },
        { r: 11, alpha: 0.22, spin: 0.68, phase: 1.1 },
      ];
      for (const layer of layers) {
        ctx.save();
        ctx.rotate(layer.phase + time * layer.spin);
        ctx.beginPath();
        for (let k = 0; k < 6; k++) {
          const a = (k / 6) * TAU - Math.PI / 6;
          const x = Math.cos(a) * layer.r;
          const y = Math.sin(a) * layer.r;
          if (k === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
        }
        ctx.closePath();
        ctx.fillStyle = `rgba(255,255,255,${layer.alpha})`;
        ctx.strokeStyle = 'rgba(255,255,255,0.82)';
        ctx.lineWidth = 1.4;
        ctx.fill();
        ctx.stroke();
        ctx.restore();
      }
      // 白色微粒:从门心向外漂浮并淡出
      for (let i = 0; i < 8; i++) {
        const cycle = (time * 16 + i * 9 + pi * 5) % 26;
        const d = 7 + cycle;
        const a = i * 2.399 + pi * 1.3 + time * (0.5 + (i % 3) * 0.16);
        ctx.globalAlpha = Math.max(0, 1 - cycle / 26) * 0.9;
        ctx.fillStyle = '#ffffff';
        ctx.beginPath();
        ctx.arc(Math.cos(a) * d, Math.sin(a) * d, 1.1 + (i % 2) * 0.5, 0, TAU);
        ctx.fill();
      }
      ctx.restore();
    }
    ctx.restore();
  }

  /** 传送门目的地标签:让每扇门通向哪里一目了然(含蚂蚁地狱) */
  private drawPortalLabels(ctx: CanvasRenderingContext2D): void {
    const portals = mapData(this.currentMap).portals;
    ctx.save();
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (const p of portals) {
      if (!p.to) continue;
      const label = t(`map.${p.to}`).replace(/^map\./, '');
      ctx.font = '700 22px system-ui, sans-serif';
      ctx.lineWidth = 5;
      ctx.strokeStyle = 'rgba(0,0,0,0.7)';
      ctx.strokeText(label, p.x, p.y - 42);
      ctx.fillStyle = '#c8ffcf';
      ctx.fillText(label, p.x, p.y - 42);
    }
    ctx.restore();
  }

  // ---------- 实体 ----------

  private drawEntities(ctx: CanvasRenderingContext2D, cam: Camera, net: GameConn, self: SelfView, time: number): void {
    // 蛛网(最底层)
    for (const e of net.ents.values()) {
      if (e.kind !== 'w') continue;
      const [rx, ry] = net.renderPos(e);
      if (!this.inView(cam, rx, ry, e.r ?? 70)) continue;
      ctx.save();
      ctx.globalAlpha = 0.4;
      ctx.strokeStyle = 'rgba(255,255,255,0.9)';
      ctx.lineWidth = 1.5;
      const r = e.r ?? 70;
      ctx.beginPath();
      ctx.arc(rx, ry, r, 0, TAU);
      ctx.moveTo(rx - r, ry);
      ctx.lineTo(rx + r, ry);
      ctx.moveTo(rx, ry - r);
      ctx.lineTo(rx, ry + r);
      for (let i = 0; i < 3; i++) {
        const a = (i / 3) * Math.PI;
        ctx.moveTo(rx - Math.cos(a) * r, ry - Math.sin(a) * r);
        ctx.lineTo(rx + Math.cos(a) * r, ry + Math.sin(a) * r);
      }
      ctx.stroke();
      ctx.restore();
    }

    // 掉落物
    for (const e of net.ents.values()) {
      if (e.kind !== 'd' || !e.petalId) continue;
      const [rx, ry] = net.renderPos(e);
      if (!this.inView(cam, rx, ry, 30)) continue;
      const rarity = e.rarity ?? 0;
      // 存续淡出
      const age = (performance.now() - e.bornAt) / 1000;
      const limit = DROP_DESPAWN[rarity];
      let alpha = 1;
      if (Number.isFinite(limit) && age > limit - 2) alpha = clamp((limit - age) / 2, 0, 1);
      if (alpha <= 0) continue;
      // 掉落出场:0.5s 从地面旋转着放大;拾取时被吸向花心并同步缩小
      const spawnP = clamp(Math.max(0, age) / 0.5, 0, 1);
      const spawnEase = 1 - Math.pow(1 - spawnP, 3);
      const attract = clamp(e.attractPct ?? 0, 0, 1);
      // 掉落物 = 稀有度底色的方形卡片(图标 + 名称 + 品质),轻微呼吸
      const def = getPetal(e.petalId);
      const bg = RARITY_COLORS[rarity] ?? '#8a8f95';
      const fg = textOn(bg);
      const breath = 1 + 0.05 * Math.sin(time * 3 + rx * 0.01 + ry * 0.007);
      const S = 78;
      if (spawnP < 1) {
        ctx.save();
        ctx.globalAlpha = alpha * (1 - spawnP) * 0.35;
        ctx.fillStyle = '#000';
        ctx.beginPath();
        ctx.ellipse(rx, ry + 34, 28 - spawnP * 10, 8 - spawnP * 3, 0, 0, TAU);
        ctx.fill();
        ctx.restore();
      }
      ctx.save();
      ctx.translate(rx, ry + (1 - spawnEase) * 18);
      ctx.rotate(spawnP < 1 ? spawnEase * TAU : attract * 0.6);
      const scale = (0.18 + 0.82 * spawnEase) * (1 - 0.85 * attract) * breath;
      ctx.scale(scale, scale * (0.55 + 0.45 * spawnEase));
      ctx.globalAlpha = alpha;
      ctx.fillStyle = bg;
      ctx.strokeStyle = 'rgba(0,0,0,0.55)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.roundRect(-S / 2, -S / 2, S, S, 5);
      ctx.fill();
      ctx.stroke();
      drawPetalIcon(ctx, e.petalId, 0, -12, 22, rarity);
      ctx.fillStyle = fg;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.font = '700 14px system-ui, sans-serif';
      const pname = localizedName(def.name, def.en);
      ctx.fillText(pname.length > 6 ? pname.slice(0, 6) : pname, 0, 15);
      ctx.font = '700 11px system-ui, sans-serif';
      ctx.fillText(rarityName(rarity), 0, 30);
      ctx.restore();
    }

    // 怪物
    for (const [id, e] of net.ents) {
      if (e.kind !== 'm' || e.species === undefined) continue;
      const [rx, ry] = net.renderPos(e);
      const def = MOBS[e.species];
      if (!def) continue;
      const mobRadius = e.r ?? def.radius;
      if (!this.inView(cam, rx, ry, mobRadius + 60)) continue;
      // 朝向:由位移推导并平滑
      const mvx = e.x - e.px;
      const mvy = e.y - e.py;
      let ang = this.mobAngles.get(id) ?? 0;
      if (Math.hypot(mvx, mvy) > 0.4) {
        const target = Math.atan2(mvy, mvx);
        let d = (target - ang) % TAU;
        if (d > Math.PI) d -= TAU;
        if (d < -Math.PI) d += TAU;
        ang += d * 0.35;
        this.mobAngles.set(id, ang);
      }
      drawMob(ctx, e.species, rx, ry, mobRadius, ang, e.rarity ?? 0, time, e.hpPct ?? 1, e.hitFlash ?? 0);
    }

    // 怪物死亡残影:0.1s 内同时变红、放大、渐透明,然后消失
    const nowMs = performance.now();
    for (let i = this.mobDeaths.length - 1; i >= 0; i--) {
      const fx = this.mobDeaths[i];
      const p = (nowMs - fx.at) / 100;
      if (p >= 1) { this.mobDeaths.splice(i, 1); continue; }
      if (!this.inView(cam, fx.x, fx.y, fx.r + 80)) continue;
      ctx.save();
      ctx.globalAlpha = 1 - p;
      ctx.translate(fx.x, fx.y);
      const grow = 1 + 0.35 * p;
      ctx.scale(grow, grow);
      drawMob(ctx, fx.species, 0, 0, fx.r, fx.ang, fx.rarity, time, 0, 0, {
        tint: '#ff3b3b',
        noLabel: true,
      });
      ctx.restore();
    }

    // 其他玩家
    for (const [id, e] of net.ents) {
      if (e.kind !== 'p' || id === net.selfId || !e.name) continue;
      const [rx, ry] = net.renderPos(e);
      if (!this.inView(cam, rx, ry, 120)) continue;
      const loadout = (net.othersLoadout.get(id) ?? []).map(([pid, rarity]) => ({ id: pid, rarity }));
      this.drawPlayerWithPetals(ctx, rx, ry, e.ang ?? 0, e.name, e.hpPct ?? 1, loadout, time, false, 0, undefined, 1);
    }

    // 弹丸
    for (const e of net.ents.values()) {
      if (e.kind !== 'b') continue;
      const [rx, ry] = net.renderPos(e);
      if (!this.inView(cam, rx, ry, 40)) continue;
      const ang = Math.atan2(e.vy ?? 0, e.vx ?? 0);
      ctx.save();
      ctx.translate(rx, ry);
      ctx.rotate(ang);
      if (e.projKind === 'web') {
        ctx.fillStyle = 'rgba(255,255,255,0.9)';
        ctx.strokeStyle = '#cfd6e0';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.arc(0, 0, 6, 0, TAU);
        ctx.fill();
        ctx.stroke();
      } else if (e.projKind === 'sting') {
        ctx.fillStyle = '#ffd94d';
        ctx.strokeStyle = '#8a6d10';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(7, 0);
        ctx.lineTo(-5, 3.4);
        ctx.lineTo(-5, -3.4);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
      } else if (e.projKind === 'pea') {
        ctx.fillStyle = '#8be07b';
        ctx.strokeStyle = '#3f7a33';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.arc(0, 0, 4.5, 0, TAU);
        ctx.fill();
        ctx.stroke();
      } else {
        // 导弹
        ctx.fillStyle = '#f0f0f0';
        ctx.strokeStyle = '#555';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.ellipse(0, 0, 7, 3.6, 0, 0, TAU);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = '#e05252';
        ctx.beginPath();
        ctx.moveTo(7, 0);
        ctx.lineTo(2.5, 2.6);
        ctx.lineTo(2.5, -2.6);
        ctx.closePath();
        ctx.fill();
      }
      ctx.restore();
    }

    // 死亡时花瓣/箭头消失,头部留在原地倾斜;活着则照常绘制
    const dead = net.self?.dead === true;
    if (!dead && !self.hideSelf) {
      drawDirectionArrow(ctx, self.x, self.y, self.pointerAng, self.pointerLen, 0.6);
      // 自己(最上层)
      const mood = self.stance === 1 ? 'attack' : self.stance === -1 ? 'defend' : 'normal';
      this.drawPlayerWithPetals(ctx, self.x, self.y, self.ang, '', self.hpPct, net.self?.slotList ?? [], time, true, self.invuln ? 1 : 0, self.slotAngles, net.stanceScale(), mood);
    } else if (dead) {
      this.drawDeathHead(ctx);
    }
  }

  /** 死亡头部:0.5s 内平滑旋转 45°,之后保持倾斜直到复活 */
  private drawDeathHead(ctx: CanvasRenderingContext2D): void {
    const fx = this.deathHead;
    if (!fx) return;
    const p = clamp((performance.now() - fx.at) / 500, 0, 1);
    const ease = p * p * (3 - 2 * p);
    ctx.save();
    ctx.translate(fx.x, fx.y);
    ctx.rotate(ease * Math.PI / 4);
    drawFlower(ctx, 0, 0, 18, fx.ang, { color: '#f0d064', mood: 'dead' });
    ctx.restore();
  }

  /** 绘制花朵 + 轨道花瓣(自己也用同一套逻辑) */
  private drawPlayerWithPetals(
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    ang: number,
    name: string,
    hpPct: number,
    slotList: ({ id: string; rarity: number; hpPct?: number; cdPct?: number; broken?: boolean } | null)[],
    time: number,
    isSelf: boolean,
    invulnFlag: number,
    selfAngles?: number[],
    scale = 1,
    mood: 'normal' | 'attack' | 'defend' | 'dead' = 'normal',
  ): void {
    const orbit = orbitRadius(slotList) * scale;
    const rot = rotationSpeed(slotList);
    for (let i = 0; i < slotList.length; i++) {
      const s = slotList[i];
      if (!s) continue;
      const def = getPetal(s.id);
      const angle = selfAngles ? selfAngles[i] : i * (TAU / Math.max(1, slotList.length)) + rot * time;
      // 装填 / 破碎再生动画:缩回花心 → 冷却结束重新长出
      // 原版所有花瓣都有回收动画,远程只是更明显(有明确装填时间)
      const cd = s.cdPct ?? 0;
      let radius = orbit;
      let size = 9;
      let alpha = (s.hpPct ?? 1) < 0.35 ? 0.55 + (s.hpPct ?? 1) : 1;
      if (s.broken) {
        radius = orbit * 0.12;
        size = 5;
        alpha = 0.28;
      } else if (cd > 0.001 && (def.kind === 'ranged' || def.reload > 0)) {
        const grow = smoothstep(((1 - cd) - 0.62) / 0.38);
        radius = orbit * (0.2 + 0.8 * grow);
        size = 9 * (0.62 + 0.38 * grow);
        alpha *= 0.5 + 0.5 * grow;
      }
      const px = x + Math.cos(angle) * radius;
      const py = y + Math.sin(angle) * radius;
      drawPetal(ctx, s.id, px, py, size, angle, s.rarity, alpha);
    }
    drawFlower(ctx, x, y, 18, ang, {
      invuln: invulnFlag > 0,
      name: name || undefined,
      hpPct,
      mood,
    });
  }

  private inView(cam: Camera, x: number, y: number, pad: number): boolean {
    const z = cam.zoom;
    const halfW = window.innerWidth / 2 / z + pad;
    const halfH = window.innerHeight / 2 / z + pad;
    return Math.abs(x - cam.x) < halfW && Math.abs(y - cam.y) < halfH;
  }

  private drawFloats(ctx: CanvasRenderingContext2D): void {
    for (let i = this.floats.length - 1; i >= 0; i--) {
      const f = this.floats[i];
      f.life -= 1 / 60;
      if (f.life <= 0) {
        this.floats.splice(i, 1);
        continue;
      }
      const t = 1 - f.life / 1.2;
      ctx.save();
      ctx.globalAlpha = clamp(f.life / 0.5, 0, 1);
      ctx.font = '800 17px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.lineWidth = 4;
      ctx.strokeStyle = 'rgba(0,0,0,0.6)';
      const fy = f.y - 46 - t * 34;
      ctx.strokeText(f.text, f.x, fy);
      ctx.fillStyle = f.color;
      ctx.fillText(f.text, f.x, fy);
      ctx.restore();
    }
  }
}

export { lerp };
