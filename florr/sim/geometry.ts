// glorr 新版花园:程序化生成的 florr 风格花园
// 碰撞用解析几何(椭圆湖泊 + 圆石 + 世界边界),不再使用粗网格
// 视觉:中央平滑湖泊 + 圆石障碍簇 + 同心分层刷怪区 + 草地纹理(见 gardenRender.ts)

export const GARDEN_HALF = 3200;
/** 迷宫生成较晚,传送门初始化期间先跳过迷宫碰撞 */
let mazeReady = false;

// ---------- 确定性随机(布置障碍/装饰) ----------
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------- 中央湖泊(椭圆,不可行走) ----------
export interface Ellipse {
  x: number;
  y: number;
  rx: number;
  ry: number;
}
export const LAKE: Ellipse = { x: 0, y: 0, rx: 1000, ry: 760 };

// ---------- 圆石障碍(不可行走) ----------
export interface Boulder {
  x: number;
  y: number;
  r: number;
  /** 主色调微调,让石头不呆板 */
  tint: number;
}
export const BOULDERS: Boulder[] = (() => {
  const rng = mulberry32(0x9e3779b9);
  const list: Boulder[] = [];
  const margin = 240; // 离世界边界的距离
  let guard = 0;
  while (list.length < 30 && guard++ < 4000) {
    // 在除湖泊外的区域随机放一个簇中心
    const ang = rng() * Math.PI * 2;
    const dist = 700 + rng() * (GARDEN_HALF - margin - 900);
    const cx = Math.cos(ang) * dist;
    const cy = Math.sin(ang) * dist;
    // 避开湖泊
    const ln = (cx / LAKE.rx) ** 2 + (cy / LAKE.ry) ** 2;
    if (ln < 1.18) continue;
    // 避开出生点附近
    if (Math.hypot(cx - 0, cy - 1500) < 760) continue;
    const clusterN = 2 + Math.floor(rng() * 4);
    for (let i = 0; i < clusterN; i++) {
      const oa = rng() * Math.PI * 2;
      const od = rng() * 95;
      const bx = cx + Math.cos(oa) * od;
      const by = cy + Math.sin(oa) * od;
      const br = 34 + rng() * 52;
      if (bx < -GARDEN_HALF + margin || bx > GARDEN_HALF - margin) continue;
      if (by < -GARDEN_HALF + margin || by > GARDEN_HALF - margin) continue;
      list.push({ x: bx, y: by, r: br, tint: (rng() * 24) | 0 });
    }
  }
  return list;
})();

// ---------- 碰撞 ----------
export function blocked(x: number, y: number, r: number, mapId?: string): boolean {
  // 默认花园走原常量(传送门初始化期间 MAPS 尚未构建,避免暂死区)
  const m = mapId && mapId !== 'garden' ? mapData(mapId) : null;
  const H = m ? m.half : GARDEN_HALF;
  const lake = m ? m.lake : LAKE;
  const rocks = m ? m.boulders : BOULDERS;
  // 世界边界(隐形墙)
  if (x - r < -H || x + r > H || y - r < -H || y + r > H) return true;
  // 花园迷宫墙(原版小地图的黑色区域)
  if (!m && mazeWall(x, y)) return true;
  // 湖泊(椭圆,按半径外扩做近似碰撞)
  if (lake) {
    const nx = (x - lake.x) / (lake.rx + r);
    const ny = (y - lake.y) / (lake.ry + r);
    if (nx * nx + ny * ny < 1) return true;
  }
  // 圆石
  for (const b of rocks) {
    const dx = x - b.x;
    const dy = y - b.y;
    const rr = b.r + r;
    if (dx * dx + dy * dy < rr * rr) return true;
  }
  return false;
}

export function walkable(x: number, y: number, mapId?: string): boolean {
  return !blocked(x, y, 0, mapId);
}

/** 把圆形推出墙体/湖泊/圆石 */
export function pushOut(x: number, y: number, r: number): [number, number] {
  if (!blocked(x, y, r)) return [x, y];
  for (let ring = 1; ring <= 40; ring++) {
    const step = 28 * ring;
    for (let i = 0; i < 18; i++) {
      const a = (i / 18) * Math.PI * 2;
      const nx = x + Math.cos(a) * step;
      const ny = y + Math.sin(a) * step;
      if (!blocked(nx, ny, r)) return [nx, ny];
    }
  }
  return [x, y];
}

// ---------- 出生点 / 传送门 ----------
export const PLAYER_SPAWN: [number, number] = (() => {
  const p = pushOut(0, 1500, 26);
  return p;
})();

export interface Portal {
  x: number;
  y: number;
  /** 通向的地图 id;省略表示花园内的装饰传送门 */
  to?: string;
}
export const PORTALS: Portal[] = (() => {
  const cand: [number, number, string?][] = [
    [0, 1500],
    [-1900, -1900, 'desert'],
    [1900, -1900, 'ocean'],
    [-1900, 1900, 'sewers'],
    [1900, 1900, 'factory'],
    [0, -2200],
  ];
  return cand
    .map(([x, y, to]) => {
      const [px, py] = pushOut(x, y, 22);
      return { x: px, y: py, to };
    })
    .filter((p) => walkable(p.x, p.y));
})();

// ---------- 生态分区(世界地图:花园四角的沙漠/海洋/下水道/工厂) ----------
// 纯几何元数据:不新增第二套碰撞,只提供刷怪池与渲染着色。
export interface Biome {
  id: string;
  name: string;
  en: string;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  /** 该区代表生物(来自 catalog MOBS) */
  species: string[];
  /** 索引 = 稀有度,值 = 权重 */
  rarityW: number[];
  /** 底图色 / 描边色 */
  ground: string;
  line: string;
}

export const BIOMES: Biome[] = [
  {
    id: 'desert', name: '沙漠', en: 'Desert', x0: -3050, y0: -3050, x1: -1550, y1: -1450,
    species: ['fire_ant', 'beetle', 'scorpion', 'cactus_mob', 'ladybug_desert', 'centipede_desert'],
    rarityW: [26, 40, 24, 7.5, 2, 0.4, 0.1], ground: '#d9b87a', line: 'rgba(90,64,28,0.55)',
  },
  {
    id: 'ocean', name: '海洋', en: 'Ocean', x0: 1550, y0: -3050, x1: 3050, y1: -1450,
    species: ['crab', 'jellyfish', 'shell_mob', 'sponge_mob', 'bubble_mob', 'square_mob'],
    rarityW: [30, 40, 22, 6.5, 1.4, 0.1], ground: '#3e9fc0', line: 'rgba(18,72,96,0.5)',
  },
  {
    id: 'sewers', name: '下水道', en: 'Sewers', x0: -3050, y0: 1450, x1: -1550, y1: 3050,
    species: ['leech', 'fly', 'roach', 'garbage'],
    rarityW: [38, 42, 16, 3.5, 0.5], ground: '#5b6b4e', line: 'rgba(24,36,22,0.55)',
  },
  {
    id: 'factory', name: '工厂', en: 'Factory', x0: 1550, y0: 1450, x1: 3050, y1: 3050,
    // 暂不刷机械蜘蛛:现有矢量画法过于粗糙,等重画后再放回
    species: ['crab_mecha', 'wasp_mecha', 'barrel'],
    rarityW: [20, 40, 27, 9.5, 2.8, 0.6, 0.1], ground: '#7d8790', line: 'rgba(30,36,42,0.55)',
  },
];

/** 查询坐标所处生态区(花园中心/出生点返回 null) */
export function biomeAt(x: number, y: number): Biome | null {
  for (const b of BIOMES) {
    if (x >= b.x0 && x <= b.x1 && y >= b.y0 && y <= b.y1) return b;
  }
  return null;
}

// ---------- 分区刷怪(同心环:中心安全 → 外圈高危) ----------
export interface GardenZone {
  id: string;
  name: string;
  cx: number;
  cy: number;
  r0: number;
  r1: number;
  species: string[];
  rarityW: number[];
  weight: number;
}

function zone(
  id: string,
  name: string,
  r0: number,
  r1: number,
  species: string[],
  rarityW: number[],
  weight: number,
): GardenZone {
  return { id, name, cx: 0, cy: 0, r0, r1, species, rarityW, weight };
}

export const ZONES: GardenZone[] = [
  // 中心安全区:常见/不寻常的小怪
  zone('inner', '花园中心', 1150, 1750, ['baby_ant', 'worker_ant', 'rock', 'ladybug'], [78, 20, 1.8, 0.2], 28),
  // 中圈:稀有小怪为主
  zone('mid', '花园中圈', 1750, 2450, ['worker_ant', 'ladybug', 'bee', 'rock', 'soldier_ant', 'centipede'], [56, 34, 8, 1.8, 0.2], 40),
  // 外圈:史诗/传说/神话(逐档递减,高稀有度仅零星出现)
  zone('outer', '花园外圈', 2450, 3120, ['bee', 'hornet', 'spider', 'rock', 'bumblebee', 'soldier_ant', 'centipede', 'dandelion'], [30, 40, 21, 6.5, 2, 0.4, 0.1], 22),
  // 四角特殊房(相对高危,但不再成片刷高稀有度)
  zone('myth', '神话长廊', 0, 0, ['spider', 'bumblebee', 'hornet', 'centipede'], [0, 18, 38, 28, 12, 3.5, 0.5], 6),
];

function weightedPick(w: number[]): number {
  let sum = 0;
  for (const v of w) sum += v;
  if (sum <= 0) return 0;
  let r = Math.random() * sum;
  for (let i = 0; i < w.length; i++) {
    r -= w[i];
    if (r <= 0) return i;
  }
  return w.length - 1;
}

/** 随机合法刷怪点(按分区权重;指定 zoneId 时只在该区选点,用于分区配额补给) */
export function randomSpawnPoint(zoneId?: string, mapId?: string): { x: number; y: number; zone: GardenZone } | null {
  const map = mapData(mapId);
  const pool = zoneId ? map.zones.filter((z) => z.id === zoneId) : map.zones;
  if (!pool.length) return null;
  let total = 0;
  for (const z of pool) total += z.weight;
  for (let attempt = 0; attempt < 60; attempt++) {
    let r = Math.random() * total;
    let zoneSel: GardenZone = pool[0];
    for (const z of pool) {
      r -= z.weight;
      if (r <= 0) {
        zoneSel = z;
        break;
      }
    }
    let x: number;
    let y: number;
    if (zoneSel.id === 'myth') {
      // 四角区域:选一个角 + 随机偏移
      const corner = Math.floor(Math.random() * 4);
      const sx = corner % 2 === 0 ? -1 : 1;
      const sy = corner < 2 ? -1 : 1;
      x = sx * (1500 + Math.random() * 1300);
      y = sy * (1500 + Math.random() * 1300);
    } else {
      const ang = Math.random() * Math.PI * 2;
      const rad = zoneSel.r0 + Math.random() * (zoneSel.r1 - zoneSel.r0);
      x = zoneSel.cx + Math.cos(ang) * rad;
      y = zoneSel.cy + Math.sin(ang) * rad;
    }
    if (!walkable(x, y)) continue;
    if (blocked(x, y, 26)) continue;
    if (Math.hypot(x - map.spawn[0], y - map.spawn[1]) < 500) continue;
    return { x, y, zone: zoneSel };
  }
  return null;
}

// ---------- 多地图注册(花园/沙漠/海洋/下水道/工厂) ----------
function makeRocks(seed: number, half: number, lake: Ellipse | null, count: number, avoid: [number, number]): Boulder[] {
  const rng = mulberry32(seed);
  const out: Boulder[] = [];
  let guard = 0;
  while (out.length < count && guard++ < 4000) {
    const x = (rng() * 2 - 1) * (half - 280);
    const y = (rng() * 2 - 1) * (half - 280);
    if (Math.hypot(x - avoid[0], y - avoid[1]) < 480) continue;
    if (lake && ((x - lake.x) / (lake.rx + 130)) ** 2 + ((y - lake.y) / (lake.ry + 130)) ** 2 < 1) continue;
    out.push({ x, y, r: 36 + rng() * 66, tint: (rng() * 24) | 0 });
  }
  return out;
}

export interface MapDef {
  id: string;
  name: string;
  half: number;
  ground: string;
  line: string;
  lake: Ellipse | null;
  boulders: Boulder[];
  spawn: [number, number];
  portals: Portal[];
  zones: GardenZone[];
}

export const MAPS: MapDef[] = [
  {
    id: 'garden', name: '花园', half: GARDEN_HALF, ground: '#46a35c', line: 'rgba(20,70,32,0.35)',
    lake: LAKE, boulders: BOULDERS, spawn: PLAYER_SPAWN, portals: PORTALS, zones: ZONES,
  },
  {
    id: 'desert', name: '沙漠', half: 2600, ground: '#d9b87a', line: 'rgba(120,82,36,0.45)',
    lake: null, boulders: makeRocks(0x51de5e, 2600, null, 34, [0, 900]),
    spawn: [0, 900],
    portals: [{ x: 0, y: 900, to: 'garden' }],
    zones: [
      zone('d_inner', '绿洲', 520, 1250, ['fire_ant', 'beetle', 'ladybug_desert'], [60, 32, 7, 1], 48),
      zone('d_dune', '沙丘', 1250, 2000, ['beetle', 'scorpion', 'centipede_desert', 'fire_ant'], [36, 40, 18, 5, 1], 36),
      zone('d_deep', '荒漠深处', 2000, 2580, ['scorpion', 'cactus_mob', 'centipede_desert'], [20, 38, 28, 11, 2.5, 0.5], 16),
    ],
  },
  {
    id: 'ocean', name: '海洋', half: 2600, ground: '#3e9fc0', line: 'rgba(18,72,96,0.45)',
    lake: { x: 0, y: 0, rx: 1160, ry: 900 },
    boulders: makeRocks(0x0cea11, 2600, { x: 0, y: 0, rx: 1160, ry: 900 }, 30, [900, 1100]),
    spawn: [900, 1100],
    portals: [{ x: 900, y: 1100, to: 'garden' }],
    zones: [
      zone('o_shallow', '浅滩', 1250, 1750, ['crab', 'shell_mob', 'bubble_mob'], [62, 30, 7, 1], 46),
      zone('o_coral', '珊瑚礁', 1750, 2250, ['crab', 'jellyfish', 'sponge_mob', 'square_mob'], [36, 40, 18, 5, 1], 36),
      zone('o_deep', '深海', 2250, 2580, ['jellyfish', 'square_mob', 'sponge_mob'], [20, 38, 27, 12, 2.5, 0.5], 18),
    ],
  },
  {
    id: 'sewers', name: '下水道', half: 2400, ground: '#5b6b4e', line: 'rgba(24,36,22,0.55)',
    lake: { x: 0, y: 0, rx: 780, ry: 520 },
    boulders: makeRocks(0x5e2e12, 2400, { x: 0, y: 0, rx: 780, ry: 520 }, 28, [-800, 800]),
    spawn: [-800, 800],
    portals: [{ x: -800, y: 800, to: 'garden' }],
    zones: [
      zone('s_entry', '入口', 900, 1500, ['leech', 'fly', 'roach'], [66, 28, 5, 1], 55),
      zone('s_deep', '污水深处', 1500, 2380, ['leech', 'roach', 'garbage', 'fly'], [40, 38, 17, 4, 1], 45),
    ],
  },
  {
    id: 'factory', name: '工厂', half: 2400, ground: '#7d8790', line: 'rgba(30,36,42,0.55)',
    lake: null,
    boulders: makeRocks(0xfa2100, 2400, null, 32, [800, 800]),
    spawn: [800, 800],
    portals: [{ x: 800, y: 800, to: 'garden' }],
    zones: [
      zone('f_line', '装配线', 600, 1450, ['crab_mecha', 'wasp_mecha', 'barrel'], [58, 32, 8, 2], 56),
      zone('f_core', '核心区', 1450, 2380, ['crab_mecha', 'wasp_mecha', 'barrel', 'spider_mecha'], [36, 38, 19, 6, 1], 44),
    ],
  },
];

export const MAP_BY_ID = new Map(MAPS.map((m) => [m.id, m]));
export function mapData(id?: string): MapDef {
  return MAP_BY_ID.get(id ?? 'garden') ?? MAPS[0];
}

// ---------- 花园迷宫地形(原版小地图的黑白迷宫轮廓) ----------
export const MAZE_N = 64;
export const MAZE_CELL = 100;
/** 1 = 墙(小地图黑色),0 = 通道(小地图白色) */
export const MAZE: Uint8Array = (() => {
  const rng = mulberry32(0xf10bb1);
  let cells = new Uint8Array(MAZE_N * MAZE_N);
  for (let i = 0; i < cells.length; i++) cells[i] = rng() < 0.52 ? 1 : 0;
  // 元胞自动机:生成连片墙体与蜿蜒通道
  for (let pass = 0; pass < 4; pass++) {
    const next = new Uint8Array(cells.length);
    for (let y = 0; y < MAZE_N; y++) {
      for (let x = 0; x < MAZE_N; x++) {
        let n = 0;
        for (let dy = -1; dy <= 1; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            if (!dx && !dy) continue;
            const nx = x + dx;
            const ny = y + dy;
            n += nx < 0 || ny < 0 || nx >= MAZE_N || ny >= MAZE_N || cells[ny * MAZE_N + nx] ? 1 : 0;
          }
        }
        next[y * MAZE_N + x] = n >= 4 ? 1 : 0;
      }
    }
    cells = next;
  }
  // 外圈封墙
  for (let i = 0; i < MAZE_N; i++) {
    cells[i] = 1;
    cells[(MAZE_N - 1) * MAZE_N + i] = 1;
    cells[i * MAZE_N] = 1;
    cells[i * MAZE_N + MAZE_N - 1] = 1;
  }
  const carve = (wx: number, wy: number, cellsRadius: number): void => {
    const gx = Math.floor((wx + GARDEN_HALF) / MAZE_CELL);
    const gy = Math.floor((wy + GARDEN_HALF) / MAZE_CELL);
    for (let y = gy - cellsRadius; y <= gy + cellsRadius; y++) {
      for (let x = gx - cellsRadius; x <= gx + cellsRadius; x++) {
        if (x <= 0 || y <= 0 || x >= MAZE_N - 1 || y >= MAZE_N - 1) continue;
        if (Math.hypot(x - gx, y - gy) > cellsRadius) continue;
        cells[y * MAZE_N + x] = 0;
      }
    }
  };
  carve(PLAYER_SPAWN[0], PLAYER_SPAWN[1], 7);
  for (const p of PORTALS) carve(p.x, p.y, 4);
  mazeReady = true;
  return cells;
})();

export function mazeWall(x: number, y: number): boolean {
  if (!mazeReady) return false;
  const gx = Math.floor((x + GARDEN_HALF) / MAZE_CELL);
  const gy = Math.floor((y + GARDEN_HALF) / MAZE_CELL);
  if (gx < 0 || gy < 0 || gx >= MAZE_N || gy >= MAZE_N) return true;
  return MAZE[gy * MAZE_N + gx] === 1;
}
