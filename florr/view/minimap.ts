// glorr 小地图:默认黑白轮廓(湖泊/圆石/边界/传送门),M 键切换刷怪分区
import { GARDEN_HALF, MAZE, MAZE_N, mapData } from '@/sim/geometry';
import { TAU } from '@/sim/math';
import type { GameConn } from '@/sim/conn';

export function drawMinimap(
  canvas: HTMLCanvasElement,
  net: GameConn,
  _mapRadius: number,
  _safeRadius: number,
  showZones = false,
  mapId = 'garden',
): void {
  const c = canvas.getContext('2d');
  if (!c) return;
  const size = canvas.width;
  const inset = 4;
  const map = mapData(mapId);
  const scale = (size - inset * 2) / (map.half * 2);
  const cx = size / 2;
  const cy = size / 2;

  c.clearRect(0, 0, size, size);
  c.fillStyle = '#0b0b0b';
  c.fillRect(inset, inset, size - inset * 2, size - inset * 2);

  // 刷怪分区:半透明色带 + 环线(仅 M 键开启时)
  if (showZones) {
    const colors = ['#5fd36e', '#e8c33a', '#e8703a', '#b06cd8'];
    let zi = 0;
    for (const z of map.zones) {
      const color = colors[zi++ % colors.length];
      c.globalAlpha = 0.16;
      c.fillStyle = color;
      if (z.id === 'myth') {
        for (const sx of [-1, 1]) {
          for (const sy of [-1, 1]) {
            c.fillRect(cx + sx * 1500 * scale, cy + sy * 1500 * scale, 1500 * scale, 1500 * scale);
          }
        }
      } else {
        c.beginPath();
        c.arc(cx, cy, z.r1 * scale, 0, TAU);
        c.arc(cx, cy, z.r0 * scale, 0, TAU, true);
        c.fill();
      }
      c.globalAlpha = 0.85;
      c.strokeStyle = color;
      c.lineWidth = 1;
      c.setLineDash([3, 3]);
      if (z.id === 'myth') {
        for (const sx of [-1, 1]) {
          for (const sy of [-1, 1]) {
            c.strokeRect(cx + sx * 1500 * scale, cy + sy * 1500 * scale, 1500 * scale, 1500 * scale);
          }
        }
      } else {
        c.beginPath();
        c.arc(cx, cy, z.r1 * scale, 0, TAU);
        c.stroke();
      }
      c.setLineDash([]);
    }
    c.globalAlpha = 1;
  }

  // 黑白轮廓:世界边界
  c.strokeStyle = 'rgba(255,255,255,0.9)';
  c.lineWidth = 1.5;
  c.strokeRect(inset, inset, size - inset * 2, size - inset * 2);

  // 原版花园迷宫轮廓:黑底白色通道(64x64 网格);其他地图用障碍点轮廓
  if (mapId === 'garden') {
    const cell = (size - inset * 2) / MAZE_N;
    c.fillStyle = '#e6f4e9';
    for (let gy = 0; gy < MAZE_N; gy++) {
      for (let gx = 0; gx < MAZE_N; gx++) {
        if (MAZE[gy * MAZE_N + gx] === 0) {
          c.fillRect(inset + gx * cell, inset + gy * cell, cell + 0.7, cell + 0.7);
        }
      }
    }
  } else {
    c.fillStyle = 'rgba(255,255,255,0.55)';
    for (const b of map.boulders) {
      c.beginPath();
      c.arc(cx + b.x * scale, cy + b.y * scale, Math.max(0.7, b.r * scale), 0, TAU);
      c.fill();
    }
    if (map.lake) {
      c.strokeStyle = 'rgba(255,255,255,0.8)';
      c.beginPath();
      c.ellipse(cx, cy, map.lake.rx * scale, map.lake.ry * scale, 0, 0, TAU);
      c.stroke();
    }
  }

  // 传送门:小绿点
  c.fillStyle = '#5ce05c';
  for (const p of map.portals) {
    c.beginPath();
    c.arc(cx + p.x * scale, cy + p.y * scale, 2.6, 0, TAU);
    c.fill();
  }

  // 玩家:小黄点(自身),其他玩家淡黄
  for (const [id, e] of net.ents) {
    if (e.kind !== 'p') continue;
    const isSelf = id === net.selfId;
    c.fillStyle = isSelf ? '#ffd83d' : 'rgba(255,216,61,0.55)';
    c.beginPath();
    c.arc(cx + e.x * scale, cy + e.y * scale, isSelf ? 3.4 : 2.2, 0, TAU);
    c.fill();
    if (isSelf) {
      c.strokeStyle = 'rgba(0,0,0,0.85)';
      c.lineWidth = 1.2;
      c.stroke();
    }
  }

  if (showZones) {
    c.fillStyle = 'rgba(255,255,255,0.9)';
    c.font = '700 9px system-ui, sans-serif';
    c.textAlign = 'left';
    c.fillText('刷怪分区', 7, 13);
  }
}
