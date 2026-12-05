// glorr 中英文文案层:静态 HTML 用 data-i18n 标记,动态文案用 t(key)。
// 语言选择保存在 localStorage,设置 → 其他 → 语言可切换;账号页与游戏页共用。
export type Lang = 'zh' | 'en';

const KEY = 'glorr.lang';

type Entry = { zh: string; en: string };
const D: Record<string, Entry> = {
  'app.title': { zh: 'glorr — 社区共创花瓣对战', en: 'glorr — Community Petal Battle' },
  'app.desc': { zh: 'glorr:开源社区共创的 Florr 式多人实时花瓣对战游戏', en: 'glorr: an open community Florr-style real-time petal battle game' },
  'common.settings': { zh: '设置', en: 'Settings' },
  'common.account': { zh: '账号', en: 'Account' },
  'common.bestiary': { zh: '图鉴', en: 'Bestiary' },
  'common.sound': { zh: '音效开关', en: 'Sound' },
  'common.github': { zh: 'GitHub 仓库', en: 'GitHub repository' },
  'common.loading': { zh: '加载中', en: 'Loading' },
  'common.ready': { zh: '准备就绪 ▶', en: 'Ready ▶' },
  'common.readySelect': { zh: '请先选择地图', en: 'Select a map first' },
  'common.chosen': { zh: '已就绪 ✓', en: 'Ready ✓' },
  'common.close': { zh: '关闭', en: 'Close' },
  'common.craft': { zh: '合成', en: 'Craft' },
  'common.inventory': { zh: '背包', en: 'Inventory' },
  'common.talents': { zh: '天赋', en: 'Talents' },
  'common.exit': { zh: '退出游戏', en: 'Exit Game' },
  'common.leaderboard': { zh: '排行榜', en: 'Leaderboard' },
  'common.level': { zh: '等级', en: 'Level' },
  'common.kills': { zh: '击杀', en: 'Kills' },
  'common.xp': { zh: '经验', en: 'XP' },
  'common.playtime': { zh: '游玩时长', en: 'Playtime' },
  'common.none': { zh: '未配置', en: 'Not configured' },
  'common.save': { zh: '保存', en: 'Save' },
  'common.saved': { zh: '已保存', en: 'Saved' },

  'hud.hp': { zh: '血量:', en: 'HP:' },
  'hud.hpFull': { zh: '血量:100.00%', en: 'HP:100.00%' },
  'hud.levelFlower': { zh: '等级 {lv} · 花朵', en: 'Level {lv} · Flower' },
  'hud.chip': { zh: '等级 {level} · 击杀 {kills}', en: 'Level {level} · {kills} kills' },
  'hud.rotationFull': { zh: '旋转 100%', en: 'Rotation 100%' },
  'death.reached': { zh: '到达等级', en: 'Reached level' },
  'hud.quest': { zh: '坏蛋', en: 'Troublemaker' },
  'hud.questGoal': { zh: '死亡 1000 次', en: 'Die 1,000 times' },
  'hud.online': { zh: '在线', en: 'Online' },
  'hud.visits': { zh: '累计', en: 'Visits' },
  'hud.bag': { zh: '背包 (Z)', en: 'Inventory (Z)' },
  'hud.talent': { zh: '天赋 (X)', en: 'Talents (X)' },
  'hud.craft': { zh: '合成 (C)', en: 'Craft (C)' },
  'hud.rotation': { zh: '旋转', en: 'Rotation' },
  'hud.chat': { zh: '(按 ENTER) 或点击此处聊天', en: '(Press ENTER) or click to chat' },
  'hud.zone.garden': { zh: '花园', en: 'Garden' },
  'hud.welcome': { zh: '欢迎来到 glorr 花园,击杀生物收集花瓣吧', en: 'Welcome to the glorr Garden. Kill mobs and collect petals.' },

  'inv.stack': { zh: '堆叠', en: 'Stack' },
  'inv.search': { zh: '拖动花瓣进行装备', en: 'Drag a petal to equip' },
  'inv.count': { zh: '{n} 片', en: '{n} petals' },
  'inv.equipped': { zh: '已装备', en: 'Equipped' },
  'inv.empty': { zh: '背包是空的,去打怪捡花瓣吧', en: 'Inventory is empty. Hunt mobs to collect petals.' },
  'inv.equipTip': { zh: '点击装备 / 拖到主槽或副槽', en: 'Click to equip / drag to main or sub slot' },
  'inv.equip': { zh: '点击装备', en: 'Click to equip' },

  'talent.tp': { zh: '天赋点', en: 'Talent points' },
  'talent.reset': { zh: '重置', en: 'Reset' },
  'talent.hint': { zh: '升级获得天赋点(尾数 5 额外 +1,尾数 0 额外 +9)。点击节点消耗天赋点永久强化。', en: 'Earn talent points on level up (level ending in 5 gives +1, ending in 0 gives +9). Click a node to spend points permanently.' },
  'talent.full': { zh: '已满级', en: 'Maxed' },
  'talent.cost': { zh: '{n} 点', en: '{n} pts' },
  'talent.up': { zh: '天赋「{name}」提升到 {lv} 级', en: 'Talent "{name}" upgraded to level {lv}' },
  'talent.resetOk': { zh: '已重置天赋,返还 {n} 点', en: 'Talents reset, {n} points refunded' },
  'talent.speed': { zh: '疾跑', en: 'Sprint' },
  'talent.magnet': { zh: '磁力', en: 'Magnet' },
  'talent.heal': { zh: '愈合', en: 'Healing' },
  'talent.hp': { zh: '生命', en: 'Health' },
  'talent.dmg': { zh: '锋利', en: 'Sharpness' },
  'talent.desc.speed': { zh: '技能「疾跑」持续更久、冷却更短', en: 'Sprint lasts longer and recharges faster' },
  'talent.desc.magnet': { zh: '技能「磁铁」持续更久、冷却更短', en: 'Magnet lasts longer and recharges faster' },
  'talent.desc.heal': { zh: '技能「治疗」持续更久、冷却更短', en: 'Healing lasts longer and recharges faster' },
  'talent.desc.hp': { zh: '每级 +8% 最大生命', en: '+8% maximum HP per level' },
  'talent.desc.dmg': { zh: '每级 +6% 花瓣伤害', en: '+6% petal damage per level' },

  'best.title': { zh: '生物图鉴', en: 'Creature Bestiary' },
  'best.count': { zh: '{n} 种', en: '{n} species' },
  'best.hp': { zh: '生命', en: 'HP' },
  'best.dmg': { zh: '伤害', en: 'Damage' },
  'best.xp': { zh: '经验', en: 'XP' },
  'best.behavior.passive': { zh: '被动', en: 'Passive' },
  'best.behavior.neutral': { zh: '中立', en: 'Neutral' },
  'best.behavior.aggressive': { zh: '敌对', en: 'Aggressive' },
  'best.behavior.static': { zh: '静止', en: 'Static' },

  'craft.title': { zh: '5 合 1 · 失败随机损失 1-4 个材料', en: '5 → 1 · failure loses 1–4 materials' },
  'craft.select': { zh: '选择要合成的花瓣', en: 'Select petals to craft' },
  'craft.hint': { zh: '5 片相同花瓣合成更高品质', en: 'Craft 5 identical petals into a higher rarity' },
  'craft.empty': { zh: '背包空空如也', en: 'Inventory is empty' },
  'craft.need': { zh: '先收集 5 片相同花瓣', en: 'Collect 5 identical petals first' },
  'craft.info': { zh: '{name}·{rarity}:拥有 {have}/{need} → {target}', en: '{name} · {rarity}: {have}/{need} → {target}' },
  'craft.chance': { zh: '成功率', en: 'Success rate' },
  'craft.cannot': { zh: '不可合成', en: 'Cannot craft' },
  'craft.ok': { zh: '合成成功:{rarity}', en: 'Crafted: {rarity}' },
  'craft.fail': { zh: '合成失败,损失了部分材料', en: 'Craft failed; some materials were lost' },

  'settings.tab.game': { zh: '游戏', en: 'Game' },
  'settings.tab.graphics': { zh: '图像', en: 'Graphics' },
  'settings.tab.controls': { zh: '控制', en: 'Controls' },
  'settings.tab.other': { zh: '其他', en: 'Other' },
  'settings.tab.data': { zh: '数据', en: 'Data' },
  'settings.server': { zh: '服务器', en: 'Server' },
  'settings.online': { zh: '在线 {ms} 毫秒', en: 'Online {ms} ms' },
  'settings.offline': { zh: '离线', en: 'Offline' },
  'settings.testing': { zh: '检测中…', en: 'Testing…' },
  'settings.soundOn': { zh: '开启音效', en: 'Enable sound' },
  'settings.autoTeam': { zh: '自动加入队伍', en: 'Auto-join team' },
  'settings.teamInvite': { zh: '接收小队邀请', en: 'Accept team invites' },
  'settings.hidePetals': { zh: '隐藏其他人的花瓣', en: 'Hide other players’ petals' },
  'settings.autoEquip': { zh: '自动装备掉落物', en: 'Auto-equip drops' },
  'settings.graphics': { zh: '画面', en: 'Visuals' },
  'settings.quality': { zh: '画质', en: 'Quality' },
  'settings.quality.smooth': { zh: '流畅', en: 'Smooth' },
  'settings.quality.normal': { zh: '标准', en: 'Standard' },
  'settings.quality.fine': { zh: '精细', en: 'Fine' },
  'settings.trails': { zh: '显示花瓣轨迹', en: 'Show petal trails' },
  'settings.reduceFx': { zh: '减少粒子效果', en: 'Reduce particles' },
  'settings.controls': { zh: '控制', en: 'Controls' },
  'settings.move': { zh: '移动', en: 'Movement' },
  'settings.move.mouse': { zh: '鼠标跟随', en: 'Follow mouse' },
  'settings.move.arrows': { zh: '方向键', en: 'Arrow keys' },
  'settings.leftAttack': { zh: '左键展开攻击', en: 'Left click to attack' },
  'settings.rightDefend': { zh: '右键收拢防御', en: 'Right click to defend' },
  'settings.langRegion': { zh: '语言与区服', en: 'Language & region' },
  'settings.language': { zh: '语言', en: 'Language' },
  'settings.lang.zh': { zh: '简体中文', en: 'Simplified Chinese' },
  'settings.lang.en': { zh: 'English', en: 'English' },
  'settings.region': { zh: '区服', en: 'Region' },
  'settings.region.cn': { zh: '国服', en: 'China' },
  'settings.region.global': { zh: '国际服', en: 'Global' },
  'settings.other': { zh: '其他', en: 'Other' },
  'settings.fps': { zh: '显示帧率', en: 'Show FPS' },
  'settings.admin': { zh: '打开管理后台', en: 'Open admin panel' },
  'settings.data': { zh: '数据', en: 'Data' },
  'settings.localSave': { zh: '存档保存在本机浏览器中;删除浏览器数据会丢失进度。', en: 'Saves are stored in this browser; clearing browser data will erase progress.' },
  'settings.cloud': { zh: '云端账户(排行榜)', en: 'Cloud account (leaderboard)' },
  'settings.cloudHint': { zh: '选择 Supabase 或 Firebase 并填入项目公开配置;配置保存在本机浏览器。', en: 'Choose Supabase or Firebase and enter public project config; saved only in this browser.' },
  'settings.cloudUrl': { zh: 'Supabase URL', en: 'Supabase URL' },
  'settings.cloudKey': { zh: '公开 Key', en: 'Publishable key' },
  'settings.cloudProject': { zh: 'Firebase 项目 ID', en: 'Firebase project ID' },
  'settings.cloudApp': { zh: 'Firebase App ID', en: 'Firebase App ID' },
  'settings.cloudApi': { zh: 'Firebase API Key', en: 'Firebase API key' },
  'settings.cloudStatus': { zh: '云端状态', en: 'Cloud status' },
  'settings.cloudOff': { zh: '未配置云端。账户仅保存于本机,排行榜不可用。', en: 'Cloud not configured. Accounts are local only; leaderboard unavailable.' },
  'settings.cloudOn': { zh: '云端已配置:{provider}', en: 'Cloud configured: {provider}' },
  'settings.cloudLogin': { zh: '未登录云端账号', en: 'Not signed in to cloud' },
  'settings.cloudSigned': { zh: '云端账号: {name}', en: 'Cloud account: {name}' },
  'settings.sync': { zh: '上传战绩', en: 'Sync stats' },
  'settings.syncOk': { zh: '战绩已上传', en: 'Stats uploaded' },
  'settings.syncFail': { zh: '上传失败:{msg}', en: 'Upload failed: {msg}' },
  'settings.minimapZones': { zh: '小地图：刷怪分区', en: 'Minimap: spawn zones' },
  'settings.minimapOutline': { zh: '小地图：轮廓', en: 'Minimap: outline' },

  'death.title': { zh: '你死了', en: 'You died' },
  'death.stat': { zh: '到达等级 {lv} · 击杀 {kills}', en: 'Reached level {lv} · {kills} kills' },
  'death.hint': { zh: '死亡不会掉落花瓣,休息一下继续冒险', en: 'You keep your petals. Rest and continue your adventure.' },
  'death.respawn': { zh: '重生', en: 'Respawn' },

  'account.title': { zh: 'glorr — 账号', en: 'glorr — Account' },
  'account.back': { zh: '← 返回游戏', en: '← Back to game' },
  'account.login': { zh: '登录', en: 'Sign in' },
  'account.register': { zh: '注册', en: 'Register' },
  'account.registerGo': { zh: '注册并进入', en: 'Register & enter' },
  'account.name': { zh: '名称(注册后不可修改)', en: 'Name (cannot be changed later)' },
  'account.password': { zh: '密码(至少 4 位)', en: 'Password (at least 4 characters)' },
  'account.passwordSet': { zh: '设置密码(至少 4 位)', en: 'Choose a password (at least 4 characters)' },
  'account.localHint': { zh: '未配置云端时,账号与存档默认存于本机 localStorage。', en: 'Without cloud config, accounts and saves are kept in local localStorage.' },
  'account.upload': { zh: '上传存档到 GitHub', en: 'Upload save to GitHub' },
  'account.download': { zh: '从 GitHub 拉取', en: 'Pull from GitHub' },
  'account.pulled': { zh: '已拉取并覆盖本机存档 ✓', en: 'Pulled and replaced local save ✓' },
  'account.profile': { zh: '档案', en: 'Profile' },
  'account.logout': { zh: '退出登录', en: 'Sign out' },
  'account.nameRule': { zh: '名称需 2-12 个字符', en: 'Name must be 2–12 characters' },
  'account.nameChars': { zh: '名称只能包含中文、字母、数字、下划线或短横线', en: 'Name may contain letters, numbers, Chinese characters, underscores or hyphens' },
  'account.pwRule': { zh: '密码至少 4 位', en: 'Password must be at least 4 characters' },
  'account.taken': { zh: '该名称已被注册', en: 'That name is already registered' },
  'account.noUser': { zh: '账号不存在,请先注册', en: 'Account not found. Please register first.' },
  'account.badPw': { zh: '密码错误', en: 'Incorrect password' },
  'account.registerOk': { zh: '注册成功,正在进入…', en: 'Registered. Entering…' },
  'account.loginOk': { zh: '登录成功,正在进入…', en: 'Signed in. Entering…' },
  'account.cloudReady': { zh: '云端账户已启用,战绩将同步到排行榜。', en: 'Cloud account enabled; stats sync to the leaderboard.' },
  'account.cloudMissing': { zh: '未配置云端账户:请在游戏设置 → 数据 中填写 Supabase/Firebase 配置。当前使用本机账号。', en: 'Cloud account not configured: open Settings → Data and enter Supabase/Firebase config. Using local account for now.' },
  'account.cloudConfig': { zh: '云端账户配置', en: 'Cloud account setup' },
  'account.cloudError': { zh: '云端登录失败:{msg};已改用本机账号。', en: 'Cloud sign-in failed: {msg}. Falling back to local account.' },

  'menu.settings': { zh: '设置', en: 'Settings' },
  'menu.account': { zh: '账号', en: 'Account' },
  'menu.bestiary': { zh: '图鉴(仓库)', en: 'Bestiary (repo)' },
  'menu.accountLink': { zh: '账号', en: 'Account' },
  'menu.footer': { zh: '社区作品', en: 'Community edition' },
  'menu.nearby': { zh: '周边人数:0 · 掉落概率:100.00%', en: 'Nearby: 0 · Drop chance: 100.00%' },
  'menu.online': { zh: '你已在线', en: 'You are Online' },
  'menu.ping': { zh: '帧率', en: 'FPS' },
  'menu.latency': { zh: '延迟', en: 'Latency' },
  'menu.copyright': { zh: '© 2026 M28 Games · glorr community', en: '© 2026 M28 Games · glorr community' },
  'menu.selectMap': { zh: '先选择地图,再点击准备', en: 'Choose a map, then click Ready' },
  'menu.mapSelected': { zh: '已选择:{map}', en: 'Selected: {map}' },
  'menu.quitToast': { zh: '已退出游戏,请选择地图', en: 'Game exited. Choose a map.' },

  'map.garden': { zh: '花园', en: 'Garden' },
  'map.desert': { zh: '沙漠', en: 'Desert' },
  'map.ocean': { zh: '海洋', en: 'Ocean' },
  'map.jungle': { zh: '丛林', en: 'Jungle' },
  'map.hell': { zh: '地狱', en: 'Hell' },
  'map.enter': { zh: '进入 {name}', en: 'Entering {name}' },

  'level.up': { zh: '等级提升 {lv}', en: 'Level up {lv}' },
  'level.grant': { zh: '升级到 Lv.{lv},获得 {tp} 天赋点', en: 'Reached Lv.{lv}, gained {tp} talent points' },
  'latency.ms': { zh: '{ms} 毫秒', en: '{ms} ms' },
  'zone.minimap': { zh: '小地图', en: 'Minimap' },

  'rarity.0': { zh: '普通', en: 'Common' },
  'rarity.1': { zh: '罕见', en: 'Unusual' },
  'rarity.2': { zh: '稀有', en: 'Rare' },
  'rarity.3': { zh: '史诗', en: 'Epic' },
  'rarity.4': { zh: '传奇', en: 'Legendary' },
  'rarity.5': { zh: '神话', en: 'Mythic' },
  'rarity.6': { zh: '究极', en: 'Ultra' },
  'rarity.7': { zh: '超级', en: 'Super' },
  'rarity.8': { zh: '永恒', en: 'Eternal' },
  'rarity.9': { zh: '唯一', en: 'Unique' },
  'rarity.unknown': { zh: '未知', en: 'Unknown' },

  'board.title': { zh: '排行榜', en: 'Leaderboard' },
  'board.tab.xp': { zh: '累计经验', en: 'Total XP' },
  'board.tab.time': { zh: '游玩时长', en: 'Playtime' },
  'board.tab.kills': { zh: '击杀数', en: 'Kills' },
  'board.rank': { zh: '#', en: '#' },
  'board.player': { zh: '玩家', en: 'Player' },
  'board.level': { zh: '等级', en: 'Level' },
  'board.value': { zh: '数值', en: 'Value' },
  'board.empty': { zh: '暂无数据,先玩一局并上传战绩吧', en: 'No data yet. Play a game and sync your stats.' },
  'board.off': { zh: '排行榜需要云端账户配置。请在设置 → 数据 中填写 Supabase/Firebase。', en: 'The leaderboard needs cloud config. Open Settings → Data to enter Supabase/Firebase details.' },
  'board.fail': { zh: '读取排行榜失败:{msg}', en: 'Failed to load leaderboard: {msg}' },
  'board.time': { zh: '{h} 小时 {m} 分', en: '{h}h {m}m' },

  'behavior.passive': { zh: '被动', en: 'Passive' },
};

let current: Lang = read();
const listeners = new Set<(lang: Lang) => void>();

function read(): Lang {
  try {
    return localStorage.getItem(KEY) === 'en' ? 'en' : 'zh';
  } catch {
    return 'zh';
  }
}

export function lang(): Lang {
  return current;
}

export function setLang(next: Lang): void {
  if (next !== 'zh' && next !== 'en') return;
  current = next;
  try { localStorage.setItem(KEY, next); } catch { /* 隐私模式忽略 */ }
  applyI18n();
  for (const fn of listeners) fn(next);
}

export function onLangChange(fn: (lang: Lang) => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** 带 {placeholder} 的文案替换 */
export function t(key: string, vars?: Record<string, string | number>): string {
  const e = D[key];
  let s = e ? e[current] : key;
  if (vars) {
    for (const [k, v] of Object.entries(vars)) s = s.replaceAll(`{${k}}`, String(v));
  }
  return s;
}

/** 数据表中的双语名称 */
export function localizedName(zh: string, en: string | undefined): string {
  return current === 'en' && en ? en : zh;
}

/** 扫描静态节点:data-i18n / data-i18n-title / data-i18n-placeholder */
export function applyI18n(root: ParentNode = document): void {
  document.documentElement.lang = current === 'zh' ? 'zh-CN' : 'en';
  document.title = t('app.title');
  const desc = document.querySelector('meta[name="description"]');
  if (desc) desc.setAttribute('content', t('app.desc'));
  root.querySelectorAll<HTMLElement>('[data-i18n]').forEach((el) => {
    el.textContent = t(el.dataset.i18n!);
  });
  root.querySelectorAll<HTMLElement>('[data-i18n-title]').forEach((el) => {
    el.setAttribute('title', t(el.dataset.i18nTitle!));
  });
  root.querySelectorAll<HTMLInputElement>('[data-i18n-placeholder]').forEach((el) => {
    el.setAttribute('placeholder', t(el.dataset.i18nPlaceholder!));
  });
}
