// glorr 花园静态底图:一次性把草地/湖泊/圆石/装饰/传送门烘焙到离屏画布
// 运行时每帧只 blit 该画布(按可视区域自动裁剪) + 叠加水波动画
import { BOULDERS, GARDEN_HALF, LAKE, PORTALS, mapData, type ObstacleKind } from '@/sim/geometry';
import { TAU } from '@/sim/math';

const S = 0.6; // 世界->画布缩放(6400 世界单位 -> 3840 画布像素)

const gardenCanvases = new Map<string, HTMLCanvasElement | null>();

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * 原版所有地图共用同一张循环贴图:纯色底 + 稀疏三角/圆点。
 * 这里生成透明纹理层,叠加在各地图自己的 ground 色调之上 —— 不同世界只是底色不同。
 */
function buildTerrainTile(): HTMLCanvasElement {
  const tile = document.createElement('canvas');
  tile.width = 256;
  tile.height = 256;
  const c = tile.getContext('2d')!;
  const rng = mulberry32(1234);
  // 稀疏浅色三角(原版草地图标)
  for (let i = 0; i < 26; i++) {
    const x = rng() * 256;
    const y = rng() * 256;
    const s = 6 + rng() * 12;
    c.fillStyle = 'rgba(255,255,255,0.075)';
    c.beginPath();
    c.moveTo(x, y - s);
    c.lineTo(x + s, y + s * 0.7);
    c.lineTo(x - s, y + s * 0.7);
    c.closePath();
    c.fill();
  }
  // 稀疏圆点
  for (let i = 0; i < 34; i++) {
    const x = rng() * 256;
    const y = rng() * 256;
    c.fillStyle = rng() > 0.5 ? 'rgba(255,255,255,0.06)' : 'rgba(0,0,0,0.045)';
    c.beginPath();
    c.arc(x, y, 1.2 + rng() * 2.2, 0, TAU);
    c.fill();
  }
  return tile;
}

/** 规整障碍:土块 / 城墙 / 沙岩 / 岩石,绘制与碰撞共用同一矩形 */
function drawObstacle(
  ctx: CanvasRenderingContext2D,
  x: number, y: number, r: number,
  kind: ObstacleKind, tint: number,
): void {
  const w = r * 2;
  const left = x - r;
  const top = y - r;
  ctx.fillStyle = 'rgba(0,0,0,0.28)';
  ctx.fillRect(left + 3, top + 4, w, w);
  if (kind === 'wall') {
    // 城墙:灰色砖块 + 砖缝
    ctx.fillStyle = `rgb(${112 - tint},${116 - tint},${120 - tint})`;
    ctx.fillRect(left, top, w, w);
    ctx.fillStyle = 'rgba(255,255,255,0.14)';
    ctx.fillRect(left, top, w, 3);
    ctx.strokeStyle = 'rgba(20,24,28,0.55)';
    ctx.lineWidth = 1.5;
    ctx.strokeRect(left, top, w, w);
    ctx.beginPath();
    ctx.moveTo(left, top + w / 2);
    ctx.lineTo(left + w, top + w / 2);
    ctx.moveTo(left + w / 2, top);
    ctx.lineTo(left + w / 2, top + w / 2);
    ctx.stroke();
  } else if (kind === 'sandstone') {
    ctx.fillStyle = `rgb(${214 - tint},${190 - tint},${132 - tint})`;
    ctx.fillRect(left, top, w, w);
    ctx.fillStyle = 'rgba(255,255,255,0.18)';
    ctx.fillRect(left, top, w, 4);
    ctx.strokeStyle = 'rgba(120,84,38,0.5)';
    ctx.lineWidth = 1.5;
    ctx.strokeRect(left, top, w, w);
    ctx.beginPath();
    ctx.moveTo(left + w * 0.28, top);
    ctx.lineTo(left + w * 0.28, top + w);
    ctx.stroke();
  } else if (kind === 'dirt') {
    ctx.fillStyle = `rgb(${126 - tint},${92 - tint},${58 - tint})`;
    ctx.fillRect(left, top, w, w);
    ctx.fillStyle = 'rgba(255,255,255,0.10)';
    ctx.fillRect(left, top, w, 3);
    ctx.strokeStyle = 'rgba(48,30,16,0.5)';
    ctx.lineWidth = 1.5;
    ctx.strokeRect(left, top, w, w);
    const d = mulberry32(((x * 73856093) ^ (y * 19349663)) >>> 0);
    ctx.fillStyle = 'rgba(70,48,26,0.45)';
    for (let i = 0; i < 5; i++) ctx.fillRect(left + d() * (w - 6), top + d() * (w - 6), 3, 3);
  } else {
    ctx.fillStyle = `rgb(${146 - tint},${150 - tint},${154 - tint})`;
    ctx.fillRect(left, top, w, w);
    ctx.fillStyle = 'rgba(255,255,255,0.16)';
    ctx.fillRect(left, top, w, 3);
    ctx.strokeStyle = 'rgba(24,28,32,0.55)';
    ctx.lineWidth = 1.5;
    ctx.strokeRect(left, top, w, w);
  }
}

function build(mapId = 'garden'): HTMLCanvasElement {
  const map = mapData(mapId);
  const GARDEN_HALF = map.half;
  const LAKE = map.lake ?? { x: 0, y: 0, rx: 0, ry: 0 };
  const BOULDERS = map.boulders;
  const PORTALS = map.portals;
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(GARDEN_HALF * 2 * S);
  canvas.height = Math.round(GARDEN_HALF * 2 * S);
  const ctx = canvas.getContext('2d')!;
  const H = GARDEN_HALF;
  const toX = (wx: number) => (wx + H) * S;
  const toY = (wy: number) => (wy + H) * S;
  const toR = (w: number) => w * S;

  // 世界底色:每张地图色调不同,但贴图完全相同(原版做法)
  ctx.fillStyle = map.ground;
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  // 共用循环贴图:稀疏三角 + 圆点,叠加在底色上
  const pattern = ctx.createPattern(buildTerrainTile(), 'repeat')!;
  ctx.fillStyle = pattern;
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  // ---------- 湖泊 ----------
  const lx = toX(LAKE.x);
  const ly = toY(LAKE.y);
  const lrx = toR(LAKE.rx);
  const lry = toR(LAKE.ry);
  // 沙滩
  ctx.fillStyle = '#d8c690';
  ctx.beginPath();
  ctx.ellipse(lx, ly, lrx + toR(34), lry + toR(34), 0, 0, TAU);
  ctx.fill();
  // 浅水过渡(两道,做出色阶)
  ctx.fillStyle = '#7cc0e2';
  ctx.beginPath();
  ctx.ellipse(lx, ly, lrx + toR(18), lry + toR(18), 0, 0, TAU);
  ctx.fill();
  ctx.fillStyle = '#6cb6dc';
  ctx.beginPath();
  ctx.ellipse(lx, ly, lrx + toR(8), lry + toR(8), 0, 0, TAU);
  ctx.fill();
  // 深水渐变(更明显的深浅)
  const water = ctx.createRadialGradient(lx - lrx * 0.22, ly - lry * 0.22, lrx * 0.05, lx, ly, lrx * 1.05);
  water.addColorStop(0, '#5fb0e0');
  water.addColorStop(0.4, '#3f8cc4');
  water.addColorStop(0.75, '#2f6fa6');
  water.addColorStop(1, '#1f4f7d');
  ctx.fillStyle = water;
  ctx.beginPath();
  ctx.ellipse(lx, ly, lrx, lry, 0, 0, TAU);
  ctx.fill();
  // 浪花圈(水线明亮泡沫 + 内圈淡波纹)
  ctx.strokeStyle = 'rgba(255,255,255,0.4)';
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.ellipse(lx, ly, lrx - 1, lry - 1, 0, 0, TAU);
  ctx.stroke();
  ctx.strokeStyle = 'rgba(255,255,255,0.16)';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.ellipse(lx, ly, lrx - toR(14), lry - toR(14), 0, 0, TAU);
  ctx.stroke();
  // 水线泡沫点
  const frng = mulberry32(55);
  ctx.fillStyle = 'rgba(255,255,255,0.5)';
  for (let i = 0; i < 70; i++) {
    const a = frng() * TAU;
    const er = 1 - (frng() - 0.5) * 0.02;
    const fx = lx + Math.cos(a) * lrx * er;
    const fy = ly + Math.sin(a) * lry * er;
    ctx.beginPath();
    ctx.arc(fx, fy, 1.6 + frng() * 1.8, 0, TAU);
    ctx.fill();
  }
  // 水面高光
  ctx.fillStyle = 'rgba(255,255,255,0.10)';
  ctx.beginPath();
  ctx.ellipse(lx - lrx * 0.25, ly - lry * 0.3, lrx * 0.4, lry * 0.28, 0, 0, TAU);
  ctx.fill();
  // 静态波纹
  ctx.strokeStyle = 'rgba(255,255,255,0.07)';
  ctx.lineWidth = 2;
  for (let i = 0; i < 10; i++) {
    ctx.beginPath();
    ctx.ellipse(lx, ly, lrx * (0.2 + i * 0.075), lry * (0.2 + i * 0.075), 0, 0, TAU);
    ctx.stroke();
  }

  // 睡莲
  const lrng = mulberry32(7);
  let pads = 0;
  let lg = 0;
  while (pads < 52 && lg++ < 900) {
    const a = lrng() * TAU;
    const rr = Math.sqrt(lrng()) * 0.8;
    const px = LAKE.x + Math.cos(a) * LAKE.rx * rr;
    const py = LAKE.y + Math.sin(a) * LAKE.ry * rr;
    if ((px / LAKE.rx) ** 2 + (py / LAKE.ry) ** 2 > 0.92) continue;
    const pr = 14 + lrng() * 16;
    ctx.save();
    ctx.translate(toX(px), toY(py));
    ctx.rotate(lrng() * TAU);
    ctx.fillStyle = '#2f8f4f';
    ctx.beginPath();
    ctx.ellipse(0, 0, toR(pr), toR(pr) * 0.7, 0, 0, TAU);
    ctx.fill();
    ctx.globalCompositeOperation = 'destination-out';
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.arc(0, 0, toR(pr), -0.5, 0.5);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
    pads++;
  }

  // ---------- 陆地装饰 ----------
  const drng = mulberry32(99);
  // 草簇
  for (let i = 0; i < 1200; i++) {
    const wx = (drng() * 2 - 1) * (H - 60);
    const wy = (drng() * 2 - 1) * (H - 60);
    if ((wx / LAKE.rx) ** 2 + (wy / LAKE.ry) ** 2 < 1.06) continue;
    const x = toX(wx);
    const y = toY(wy);
    const h = 5 + drng() * 8;
    ctx.strokeStyle = `rgba(${30 + (drng() * 20) | 0},${120 + (drng() * 30) | 0},${60 + (drng() * 20) | 0},0.5)`;
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x - 2, y - h);
    ctx.moveTo(x, y);
    ctx.lineTo(x + 2, y - h * 0.8);
    ctx.stroke();
  }
  // 花丛(按花田聚簇,更自然)
  const flowerCols = ['#ff7b9c', '#ffd94d', '#ffffff', '#c98bff', '#ff9e57'];
  const patches = 18;
  for (let p = 0; p < patches; p++) {
    const pcx = (drng() * 2 - 1) * (H - 400);
    const pcy = (drng() * 2 - 1) * (H - 400);
    if ((pcx / LAKE.rx) ** 2 + (pcy / LAKE.ry) ** 2 < 1.1) continue;
    const col = flowerCols[(drng() * flowerCols.length) | 0];
    const count = 14 + ((drng() * 16) | 0);
    for (let i = 0; i < count; i++) {
      const a = drng() * TAU;
      const d = drng() * 140;
      const fx = pcx + Math.cos(a) * d;
      const fy = pcy + Math.sin(a) * d;
      if ((fx / LAKE.rx) ** 2 + (fy / LAKE.ry) ** 2 < 1.05) continue;
      const x = toX(fx);
      const y = toY(fy);
      // 叶子
      ctx.fillStyle = '#2f8f3f';
      ctx.beginPath();
      ctx.ellipse(x, y + 2, 4, 2.4, a, 0, TAU);
      ctx.fill();
      // 花瓣(5 瓣)
      ctx.fillStyle = col;
      for (let k = 0; k < 5; k++) {
        const pa = a + (k / 5) * TAU;
        ctx.beginPath();
        ctx.arc(x + Math.cos(pa) * 3, y + Math.sin(pa) * 3, 2.4, 0, TAU);
        ctx.fill();
      }
      // 花心
      ctx.fillStyle = 'rgba(255,225,90,0.95)';
      ctx.beginPath();
      ctx.arc(x, y, 2, 0, TAU);
      ctx.fill();
    }
  }
  // 小灌木(深绿丛,点缀)
  for (let i = 0; i < 40; i++) {
    const wx = (drng() * 2 - 1) * (H - 120);
    const wy = (drng() * 2 - 1) * (H - 120);
    if ((wx / LAKE.rx) ** 2 + (wy / LAKE.ry) ** 2 < 1.08) continue;
    const x = toX(wx);
    const y = toY(wy);
    const br = 18 + drng() * 22;
    ctx.fillStyle = 'rgba(0,0,0,0.18)';
    ctx.beginPath();
    ctx.ellipse(x + 3, y + 5, br, br * 0.8, 0, 0, TAU);
    ctx.fill();
    ctx.fillStyle = '#2f7d3f';
    ctx.beginPath();
    ctx.ellipse(x, y, br, br * 0.85, 0, 0, TAU);
    ctx.fill();
    ctx.fillStyle = '#3c964d';
    ctx.beginPath();
    ctx.ellipse(x - br * 0.25, y - br * 0.25, br * 0.5, br * 0.45, 0, 0, TAU);
    ctx.fill();
  }

  // ---------- 规整障碍(土/城墙/沙岩,与碰撞矩形一致) ----------
  for (const b of BOULDERS) {
    drawObstacle(ctx, toX(b.x), toY(b.y), toR(b.r), b.kind, b.tint);
  }

  // ---------- 传送门 ----------
  for (const p of PORTALS) {
    const x = toX(p.x);
    const y = toY(p.y);
    const r = toR(20);
    const pg = ctx.createRadialGradient(x, y, 0, x, y, r * 1.6);
    pg.addColorStop(0, 'rgba(150,255,150,0.9)');
    pg.addColorStop(0.6, 'rgba(70,210,90,0.7)');
    pg.addColorStop(1, 'rgba(40,150,60,0)');
    ctx.fillStyle = pg;
    ctx.beginPath();
    ctx.arc(x, y, r * 1.6, 0, TAU);
    ctx.fill();
    ctx.strokeStyle = 'rgba(20,90,40,0.8)';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, TAU);
    ctx.stroke();
  }

  return canvas;
}

export function getGardenCanvas(mapId = 'garden'): HTMLCanvasElement | null {
  if (gardenCanvases.has(mapId)) return gardenCanvases.get(mapId) ?? null;
  try {
    gardenCanvases.set(mapId, build(mapId));
  } catch {
    gardenCanvases.set(mapId, null);
  }
  return gardenCanvases.get(mapId) ?? null;
}
