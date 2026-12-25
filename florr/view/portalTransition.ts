// 传送过场:花朵螺旋收束 → 黑圈向内吞没 → 全黑切图 → 中心开口露出新地图。
// 该画布位于游戏层之上、HUD 之下,所以黑圈不会遮挡任何 UI 按钮。
import { drawFlower, drawPetal } from '@/view/sprites';
import { TAU } from '@/sim/math';
import type { Camera } from '@/view/camera';

const SPIN_MS = 900;
const CLOSE_MS = 720;
const HOLD_MS = 180;
const OPEN_MS = 820;

type Phase = 'idle' | 'spin' | 'close' | 'hold' | 'open';

interface TransitionSelf {
  slotList: ({ id: string; rarity: number; broken?: boolean } | null)[];
}

export class PortalTransition {
  active = false;
  /** 当前过场是否处于“本体花朵由过场层绘制”阶段 */
  get drawingSelf(): boolean {
    return this.phase === 'spin' || this.phase === 'close' || this.phase === 'hold';
  }
  private phase: Phase = 'idle';
  private elapsed = 0;
  private switched = false;
  private wx = 0;
  private wy = 0;
  private to = 'garden';
  private startAngle = 0;
  private dpr = 1;

  constructor(
    private canvas: HTMLCanvasElement | null,
    private onBlack: (to: string) => void,
  ) {}

  resize(dpr: number): void {
    this.dpr = dpr;
    if (!this.canvas) return;
    this.canvas.width = Math.round(window.innerWidth * dpr);
    this.canvas.height = Math.round(window.innerHeight * dpr);
    this.canvas.style.width = `${window.innerWidth}px`;
    this.canvas.style.height = `${window.innerHeight}px`;
  }

  start(to: string, x: number, y: number, startAngle = 0): void {
    if (!this.canvas || this.active) return;
    this.active = true;
    this.phase = 'spin';
    this.elapsed = 0;
    this.switched = false;
    this.to = to;
    this.wx = x;
    this.wy = y;
    this.startAngle = startAngle;
    this.canvas.classList.remove('hidden');
  }

  cancel(): void {
    this.active = false;
    this.phase = 'idle';
    this.switched = false;
    this.canvas?.classList.add('hidden');
    this.clear();
  }

  update(dt: number, camera: Camera, self: TransitionSelf): void {
    if (!this.canvas || !this.active) return;
    const ctx = this.canvas.getContext('2d');
    if (!ctx) return;
    this.elapsed += dt * 1000;

    // 阶段推进:旋转收束 → 黑圈收拢 → 全黑切图 → 中心开口
    if (this.phase === 'spin' && this.elapsed >= SPIN_MS) {
      this.phase = 'close';
      this.elapsed -= SPIN_MS;
    }
    if (this.phase === 'close' && this.elapsed >= CLOSE_MS) {
      this.phase = 'hold';
      this.elapsed -= CLOSE_MS;
    }
    if (this.phase === 'hold') {
      if (!this.switched) { this.switched = true; this.onBlack(this.to); }
      if (this.elapsed >= HOLD_MS) {
        this.phase = 'open';
        this.elapsed -= HOLD_MS;
      }
    }
    if (this.phase === 'open' && this.elapsed >= OPEN_MS) {
      this.cancel();
      return;
    }

    const w = window.innerWidth;
    const h = window.innerHeight;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);

    const cx = w / 2;
    const cy = h / 2;
    const maxR = Math.hypot(w, h) / 2 + 8;
    if (this.phase === 'close' || this.phase === 'hold' || this.phase === 'open') {
      let hole = 0;
      if (this.phase === 'close') hole = maxR * (1 - this.ease(this.elapsed / CLOSE_MS));
      if (this.phase === 'open') hole = maxR * this.ease(this.elapsed / OPEN_MS);
      ctx.beginPath();
      ctx.rect(0, 0, w, h);
      if (hole > 0.5) ctx.arc(cx, cy, hole, 0, TAU, true);
      ctx.fillStyle = '#000';
      ctx.fill('evenodd');
    }

    if (this.drawingSelf) this.drawSpinningFlower(ctx, camera, self);
  }

  private ease(p: number): number {
    const v = Math.max(0, Math.min(1, p));
    return v * v * (3 - 2 * v);
  }

  /** 花朵绕传送门中心公转,轨道半径逐渐归零;花脸保持自转 */
  private drawSpinningFlower(
    ctx: CanvasRenderingContext2D,
    camera: Camera,
    self: TransitionSelf,
  ): void {
    const totalMs = this.phase === 'spin'
      ? this.elapsed
      : SPIN_MS + (this.phase === 'close' ? this.elapsed : CLOSE_MS + Math.min(this.elapsed, HOLD_MS));
    const p = Math.min(1, totalMs / SPIN_MS);
    const t = totalMs / 1000;
    const [px, py] = camera.worldToScreen(this.wx, this.wy);
    const spin = this.startAngle + t * TAU * 2.3 + p * TAU * 0.8;
    const orbit = 46 * camera.zoom * Math.pow(1 - p, 1.35);
    const fx = px + Math.cos(spin) * orbit;
    const fy = py + Math.sin(spin) * orbit;
    const face = spin + t * TAU * 0.65;

    ctx.save();
    const slots = self.slotList.filter((s): s is { id: string; rarity: number; broken?: boolean } => !!s && !s.broken);
    const petalOrbit = 28 * camera.zoom * (1 - p * 0.55);
    for (let i = 0; i < slots.length; i++) {
      const a = spin + (i / Math.max(1, slots.length)) * TAU;
      drawPetal(
        ctx, slots[i].id,
        fx + Math.cos(a) * petalOrbit,
        fy + Math.sin(a) * petalOrbit,
        9 * camera.zoom, a, slots[i].rarity,
      );
    }
    drawFlower(ctx, fx, fy, 18 * camera.zoom, face, { hpPct: 1 });
    ctx.restore();
  }

  private clear(): void {
    if (!this.canvas) return;
    const ctx = this.canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
  }

  /** 自检钩子:当前过场状态 */
  get debugState(): { active: boolean; phase: Phase; switched: boolean } {
    return { active: this.active, phase: this.phase, switched: this.switched };
  }
}
