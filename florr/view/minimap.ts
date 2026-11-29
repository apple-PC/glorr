// glorr 小地图(程序化花园)
import { BIOMES, GARDEN_HALF, PORTALS } from '@/sim/geometry';
import { getGardenCanvas } from '@/view/garden';
import { TAU } from '@/sim/math';
import type { GameConn } from '@/sim/conn';

export function drawMinimap(canvas: HTMLCanvasElement, net: GameConn, _mapRadius: number, _safeRadius: number): void {
  const c = canvas.getContext('2d');
  if (!c) return;
  const size = canvas.width;
  const inset = 4;

  c.clearRect(0, 0, size, size);

  // 花园底图
  const garden = getGardenCanvas();
  if (garden) {
    c.imageSmoothingEnabled = true;
    c.drawImage(garden, inset, inset, size - inset * 2, size - inset * 2);
  } else {
    c.fillStyle = '#46a35c';
    c.fillRect(inset, inset, size - inset * 2, size - inset * 2);
  }

  const scale = (size - inset * 2) / (GARDEN_HALF * 2);
  const cx = size / 2;
  const cy = size / 2;

  // 生态区色块(与底图同坐标,小尺寸下靠色块辨识)
  for (const b of BIOMES) {
    const bx = cx + b.x0 * scale;
    const by = cy + b.y0 * scale;
    const bw = (b.x1 - b.x0) * scale;
    const bh = (b.y1 - b.y0) * scale;
    c.globalAlpha = 0.35;
    c.fillStyle = b.ground;
    c.fillRect(bx, by, bw, bh);
    c.globalAlpha = 0.75;
    c.strokeStyle = b.ground;
    c.lineWidth = 1;
    c.strokeRect(bx, by, bw, bh);
    c.globalAlpha = 1;
  }

  // 传送门
  c.fillStyle = '#7ee07e';
  for (const p of PORTALS) {
    c.beginPath();
    c.arc(cx + p.x * scale, cy + p.y * scale, 2, 0, TAU);
    c.fill();
  }

  // 玩家
  for (const [id, e] of net.ents) {
    if (e.kind !== 'p') continue;
    const isSelf = id === net.selfId;
    c.fillStyle = isSelf ? '#ffffff' : 'rgba(255,235,160,0.95)';
    c.beginPath();
    c.arc(cx + e.x * scale, cy + e.y * scale, isSelf ? 3.2 : 2.2, 0, TAU);
    c.fill();
    if (isSelf) {
      c.strokeStyle = 'rgba(0,0,0,0.6)';
      c.lineWidth = 1;
      c.stroke();
    }
  }

  // 边框
  c.strokeStyle = 'rgba(255,255,255,0.6)';
  c.lineWidth = 2;
  c.strokeRect(inset, inset, size - inset * 2, size - inset * 2);
}
