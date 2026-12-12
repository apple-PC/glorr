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

// ---------- 规整障碍(不可行走):土 / 城墙 / 沙岩 ----------
// 原版地图的障碍是规整方块/砖墙,不是随机圆石;碰撞与贴图共用同一矩形。
export type ObstacleKind = 'dirt' | 'wall' | 'sandstone' | 'rock';
export interface Boulder {
  x: number;
  y: number;
  /** 半边长(轴对齐正方形),碰撞与绘制共用 */
  r: number;
  kind: ObstacleKind;
  /** 主色调微调 */
  tint: number;
}

/** 按地图主题挑选障碍材质(pick 由确定性 rng 提供) */
function kindFor(seed: number, pick: number): ObstacleKind {
  const kinds: ObstacleKind[] = seed === 0x9e3779b9
    ? ['dirt', 'wall', 'dirt', 'sandstone']
    : seed === 0x51de5e ? ['sandstone', 'sandstone', 'wall']
    : seed === 0x0cea11 ? ['rock', 'wall', 'rock']
    : seed === 0x1dea11 ? ['dirt', 'wall', 'dirt']
    : ['wall', 'rock', 'wall'];
  return kinds[pick % kinds.length];
}

export const BOULDERS: Boulder[] = (() => {
  const rng = mulberry32(0x9e3779b9);
  const list: Boulder[] = [];
  const margin = 240; // 离世界边界的距离
  let guard = 0;
  // 规整网格布局(格距 340),摆成稀疏的土块/城墙段,空间利用率远高于随机圆石
  const step = 340;
  for (let gy = -8; gy <= 8; gy++) {
    for (let gx = -8; gx <= 8; gx++) {
      if (rng() > 0.2) continue; // 仅 20% 网格有障碍 → 开阔
      const bx = gx * step + (rng() - 0.5) * 26;
      const by = gy * step + (rng() - 0.5) * 26;
      if (Math.hypot(bx, by - 1500) < 760) continue;
      const ln = (bx / LAKE.rx) ** 2 + (by / LAKE.ry) ** 2;
      if (ln < 1.18) continue;
      const half = 34 + rng() * 34;
      list.push({ x: bx, y: by, r: half, kind: kindFor(0x9e3779b9, list.length), tint: (rng() * 20) | 0 });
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
  // 原版花园无迷宫墙:空间全部可用,障碍只有规整方块与湖泊
  // 湖泊(椭圆,按半径外扩做近似碰撞)
  if (lake) {
    const nx = (x - lake.x) / (lake.rx + r);
    const ny = (y - lake.y) / (lake.ry + r);
    if (nx * nx + ny * ny < 1) return true;
  }
  // 障碍方块:碰撞与绘制共用同一正方形几何(半边长 b.r),消除"看得见却能走/看不见却被挡"的空气墙
  for (const b of rocks) {
    if (Math.abs(x - b.x) < b.r + r && Math.abs(y - b.y) < b.r + r) return true;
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
    [-1900, 1900, 'jungle'],
    [1900, 1900, 'hell'],
    [0, -2200],
    [-2500, 0, 'ant_hell'],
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
    id: 'jungle', name: '丛林', en: 'Jungle', x0: -3050, y0: 1450, x1: -1550, y1: 3050,
    species: ['mantis', 'moth', 'leafbug', 'firefly', 'centipede_jungle', 'ladybug_jungle'],
    rarityW: [34, 36, 20, 8, 1.6, 0.4], ground: '#3f9d54', line: 'rgba(16,60,26,0.55)',
  },
  {
    id: 'hell', name: '冥界', en: 'Hel', x0: 1550, y0: 1450, x1: 3050, y1: 3050,
    species: ['ghost', 'spider_hel', 'wasp_hel', 'centipede_hel', 'beetle_hel', 'tomb'],
    rarityW: [26, 34, 24, 12, 3.2, 0.8], ground: '#8a4436', line: 'rgba(60,18,14,0.55)',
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
    if (!walkable(x, y, mapId)) continue;
    if (blocked(x, y, 26, mapId)) continue;
    if (Math.hypot(x - map.spawn[0], y - map.spawn[1]) < 500) continue;
    return { x, y, zone: zoneSel };
  }
  return null;
}

// ---------- 多地图注册(花园/沙漠/海洋/下水道/工厂) ----------
function makeRocks(seed: number, half: number, lake: Ellipse | null, _count: number, avoid: [number, number]): Boulder[] {
  const rng = mulberry32(seed);
  const out: Boulder[] = [];
  // 与其他地图同一套规整网格贴图,只换材质与密度(世界色调由 map.ground 决定)
  const step = 330;
  const cells = Math.floor((half - 260) / step);
  for (let gy = -cells; gy <= cells; gy++) {
    for (let gx = -cells; gx <= cells; gx++) {
      if (rng() > 0.17) continue;
      const x = gx * step + (rng() - 0.5) * 24;
      const y = gy * step + (rng() - 0.5) * 24;
      if (Math.hypot(x - avoid[0], y - avoid[1]) < 480) continue;
      if (lake && ((x - lake.x) / (lake.rx + 130)) ** 2 + ((y - lake.y) / (lake.ry + 130)) ** 2 < 1) continue;
      out.push({ x, y, r: 30 + rng() * 38, kind: kindFor(seed, out.length), tint: (rng() * 20) | 0 });
    }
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
    id: 'desert', name: '沙漠', half: 3600, ground: '#d9b87a', line: 'rgba(120,82,36,0.45)',
    lake: null, boulders: makeRocks(0x51de5e, 3600, null, 34, [0, 900]),
    spawn: [0, 900],
    portals: [{ x: 0, y: 900, to: 'garden' }],
    zones: [
      zone('d_inner', '绿洲', 520, 1500, ['fire_ant', 'beetle', 'ladybug_desert'], [60, 32, 7, 1], 44),
      zone('d_dune', '沙丘', 1500, 2600, ['beetle', 'scorpion', 'centipede_desert', 'fire_ant'], [36, 40, 18, 5, 1], 36),
      zone('d_deep', '荒漠深处', 2600, 3560, ['scorpion', 'cactus_mob', 'centipede_desert', 'queen_fire_ant'], [18, 34, 28, 13, 4, 1], 20),
    ],
  },
  {
    id: 'ocean', name: '海洋', half: 3600, ground: '#3e9fc0', line: 'rgba(18,72,96,0.45)',
    lake: { x: 0, y: 0, rx: 1160, ry: 900 },
    boulders: makeRocks(0x0cea11, 3600, { x: 0, y: 0, rx: 1160, ry: 900 }, 30, [900, 1100]),
    spawn: [900, 1100],
    portals: [{ x: 900, y: 1100, to: 'garden' }],
    zones: [
      zone('o_shallow', '浅滩', 1300, 1900, ['crab', 'shell_mob', 'bubble_mob'], [62, 30, 7, 1], 44),
      zone('o_coral', '珊瑚礁', 1900, 2700, ['crab', 'jellyfish', 'sponge_mob', 'square_mob'], [36, 40, 18, 5, 1], 36),
      zone('o_deep', '深海', 2700, 3560, ['jellyfish', 'square_mob', 'sponge_mob', 'crab_mecha'], [18, 36, 27, 13, 4, 1], 20),
    ],
  },
  {
    id: 'jungle', name: '丛林', half: 3600, ground: '#3f9d54', line: 'rgba(16,60,26,0.45)',
    lake: null, boulders: makeRocks(0x1dea11, 3600, null, 30, [0, 900]),
    spawn: [0, 900],
    portals: [{ x: 0, y: 900, to: 'garden' }],
    zones: [
      zone('j_edge', '丛林边缘', 520, 1500, ['ladybug_jungle', 'moth', 'firefly'], [62, 30, 7, 1], 44),
      zone('j_deep', '丛林深处', 1500, 2600, ['mantis', 'leafbug', 'centipede_jungle', 'wasp'], [34, 34, 20, 10, 2], 36),
      zone('j_heart', '丛林心脏', 2600, 3560, ['mantis', 'centipede_jungle', 'wasp', 'golden_leafbug'], [16, 32, 28, 16, 6, 2], 20),
    ],
  },
  {
    id: 'hell', name: '冥界', half: 3400, ground: '#8a4436', line: 'rgba(60,18,14,0.5)',
    lake: null,
    boulders: makeRocks(0xfa2100, 3400, null, 34, [800, 800]),
    spawn: [800, 800],
    portals: [{ x: 800, y: 800, to: 'garden' }],
    zones: [
      zone('h_gate', '冥界之门', 620, 1400, ['ghost', 'tomb'], [64, 28, 7, 1], 48),
      zone('h_deep', '冥界深处', 1400, 2400, ['spider_hel', 'wasp_hel', 'centipede_hel', 'ghost'], [36, 36, 20, 7, 1], 32),
      zone('h_core', '冥界核心', 2400, 3360, ['beetle_hel', 'centipede_hel', 'wasp_hel', 'ghost'], [14, 30, 30, 18, 6, 2], 20),
    ],
  },
  {
    id: 'ant_hell', name: '蚂蚁地狱', half: 2200, ground: '#8a6b3a', line: 'rgba(70,44,18,0.5)',
    lake: null,
    boulders: makeRocks(0x2a1d0e, 2200, null, 26, [0, 800]),
    spawn: [0, 800],
    portals: [{ x: 0, y: 800, to: 'garden' }],
    zones: [
      zone('a_entrance', '蚁穴入口', 500, 1150, ['baby_ant', 'worker_ant', 'ant_egg_mob'], [62, 30, 7, 1], 46),
      zone('a_tunnel', '蚁道', 1150, 1800, ['worker_ant', 'soldier_ant', 'ant_hole', 'queen_ant'], [34, 36, 20, 8, 2], 36),
      zone('a_core', '蚁后巢穴', 1800, 2180, ['soldier_ant', 'queen_ant', 'ant_hole'], [18, 34, 30, 14, 4], 18),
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

  // ---------- 连通性保证 ----------
  // 元胞自动机会产生封闭死区,且出生点/传送门/四角不一定互通。
  // 1) 先凿走廊主干(湖泊/圆石都绕得开的世界坐标折线);
  // 2) 走廊上的圆石直接移除(否则走廊被堵死);
  // 3) 从出生点洪泛(4 连通,含湖泊/圆石碰撞),不可达的通道全部填墙。
  const cellOf = (wx: number, wy: number): [number, number] => [
    Math.floor((wx + GARDEN_HALF) / MAZE_CELL),
    Math.floor((wy + GARDEN_HALF) / MAZE_CELL),
  ];
  const carveCell = (gx: number, gy: number): void => {
    if (gx <= 0 || gy <= 0 || gx >= MAZE_N - 1 || gy >= MAZE_N - 1) return;
    cells[gy * MAZE_N + gx] = 0;
  };
  /** 沿世界坐标线段凿一条 2x2 格走廊(保证 4 连通) */
  const carveLineWorld = (x0: number, y0: number, x1: number, y1: number): void => {
    const d = Math.hypot(x1 - x0, y1 - y0);
    const steps = Math.max(1, Math.ceil(d / 40));
    for (let i = 0; i <= steps; i++) {
      const [gx, gy] = cellOf(x0 + ((x1 - x0) * i) / steps, y0 + ((y1 - y0) * i) / steps);
      carveCell(gx, gy);
      carveCell(gx + 1, gy);
      carveCell(gx, gy + 1);
      carveCell(gx + 1, gy + 1);
    }
  };
  // 走廊主干:出生点 → 东西横向 → 四角传送门纵向 → 角落深处(神话怪区) → 南部装饰门
  const CORRIDORS: [number, number, number, number][] = [
    [0, 1500, 1900, 1500], [0, 1500, -1900, 1500],
    [1900, 1500, 1900, -1900], [-1900, 1500, -1900, -1900],
    [1900, 1500, 1900, 1900], [-1900, 1500, -1900, 1900],
    [1900, -1900, 1900, -2200], [1900, -2200, 0, -2200],
    [1900, -1900, 2600, -2600], [-1900, -1900, -2600, -2600],
    [1900, 1900, 2600, 2600], [-1900, 1900, -2600, 2600],
    // 蚂蚁地狱传送门(花园左中部):出生点 → 左侧 → 传送门
    [0, 1500, -2500, 1500], [-2500, 1500, -2500, 0],
  ];
  const distToSeg = (px: number, py: number, s: (typeof CORRIDORS)[number]): number => {
    const [x0, y0, x1, y1] = s;
    const dx = x1 - x0;
    const dy = y1 - y0;
    const len2 = dx * dx + dy * dy || 1;
    const t = Math.max(0, Math.min(1, ((px - x0) * dx + (py - y0) * dy) / len2));
    return Math.hypot(px - (x0 + dx * t), py - (y0 + dy * t));
  };
  // 走廊上的圆石移除(湖泊在走廊规划时已绕开);四角神话房内的圆石一并移除
  const inCornerRoom = (x: number, y: number): boolean =>
    Math.abs(x) >= 1850 && Math.abs(x) <= 2950 && Math.abs(y) >= 1850 && Math.abs(y) <= 2950;
  for (let i = BOULDERS.length - 1; i >= 0; i--) {
    const b = BOULDERS[i];
    if (CORRIDORS.some((s) => distToSeg(b.x, b.y, s) < b.r + 120) || inCornerRoom(b.x, b.y)) BOULDERS.splice(i, 1);
  }
  for (const [x0, y0, x1, y1] of CORRIDORS) carveLineWorld(x0, y0, x1, y1);

  // 四角开放房间(神话怪区):传送门向角内凿 950x950 的开阔地带
  for (const sx of [-1, 1]) {
    for (const sy of [-1, 1]) {
      const [gx0, gy0] = cellOf(sx * 1900, sy * 1900);
      const [gx1, gy1] = cellOf(sx * 2850, sy * 2850);
      for (let gy = Math.min(gy0, gy1); gy <= Math.max(gy0, gy1); gy++) {
        for (let gx = Math.min(gx0, gx1); gx <= Math.max(gx0, gx1); gx++) carveCell(gx, gy);
      }
    }
  }

  // 洪泛(4 连通):格中心考虑迷宫墙 + 湖泊 + 圆石,与真实碰撞一致
  const cellBlocked = (gx: number, gy: number): boolean => {
    if (gx < 0 || gy < 0 || gx >= MAZE_N || gy >= MAZE_N) return true;
    if (gx === 0 || gy === 0 || gx === MAZE_N - 1 || gy === MAZE_N - 1) return true;
    if (cells[gy * MAZE_N + gx]) return true;
    const wx = gx * MAZE_CELL - GARDEN_HALF + MAZE_CELL / 2;
    const wy = gy * MAZE_CELL - GARDEN_HALF + MAZE_CELL / 2;
    const ln = ((wx - LAKE.x) / (LAKE.rx + 30)) ** 2 + ((wy - LAKE.y) / (LAKE.ry + 30)) ** 2;
    if (ln < 1) return true;
    for (const b of BOULDERS) {
      if ((wx - b.x) ** 2 + (wy - b.y) ** 2 < (b.r + 30) ** 2) return true;
    }
    return false;
  };
  const [sgx, sgy] = cellOf(PLAYER_SPAWN[0], PLAYER_SPAWN[1]);
  const visited = new Uint8Array(MAZE_N * MAZE_N);
  const queue: number[] = [sgy * MAZE_N + sgx];
  visited[sgy * MAZE_N + sgx] = 1;
  while (queue.length) {
    const cur = queue.pop()!;
    const cx2 = cur % MAZE_N;
    const cy2 = (cur - cx2) / MAZE_N;
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
      const nx = cx2 + dx;
      const ny = cy2 + dy;
      if (nx < 0 || ny < 0 || nx >= MAZE_N || ny >= MAZE_N) continue;
      const ni = ny * MAZE_N + nx;
      if (visited[ni] || cellBlocked(nx, ny)) continue;
      visited[ni] = 1;
      queue.push(ni);
    }
  }
  // 不可达死区全部填墙:消除“看不见却撞墙”和封闭口袋
  let pockets = 0;
  for (let i = 0; i < cells.length; i++) {
    if (cells[i] === 0 && !visited[i]) {
      cells[i] = 1;
      pockets++;
    }
  }
  if (pockets > 0) console.info(`[glorr] 迷宫连通性:回填 ${pockets} 格不可达死区`);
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
