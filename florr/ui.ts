// glorr UI 层:florr 式 HUD(花瓣双栏/玩家列表/聊天/小地图)+ 弹窗 + 拖拽
import { CRAFT_INPUT, CRAFT_SUCCESS, ETERNAL, MAX_SLOTS, PLAYER, RARITY_COLORS, WORLD, rarityName } from '@/data/rules';
import { getPetal, petalExists } from '@/data/petals';
import { MOBS } from '@/data/mobs';
import { DEFAULT_SERVER_ID, SERVERS } from '@/sim/servers';
import type { GameConn, SelfState } from '@/sim/conn';
import { drawFlower, drawMob, drawPetalIcon, drawTalentBadge } from '@/view/sprites';
import { drawMinimap } from '@/view/minimap';
import { rotationSpeed } from '@/data/petals';
import { TAU } from '@/sim/math';
import { applyI18n, lang, localizedName, onLangChange, t } from '@/i18n';
import { fetchLeaderboard, isConfigured, type BoardSort } from '@/cloud/cloud';
import { TALENTS } from '@/data/talents';

/** 累计在线时长:超过 1 小时显示 h/m,否则显示 m/s,中英文通用 */
function formatPlaytime(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds || 0));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m ${s}s`;
  return `${s}s`;
}

export interface UiCallbacks {
  onEquip(uid: number, slot: number, row?: 'main' | 'sub'): void;
  onUnequip(slot: number, row?: 'main' | 'sub'): void;
  onSwapSlot(slot: number): void;
  onMoveSlot(from: number, to: number, fromRow: 'main' | 'sub', toRow: 'main' | 'sub'): void;
  onDrop(uid: number): void;
  onCraft(id: string, rarity: number): void;
  onRespawn(): void;
  onToggleSound(): void;
  onSendChat(text: string): void;
  onLogin(name: string, password: string): void;
  onRegister(name: string, password: string): void;
  onSelectServer(id: string): void;
  onTalents(levels: Record<string, number>): void;
  onSyncStats(): void;
  onOpenLeaderboard(): void;
}

interface InvEntry {
  id: string;
  rarity: number;
  uids: number[];
}

/** 花瓣双语名:数据表已有 en 字段,这里只做按语言取值 */
function petalName(id: string): string {
  const def = getPetal(id);
  return localizedName(def.name, def.en);
}

export class Ui {
  private self: SelfState | null = null;
  private lastLatencyMs = 0;
  private chipName = '';
  private chipLevel = 0;
  private chipKills = 0;
  private invEntries: InvEntry[] = [];
  private invSig = '';
  private slotSig = '';
  private subSig = '';
  /** 拖拽来源:uid=背包, slot=主槽, sub=副槽 */
  private drag: { uid: number; slot: number; sub: number; moved: boolean } | null = null;
  private playerSig = '';
  private hudAvatarDrawn = false;
  /** M 键切换小地图刷怪分区 */
  private minimapZones = false;

  // DOM
  private hud = document.getElementById('hud')!;
  private equipRow = document.getElementById('equiprow')!;
  private subRow = document.getElementById('subrow')!;
  private slotEls: HTMLDivElement[] = [];
  private slotCanvases: HTMLCanvasElement[] = [];
  private subEls: HTMLDivElement[] = [];
  private subCanvases: HTMLCanvasElement[] = [];
  private playerList = document.getElementById('playerlist')!;
  private chatLog = document.getElementById('chatlog')!;
  private chatInput = document.getElementById('chatinput') as HTMLInputElement;
  private toastsEl = document.getElementById('toasts')!;
  private craftModal = document.getElementById('craftmodal')!;
  private craftSelect = document.getElementById('craftselect') as HTMLSelectElement;
  private craftInfo = document.getElementById('craftinfo')!;
  private craftPreview = document.getElementById('craftpreview') as HTMLCanvasElement;
  private craftGo = document.getElementById('craftgo') as HTMLButtonElement;
  private deathScreen = document.getElementById('deathscreen')!;
  private deathLevel = document.getElementById('deathlevel')!;
  private deathKills = document.getElementById('deathkills')!;
  private ghost = document.getElementById('dragghost')!;
  private soundBtn = document.getElementById('soundbtn')!;
  private menuSoundBtn = document.getElementById('menusoundbtn')!;

  constructor(
    private net: GameConn,
    private cb: UiCallbacks,
  ) {
    this.buildEquipSlots();
    this.bindChrome();
    this.bindAccount();
    this.bindDrag();
    this.bindCraft();
    this.bindChat();
    this.bindLeaderboard();
    onLangChange(() => this.refreshI18n());
  }

  // ---------- 构建装备槽 ----------

  private buildEquipSlots(): void {
    this.equipRow.innerHTML = '';
    this.subRow.innerHTML = '';
    for (let i = 0; i < MAX_SLOTS; i++) {
      const slot = document.createElement('div');
      slot.className = 'eslot locked';
      slot.dataset.slot = String(i);
      const cv = document.createElement('canvas');
      cv.width = 44;
      cv.height = 44;
      cv.style.width = '44px';
      cv.style.height = '44px';
      const label = document.createElement('span');
      label.className = 'ename';
      const hknum = document.createElement('span');
      hknum.className = 'hknum';
      hknum.textContent = i < 9 ? `(${i + 1})` : i === 9 ? '(0)' : '';
      const overlay = document.createElement('div');
      overlay.className = 'cdoverlay';
      const dur = document.createElement('div');
      dur.className = 'dur';
      const durFill = document.createElement('div');
      dur.appendChild(durFill);
      slot.append(cv, label, hknum, overlay, dur);
      this.equipRow.appendChild(slot);
      this.slotEls.push(slot);
      this.slotCanvases.push(cv);

      // 副槽:同结构,数据属性 row=sub,数字键标注 [1]..[0]
      const sub = document.createElement('div');
      sub.className = 'eslot locked sub';
      sub.dataset.slot = String(i);
      sub.dataset.row = 'sub';
      const scv = document.createElement('canvas');
      scv.width = 44;
      scv.height = 44;
      scv.style.width = '44px';
      scv.style.height = '44px';
      const slabel = document.createElement('span');
      slabel.className = 'ename';
      const shk = document.createElement('span');
      shk.className = 'hknum';
      shk.textContent = i < 9 ? `[${i + 1}]` : i === 9 ? '[0]' : '';
      const soverlay = document.createElement('div');
      soverlay.className = 'cdoverlay';
      const sdur = document.createElement('div');
      sdur.className = 'dur';
      const sdurFill = document.createElement('div');
      sdur.appendChild(sdurFill);
      sub.append(scv, slabel, shk, soverlay, sdur);
      this.subRow.appendChild(sub);
      this.subEls.push(sub);
      this.subCanvases.push(scv);
    }
  }

  // ---------- 固定控件 ----------

  private bindChrome(): void {
    document.getElementById('craftbtn')!.addEventListener('click', () => this.toggleCraft());
    document.getElementById('bagbtn')!.addEventListener('click', () => this.toggleInventory());
    document.getElementById('invsearch')?.addEventListener('input', () => this.buildInventory());
    document.getElementById('talentbtn')!.addEventListener('click', () => this.toggleTalents());
    document.getElementById('bestbtn')?.addEventListener('click', () => this.toggleBestiary());
    document.getElementById('hudpetbtn')?.addEventListener('click', () => this.toggleBestiary());
    document.getElementById('craftclose')!.addEventListener('click', () => this.craftModal.classList.add('hidden'));
    for (const btn of document.querySelectorAll<HTMLElement>('[data-close]')) {
      btn.addEventListener('click', () => {
        document.getElementById(btn.dataset.close!)?.classList.add('hidden');
      });
    }
    this.soundBtn.addEventListener('click', () => this.cb.onToggleSound());
    this.menuSoundBtn.addEventListener('click', () => this.cb.onToggleSound());
    document.getElementById('respawnbtn')!.addEventListener('click', () => {
      this.deathScreen.classList.add('hidden');
      this.cb.onRespawn();
    });
    document.getElementById('menusettingsbtn')!.addEventListener('click', () => this.openSettings());
    document.getElementById('hudsettingsbtn')!.addEventListener('click', () => this.openSettings());
    document.getElementById('settingsclose')!.addEventListener('click', () => this.settingsModal.classList.add('hidden'));
    // 设置窗标签页(游戏/图像/控制/其他/数据)
    document.querySelectorAll<HTMLElement>('#settingsmodal .stab').forEach((tab) => {
      tab.addEventListener('click', () => {
        document.querySelectorAll('#settingsmodal .stab').forEach((b) => b.classList.remove('active'));
        tab.classList.add('active');
        const key = tab.dataset.tab ?? 'game';
        document.querySelectorAll<HTMLElement>('#settingsmodal [data-tab]').forEach((el) => {
          el.classList.toggle('active', el.dataset.tab === key);
        });
      });
    });
    document.getElementById('talentreset')?.addEventListener('click', () => this.resetTalents());
    // 默认显示“游戏”页
    document.querySelectorAll('#settingsmodal [data-tab="game"]').forEach((el) => el.classList.add('active'));
    (document.getElementById('soundtoggle') as HTMLInputElement).addEventListener('change', (e) => {
      const on = (e.target as HTMLInputElement).checked;
      this.setSoundLabel(on);
      this.cb.onToggleSound();
    });
  }

  // ---------- 排行榜 ----------
  // 云端连接配置已内置,玩家端不展示任何后端地址或密钥。

  /** 兼容旧调用:设置页已移除云端状态区,保留空实现 */
  refreshCloudStatus(): void { /* no-op */ }

  private boardSort: BoardSort = 'totalXp';
  private leaderModal = document.getElementById('leaderboardmodal')!;

  private bindLeaderboard(): void {
    document.querySelectorAll<HTMLElement>('#boardtabs .btab').forEach((tab) => {
      tab.addEventListener('click', () => {
        this.boardSort = tab.dataset.sort as BoardSort;
        document.querySelectorAll('#boardtabs .btab').forEach((b) => b.classList.remove('active'));
        tab.classList.add('active');
        void this.loadLeaderboard();
      });
    });
  }

  async openLeaderboard(): Promise<void> {
    this.leaderModal.classList.remove('hidden');
    await this.loadLeaderboard();
  }

  closeLeaderboard(): void {
    this.leaderModal.classList.add('hidden');
  }

  private async loadLeaderboard(): Promise<void> {
    const list = document.getElementById('boardlist');
    const msg = document.getElementById('boardmsg');
    if (!list || !msg) return;
    list.innerHTML = '';
    if (!isConfigured()) {
      msg.textContent = t('board.off');
      return;
    }
    msg.textContent = t('common.loading') + '…';
    try {
      const rows = await fetchLeaderboard(this.boardSort);
      msg.textContent = rows.length ? '' : t('board.empty');
      for (const [i, r] of rows.entries()) {
        const row = document.createElement('div');
        row.className = 'brow';
        const value = this.boardSort === 'playSeconds'
          ? t('board.time', { h: Math.floor(r.playSeconds / 3600), m: Math.floor((r.playSeconds % 3600) / 60) })
          : String(this.boardSort === 'kills' ? r.kills : Math.floor(r.totalXp));
        row.innerHTML = `<span>${i + 1}</span><span></span><span>${r.level}</span><span class="bv"></span>`;
        (row.children[1] as HTMLElement).textContent = r.name;
        (row.children[3] as HTMLElement).textContent = value;
        list.appendChild(row);
      }
    } catch (e) {
      msg.textContent = t('board.fail', { msg: e instanceof Error ? e.message : String(e) });
    }
  }

  /** 语言切换后刷新动态文案(静态节点由 applyI18n 处理) */
  refreshI18n(): void {
    applyI18n();
    // 已弹出的提示是生成时的语言快照,切语言时直接清掉,避免英文界面残留中文
    this.toastsEl.replaceChildren();
    this.refreshCloudStatus();
    if (this.guestLevel > 0) this.renderGuestInherit();
    const chipNameEl = document.getElementById('chipname');
    const chipLvlEl = document.getElementById('chiplevel');
    if (chipNameEl && chipLvlEl) {
      const name = this.chipName || chipNameEl.textContent || '';
      const translated = name === '你' || name === 'You' ? (lang() === 'en' ? 'You' : '你') : name;
      chipNameEl.textContent = translated;
      chipLvlEl.textContent = t('hud.chip', { level: this.chipLevel, kills: this.chipKills });
    }
    if (this.self) this.setSelf(this.self);
    // 动态文案:延迟、旋转、装备槽与背包面板(清签名强制重绘名称)
    const lastMs = this.lastLatencyMs;
    if (lastMs > 0) {
      this.setLatency(lastMs);
      const spLat = document.getElementById('splatency');
      if (spLat) spLat.textContent = t('latency.ms', { ms: lastMs });
    }
    this.slotSig = '';
    this.subSig = '';
    this.invSig = '';
    this.playerSig = '';
    this.updatePlayerList();
    // 装备槽名直接按 data-petal 重设(不依赖 tickSlots 签名/运行状态)
    for (const el of document.querySelectorAll<HTMLElement>('.ename[data-petal]')) {
      const id = el.dataset.petal;
      if (id && petalExists(id)) el.textContent = petalName(id);
    }
    this.tickSlots();
    if (!document.getElementById('invmodal')?.classList.contains('hidden')) this.buildInventory();
    if (!document.getElementById('boardlist')?.children.length) void this.loadLeaderboard();
  }

  setSoundLabel(on: boolean): void {
    this.soundBtn.classList.toggle('off', !on);
    this.menuSoundBtn.classList.toggle('off', !on);
    const toggle = document.getElementById('soundtoggle') as HTMLInputElement;
    if (toggle) toggle.checked = on;
  }

  // ---------- 账号屏 ----------

  private accScreen = document.getElementById('accountscreen')!;
  private accMsg = document.getElementById('acc-msg')!;
  private accName = document.getElementById('acc-name') as HTMLInputElement;
  private accPass = document.getElementById('acc-pass') as HTMLInputElement;
  private accGo = document.getElementById('acc-go') as HTMLButtonElement;
  private accMode: 'login' | 'register' = 'login';

  bindAccount(): void {
    // 账号页:切换服务器
    document.getElementById('acc-server-switch')!.addEventListener('click', (e) => {
      e.preventDefault();
      this.openSettings();
    });

    const tabLogin = document.getElementById('tab-login')!;
    const tabRegister = document.getElementById('tab-register')!;
    const setMode = (mode: 'login' | 'register') => {
      this.accMode = mode;
      tabLogin.classList.toggle('active', mode === 'login');
      tabRegister.classList.toggle('active', mode === 'register');
      this.accGo.textContent = mode === 'login' ? t('account.login') : t('account.registerGo');
      this.accMsg.textContent = '';
      this.accPass.placeholder = mode === 'login' ? t('account.password') : t('account.passwordSet');
    };
    tabLogin.addEventListener('click', () => setMode('login'));
    tabRegister.addEventListener('click', () => setMode('register'));
    // 游客存档引导:一键切到对应标签页(绑定=登录已有账号;注册=新账号继承)
    document.getElementById('guest-bind')!.addEventListener('click', () => {
      setMode('login');
      this.accPass.focus();
    });
    document.getElementById('guest-signup')!.addEventListener('click', () => {
      setMode('register');
      this.accName.focus();
    });
    this.accGo.addEventListener('click', () => {
      const name = this.accName.value.trim();
      const password = this.accPass.value;
      if (this.accMode === 'login') this.cb.onLogin(name, password);
      else this.cb.onRegister(name, password);
    });
    for (const input of [this.accName, this.accPass]) {
      input.addEventListener('keydown', (e) => {
        e.stopPropagation();
        if ((e as KeyboardEvent).key === 'Enter') this.accGo.click();
      });
    }
  }

  showAccount(): void {
    this.accScreen.classList.remove('hidden');
    document.getElementById('menuscreen')!.classList.add('hidden');
  }

  /** 账号页显示当前选中的服务器 */
  setAccountServerName(name: string): void {
    const el = document.getElementById('acc-server-name');
    if (el) el.textContent = name;
  }

  /** 账号页服务器提示(如 https 页面无法连本机 ws) */
  setAccountServerNote(text: string): void {
    const el = document.getElementById('acc-server-note');
    if (el) el.textContent = text;
  }

  hideAccount(): void {
    this.accScreen.classList.add('hidden');
  }

  /** 本地游客存档引导:level>0 时显示「绑定/注册以继承」,0 隐藏 */
  private guestLevel = 0;

  showGuestInherit(level: number): void {
    this.guestLevel = Math.max(0, Math.floor(level));
    this.renderGuestInherit();
  }

  hideGuestInherit(): void {
    this.guestLevel = 0;
    this.renderGuestInherit();
  }

  private renderGuestInherit(): void {
    const box = document.getElementById('guest-inherit');
    if (!box) return;
    box.classList.toggle('hidden', this.guestLevel <= 0);
    if (this.guestLevel > 0) {
      const title = document.getElementById('guest-inherit-title');
      if (title) title.textContent = t('account.guestDesc', { level: this.guestLevel });
    }
  }

  accountMsg(text: string): void {
    this.accMsg.textContent = text;
  }

  setAccountChip(name: string, level: number, kills: number): void {
    this.chipName = name;
    this.chipLevel = level;
    this.chipKills = kills;
    document.getElementById('chipname')!.textContent = name;
    document.getElementById('chiplevel')!.textContent = t('hud.chip', { level, kills });
    document.getElementById('accountchip')!.classList.remove('hidden');
    const cv = document.getElementById('accavatar') as HTMLCanvasElement;
    const c = cv.getContext('2d')!;
    c.clearRect(0, 0, cv.width, cv.height);
    drawFlower(c, 17, 17, 10, -Math.PI / 2, {});
  }

  // ---------- 设置:服务器选择 ----------

  private settingsModal = document.getElementById('settingsmodal')!;
  private serverListEl = document.getElementById('serverlist')!;
  private selectedServer = DEFAULT_SERVER_ID;
  private serverProbes = new Map<string, { status: 'online' | 'offline' | 'testing'; ms?: number }>();

  openSettings(): void {
    this.settingsModal.classList.remove('hidden');
    this.buildServerList();
    this.probeServers();
  }

  hideSettings(): void {
    this.settingsModal.classList.add('hidden');
  }

  private buildServerList(): void {
    this.serverListEl.innerHTML = '';
    for (const server of SERVERS) {
      const row = document.createElement('button');
      row.className = `srow-server${server.id === this.selectedServer ? ' selected' : ''}`;
      const probe = this.serverProbes.get(server.id);
      const statusHtml =
        probe?.status === 'online'
          ? `<span class="sstatus online">${t('settings.online', { ms: probe.ms ?? '?' })}</span>`
          : probe?.status === 'offline'
            ? `<span class="sstatus offline">${t('settings.offline')}</span>`
            : `<span class="sstatus">${t('settings.testing')}</span>`;
      row.innerHTML = `<span class="sname">${server.name}</span><span class="snote">${server.note}</span>${statusHtml}`;
      row.addEventListener('click', () => {
        if (server.id === this.selectedServer) return;
        this.selectedServer = server.id;
        this.cb.onSelectServer(server.id);
        this.buildServerList();
        this.probeServers();
      });
      this.serverListEl.appendChild(row);
    }
  }

  /** 轻量探测:WS 连接 + ping 计时 */
  private probeServers(): void {
    for (const server of SERVERS) {
      this.serverProbes.set(server.id, { status: 'testing' });
      const started = performance.now();
      let ws: WebSocket;
      try {
        ws = new WebSocket(server.url);
      } catch {
        this.serverProbes.set(server.id, { status: 'offline' });
        continue;
      }
      const done = (online: boolean) => {
        if (!online) this.serverProbes.set(server.id, { status: 'offline' });
        else this.serverProbes.set(server.id, { status: 'online', ms: Math.round(performance.now() - started) });
        this.buildServerList();
      };
      const timer = window.setTimeout(() => {
        try { ws.close(); } catch { /* ignore */ }
      }, 4000);
      ws.onopen = () => {
        window.clearTimeout(timer);
        try { ws.close(); } catch { /* ignore */ }
        done(true);
      };
      ws.onerror = () => {
        window.clearTimeout(timer);
        done(false);
      };
    }
  }

  // ---------- 拖拽(背包 ⇄ 主槽/副槽;拖到槽外进背包;单击主副同位置交换) ----------

  private bindDrag(): void {
    // 拖拽幽灵固定挂在 body 且 z-index 最高,背包面板打开时也能看见拿出的花瓣
    this.ghost.style.zIndex = '200';
    window.addEventListener('pointermove', (e) => {
      if (!this.drag) return;
      this.drag.moved = true;
      this.moveGhost(e.clientX, e.clientY);
    });

    window.addEventListener('pointerup', (e) => {
      if (!this.drag) return;
      const drag = this.drag;
      const under = document.elementFromPoint(e.clientX, e.clientY);
      const slotEl = under?.closest('.eslot') as HTMLElement | null;
      const targetRow: 'main' | 'sub' | null = slotEl ? (slotEl.dataset.row === 'sub' ? 'sub' : 'main') : null;
      const targetSlot = slotEl ? Number(slotEl.dataset.slot) : -1;
      const slots = this.self?.slots ?? 0;

      if (drag.uid >= 0) {
        // 来源:背包花瓣
        if (slotEl && targetSlot >= 0 && targetSlot < slots) {
          this.cb.onEquip(drag.uid, targetSlot, targetRow ?? 'main');
        }
        // 拖到槽外(世界/面板空白)不做丢弃:花瓣留在背包
      } else if (drag.slot >= 0 || drag.sub >= 0) {
        const fromRow: 'main' | 'sub' = drag.sub >= 0 ? 'sub' : 'main';
        const fromSlot = drag.sub >= 0 ? drag.sub : drag.slot;
        if (!drag.moved) {
          // 单击:总与另一栏同位置交换(另一栏为空=花瓣移过去,不涉及背包)
          this.cb.onSwapSlot(fromSlot);
        } else if (slotEl && targetSlot >= 0 && targetSlot < slots) {
          // 拖到槽:跨槽移动(同格同栏等于没动)
          if (!(fromSlot === targetSlot && fromRow === targetRow)) {
            this.cb.onMoveSlot(fromSlot, targetSlot, fromRow, targetRow ?? 'main');
          }
        } else {
          // 拖到槽外:进背包(不掉到地上)
          this.cb.onUnequip(fromSlot, fromRow);
        }
      }
      this.endDrag();
    });

    // 主槽按下
    this.equipRow.addEventListener('pointerdown', (e) => this.slotPointerDown(e, 'main'));
    // 副槽按下
    this.subRow.addEventListener('pointerdown', (e) => this.slotPointerDown(e, 'sub'));

  }

  private slotPointerDown(e: PointerEvent, row: 'main' | 'sub'): void {
    const slotEl = (e.target as HTMLElement).closest('.eslot') as HTMLElement | null;
    if (!slotEl || !this.self) return;
    const idx = Number(slotEl.dataset.slot);
    const list = row === 'sub' ? this.self.subSlotList : this.self.slotList;
    if (idx >= this.self.slots || !list[idx]) return;
    e.preventDefault();
    this.drag = { uid: -1, slot: row === 'main' ? idx : -1, sub: row === 'sub' ? idx : -1, moved: false };
    this.ghost.classList.remove('hidden');
    this.moveGhost(e.clientX, e.clientY);
  }

  private moveGhost(x: number, y: number): void {
    if (!this.drag) return;
    let inst: { id: string; rarity: number } | null = null;
    if (this.drag.uid >= 0 && this.self) {
      inst = this.self.inv.find((it) => it.uid === this.drag!.uid) ?? null;
    } else if (this.self) {
      const s = this.drag.sub >= 0 ? this.self.subSlotList[this.drag.sub]
        : this.drag.slot >= 0 ? this.self.slotList[this.drag.slot] : null;
      inst = s ? { id: s.id, rarity: s.rarity } : null;
    }
    if (!inst) return;
    this.ghost.innerHTML = '';
    const cv = document.createElement('canvas');
    cv.width = 44;
    cv.height = 44;
    const c = cv.getContext('2d')!;
    drawPetalIcon(c, inst.id, 22, 22, 17, inst.rarity);
    this.ghost.appendChild(cv);
    this.ghost.style.left = `${x}px`;
    this.ghost.style.top = `${y}px`;
  }

  private endDrag(): void {
    this.drag = null;
    this.ghost.classList.add('hidden');
  }

  // ---------- 合成弹窗 ----------

  private bindCraft(): void {
    this.craftSelect.addEventListener('change', () => this.refreshCraftInfo());
    this.craftGo.addEventListener('click', () => {
      const val = this.craftSelect.value;
      if (!val || !val.includes(':')) return;
      const [id, rarity] = val.split(':');
      this.cb.onCraft(id, Number(rarity));
    });
  }

  toggleCraft(): void {
    const open = this.craftModal.classList.contains('hidden');
    // 合成与背包/天赋/图鉴互斥:打开一个自动关掉另一个
    this.showModal(open ? 'craft' : null);
    if (open) this.refreshCraftOptions();
  }

  closeCraft(): void {
    this.craftModal.classList.add('hidden');
  }

  /** 任一面板/设置窗打开?主循环据此只停玩家输入(世界照常运行) */
  anyModalOpen(): boolean {
    return [this.invModal, this.talentModal, this.bestModal, this.craftModal, this.settingsModal]
      .some((el) => !el.classList.contains('hidden'));
  }

  private refreshCraftOptions(): void {
    if (!this.self) return;
    const counts = new Map<string, number>();
    for (const it of this.self.inv) {
      const key = `${it.id}:${it.rarity}`;
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    const prev = this.craftSelect.value;
    this.craftSelect.innerHTML = '';
    const keys = [...counts.keys()].sort();
    for (const key of keys) {
      const [id, rarity] = key.split(':');
      const opt = document.createElement('option');
      opt.value = key;
      opt.textContent = `${petalName(id)}·${rarityName(Number(rarity))} ×${counts.get(key)}`;
      this.craftSelect.appendChild(opt);
    }
    if (keys.includes(prev)) this.craftSelect.value = prev;
    else if (!keys.length) {
      const opt = document.createElement('option');
      opt.textContent = t('craft.empty');
      this.craftSelect.appendChild(opt);
    }
    // 下方卡片网格:点击即选中对应花瓣(对齐实机合成面板)
    const gridEl = document.getElementById('craftgrid');
    if (gridEl) {
      gridEl.innerHTML = '';
      for (const key of keys) {
        const [id, rarityS] = key.split(':');
        const rarity = Number(rarityS);
        const cell = document.createElement('div');
        cell.className = 'craftcell';
        cell.style.background = RARITY_COLORS[rarity] ?? '#8a8f95';
        const cv = document.createElement('canvas');
        cv.width = 28;
        cv.height = 28;
        drawPetalIcon(cv.getContext('2d')!, id, 14, 14, 11, rarity);
        const nm = document.createElement('span');
        nm.textContent = petalName(id);
        const n = document.createElement('span');
        n.className = 'n';
        n.textContent = String(counts.get(key));
        cell.append(cv, nm, n);
        cell.title = `${petalName(id)}·${rarityName(rarity)} ×${counts.get(key)}`;
        cell.addEventListener('click', () => {
          this.craftSelect.value = key;
          this.refreshCraftInfo();
        });
        gridEl.appendChild(cell);
      }
    }
    this.refreshCraftInfo();
  }

  private refreshCraftInfo(): void {
    if (!this.self) return;
    const val = this.craftSelect.value;
    const c = this.craftPreview.getContext('2d')!;
    c.clearRect(0, 0, this.craftPreview.width, this.craftPreview.height);
    if (!val || !val.includes(':')) {
      this.craftInfo.textContent = t('craft.need');
      this.craftGo.disabled = true;
      // 空状态也画出 5 个合成槽,对齐实机面板
      for (let i = 0; i < CRAFT_INPUT; i++) {
        c.fillStyle = 'rgba(120,80,40,0.35)';
        c.strokeStyle = 'rgba(60,38,18,0.6)';
        c.lineWidth = 2;
        c.beginPath();
        c.roundRect(30 + i * 48, 4, 38, 46, 4);
        c.fill();
        c.stroke();
      }
      return;
    }
    const [id, rarityS] = val.split(':');
    const rarity = Number(rarityS);
    const def = getPetal(id);
    const count = this.self.inv.filter((it) => it.id === id && it.rarity === rarity).length;
    const chance = rarity >= ETERNAL ? 0 : (CRAFT_SUCCESS[rarity] ?? 0);
    const target = rarity + 1 <= ETERNAL ? rarityName(rarity + 1) : t('craft.cannot');
    this.craftInfo.innerHTML =
      `${t('craft.info', { name: petalName(id), rarity: rarityName(rarity), have: count, need: CRAFT_INPUT, target })}<br />` +
      `${t('craft.chance')} <b>${(chance * 100).toFixed(chance < 0.01 ? 2 : 0)}%</b> · ${localizedName(def.desc, def.enDesc)}`;
    for (let i = 0; i < CRAFT_INPUT; i++) {
      const cx = 27 + i * 49;
      const filled = i < count;
      if (!filled) c.globalAlpha = 0.22;
      drawPetalIcon(c, id, cx, 28, 15, rarity);
      c.globalAlpha = 1;
    }
    this.craftGo.disabled = count < CRAFT_INPUT || rarity >= ETERNAL;
  }

  // ---------- 聊天 ----------

  private bindChat(): void {
    this.chatInput.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') {
        const text = this.chatInput.value.trim();
        if (text) this.cb.onSendChat(text);
        this.chatInput.value = '';
        this.chatInput.blur();
      } else if (e.key === 'Escape') {
        this.chatInput.value = '';
        this.chatInput.blur();
      }
    });
  }

  addChat(from: string, text: string): void {
    const div = document.createElement('div');
    div.className = 'chatline';
    const b = document.createElement('b');
    b.textContent = `${from}:`;
    div.append(b, document.createTextNode(text));
    this.chatLog.appendChild(div);
    while (this.chatLog.children.length > 6) this.chatLog.firstChild?.remove();
  }

  addSysChat(text: string, key?: string): void {
    const div = document.createElement('div');
    div.className = 'chatline sys';
    if (key) div.dataset.i18n = key;
    div.textContent = text;
    this.chatLog.appendChild(div);
    while (this.chatLog.children.length > 6) this.chatLog.firstChild?.remove();
  }

  isChatFocused(): boolean {
    return document.activeElement === this.chatInput;
  }

  focusChat(): void {
    this.chatInput.focus();
  }

  // ---------- 状态刷新 ----------

  setSelf(self: SelfState): void {
    const first = !this.self;
    this.self = self;

    // 装备槽:主槽 + 副槽,底色与花瓣品质一致(原版规则)
    const sig = self.slotList.map((s) => (s ? `${s.id}:${s.rarity}` : '-')).join(',');
    const subSig = self.subSlotList.map((s) => (s ? `${s.id}:${s.rarity}` : '-')).join(',');
    const slotsChanged = sig !== this.slotSig || subSig !== this.subSig;
    const paintSlots = (
      list: (typeof self.slotList),
      els: HTMLDivElement[],
      canvases: HTMLCanvasElement[],
      prevSig: string,
      currSig: string,
      row: 'main' | 'sub',
    ) => {
      if (currSig !== prevSig || first) {
        const prev = prevSig.split(',');
        const curr = currSig.split(',');
        for (let i = 0; i < MAX_SLOTS; i++) {
          const cv = canvases[i];
          const c = cv.getContext('2d')!;
          c.clearRect(0, 0, cv.width, cv.height);
          const el = els[i];
          const label = el.querySelector('.ename') as HTMLElement;
          const s = list[i];
          if (s) {
            drawPetalIcon(c, s.id, 22, 21, 15, s.rarity);
            // 底色与品质一致:用稀有度主色,不统一青色
            const col = RARITY_COLORS[s.rarity] ?? '#8a8f95';
            el.style.background = col;
            label.textContent = petalName(s.id);
            label.dataset.petal = s.id;
            el.title = `${petalName(s.id)} · ${rarityName(s.rarity)}(${Math.round(s.hpPct * 100)}% ${t('inv.durability')}) · ${t('inv.swapTip')}`;
            if (prev[i] !== curr[i] && !el.classList.contains('pop')) {
              el.classList.remove('pop');
              void el.offsetWidth;
              el.classList.add('pop');
              window.setTimeout(() => el.classList.remove('pop'), 240);
            }
          } else {
            el.style.background = '';
            label.textContent = '';
            el.title = '';
          }
        }
      }
      for (let i = 0; i < MAX_SLOTS; i++) {
        const el = els[i];
        el.classList.toggle('locked', i >= self.slots);
        const s = list[i];
        el.classList.toggle('broken', !!s?.broken);
        const durFill = el.querySelector('.dur > div') as HTMLDivElement;
        durFill.style.width = s ? `${Math.max(0, s.hpPct) * 100}%` : '0%';
        durFill.style.background = s && s.hpPct < 0.4 ? '#e05252' : '#6fdc6f';
      }
    };
    paintSlots(self.slotList, this.slotEls, this.slotCanvases, this.slotSig, sig, 'main');
    paintSlots(self.subSlotList, this.subEls, this.subCanvases, this.subSig, subSig, 'sub');
    this.slotSig = sig;
    this.subSig = subSig;

    // 背包索引(按 花瓣+稀有度 聚合):供数字键快捷装备,不再渲染副槽下方多余热键栏
    const invSig = self.inv.map((it) => `${it.id}:${it.rarity}:${it.uid}`).join(',');
    const invChanged = invSig !== this.invSig || first;
    if (invChanged) {
      this.invSig = invSig;
      this.buildInvIndex();
      if (!this.craftModal.classList.contains('hidden')) this.refreshCraftOptions();
    }
    // 背包面板打开时跟随状态实时重建:拖到装备栏/拾取后立即反映
    if ((invChanged || slotsChanged) && !this.invModal.classList.contains('hidden')) {
      this.buildInventory();
    }

    if (first) {
      this.addSysChat(t('hud.welcome'), 'hud.welcome');
    }

    // 左上角玩家卡(头像 + 名字 + 等级 + 经验)
    const hudName = document.getElementById('hudname');
    if (hudName) hudName.textContent = self.name;
    const hudLvl = document.getElementById('hudlvl');
    if (hudLvl) hudLvl.textContent = t('hud.levelFlower', { lv: self.level });
    const hudXp = document.getElementById('hudxp');
    if (hudXp) hudXp.style.width = `${self.xpNeed > 0 ? Math.min(100, (self.xp / self.xpNeed) * 100) : 0}%`;
    if (!this.hudAvatarDrawn) {
      this.hudAvatarDrawn = true;
      const cv = document.getElementById('hudavatar') as HTMLCanvasElement | null;
      if (cv) {
        const c = cv.getContext('2d');
        if (c) {
          c.clearRect(0, 0, cv.width, cv.height);
          drawFlower(c, 26, 26, 16, -Math.PI / 2, {});
        }
      }
    }
  }

  /** 背包聚合索引:数字键快捷装备用;不再渲染副槽下方第三栏 */
  private buildInvIndex(): void {
    if (!this.self) return;
    const map = new Map<string, InvEntry>();
    for (const it of this.self.inv) {
      const key = `${it.id}:${it.rarity}`;
      let entry = map.get(key);
      if (!entry) {
        entry = { id: it.id, rarity: it.rarity, uids: [] };
        map.set(key, entry);
      }
      entry.uids.push(it.uid);
    }
    this.invEntries = [...map.values()].sort((a, b) => b.rarity - a.rarity);
  }

  /** 热键/点击背包条目:装备到第一个空槽,满了放第 0 格 */
  equipEntry(idx: number): void {
    const entry = this.invEntries[idx];
    if (!entry || entry.uids.length === 0 || !this.self) return;
    let target = this.self.slotList.findIndex((x, i) => !x && i < this.self!.slots);
    if (target < 0) target = 0;
    this.cb.onEquip(entry.uids[0], target);
  }

  /** 每帧:装填/再生扫层 + 转速盘 */
  tickSlots(): void {
    if (!this.self) return;
    for (let i = 0; i < MAX_SLOTS; i++) {
      for (const row of [
        { list: this.self.slotList, els: this.slotEls },
        { list: this.self.subSlotList, els: this.subEls },
      ]) {
        const s = row.list[i];
        const overlay = row.els[i].querySelector('.cdoverlay') as HTMLDivElement;
        if (s && s.cdPct > 0.001) {
          overlay.style.background = `conic-gradient(rgba(0,0,0,0.52) ${s.cdPct * 360}deg, transparent 0deg)`;
        } else if (overlay.style.background) {
          overlay.style.background = '';
        }
      }
    }
    this.drawRotGauge();
  }

  /** 右下角转速盘:实心圆 + 绕圈白点(florr 原作同款) */
  private drawRotGauge(): void {
    if (!this.self) return;
    const cv = document.getElementById('rotgauge') as HTMLCanvasElement | null;
    if (!cv) return;
    const c = cv.getContext('2d');
    if (!c) return;
    const W = cv.width;
    const cx = W / 2;
    const cy = W / 2;
    const R = W / 2 - 8;
    c.clearRect(0, 0, W, W);
    // 底盘
    c.beginPath();
    c.arc(cx, cy, R, 0, TAU);
    c.fillStyle = 'rgba(12, 22, 15, 0.62)';
    c.fill();
    c.lineWidth = 4;
    c.strokeStyle = 'rgba(10, 16, 12, 0.75)';
    c.stroke();
    // 花心
    c.beginPath();
    c.arc(cx, cy, R * 0.26, 0, TAU);
    c.fillStyle = '#ffd94d';
    c.fill();
    c.lineWidth = 2.5;
    c.strokeStyle = 'rgba(40, 34, 10, 0.75)';
    c.stroke();
    // 绕圈白点 = 装备中的花瓣
    const slots = this.self.slotList.filter((s) => s && !s.broken);
    const n = Math.max(1, slots.length);
    const rot = rotationSpeed(this.self.slotList);
    const t = performance.now() / 1000;
    for (let i = 0; i < n; i++) {
      const a = (i / n) * TAU + rot * t;
      const px = cx + Math.cos(a) * R * 0.66;
      const py = cy + Math.sin(a) * R * 0.66;
      c.beginPath();
      c.arc(px, py, 3.6, 0, TAU);
      c.fillStyle = '#ffffff';
      c.fill();
      c.lineWidth = 1.5;
      c.strokeStyle = 'rgba(20, 24, 20, 0.6)';
      c.stroke();
    }
    const label = document.getElementById('rotlabel');
    if (label) {
      const pct = Math.round((rot / PLAYER.baseRotation) * 100);
      label.textContent = lang() === 'en' ? `Rotation ${pct}%` : `旋转 ${pct}%`;
    }
  }

  /** 玩家列表(自己 + 视野内玩家) */
  updatePlayerList(): void {
    if (!this.self) return;
    const rows: [number, string, number, boolean][] = [];
    const selfName = this.self.name === '你' || this.self.name === 'You'
      ? (lang() === 'en' ? 'You' : '你') : this.self.name;
    rows.push([this.net.selfId, selfName, this.self.level, true]);
    for (const [id, e] of this.net.ents) {
      if (e.kind !== 'p' || id === this.net.selfId || !e.name) continue;
      const info = this.net.othersInfo.get(id);
      rows.push([id, e.name, info?.level ?? 1, false]);
    }
    const sig = rows.map((r) => `${r[0]}:${r[2]}`).join(',');
    if (sig === this.playerSig) return;
    this.playerSig = sig;

    this.playerList.innerHTML = '';
    for (const [id, name, level, isSelf] of rows) {
      const row = document.createElement('div');
      row.className = `prow${isSelf ? ' self' : ''}`;
      const cv = document.createElement('canvas');
      cv.width = 30;
      cv.height = 30;
      const c = cv.getContext('2d')!;
      drawFlower(c, 15, 15, 9, -Math.PI / 2, {});
      const meta = document.createElement('div');
      meta.className = 'pmeta';
      const n = document.createElement('span');
      n.className = 'pname';
      n.textContent = name;
      const l = document.createElement('span');
      l.className = 'plvl';
      l.textContent = `${t('common.level')} ${level}`;
      meta.append(n, l);
      row.append(cv, meta);
      this.playerList.appendChild(row);
    }
  }

  drawMinimapFrame(mapId = 'garden'): void {
    drawMinimap(
      document.getElementById('minimap') as HTMLCanvasElement,
      this.net,
      WORLD.radius,
      WORLD.safeRadius,
      this.minimapZones,
      mapId,
    );
  }

  toggleMinimapZones(): void {
    this.minimapZones = !this.minimapZones;
    this.toast(this.minimapZones ? t('settings.minimapZones') : t('settings.minimapOutline'));
  }

  isMinimapZones(): boolean {
    return this.minimapZones;
  }

  /** 右下统计:实时在线、累计在线时长(云端同步)、累计访问次数 */
  setStats(online: number, visits: number, playSeconds = 0): void {
    const a = document.getElementById('statsonline');
    const b = document.getElementById('statsvisits');
    const c = document.getElementById('statsplaytime');
    if (a) a.textContent = String(online);
    if (b) b.textContent = String(visits);
    if (c) c.textContent = formatPlaytime(playSeconds);
  }

  setLatency(ms: number): void {
    this.lastLatencyMs = ms;
    const el = document.getElementById('pingspan');
    if (el) el.textContent = ms > 0 ? t('latency.ms', { ms }) : '';
  }

  /** 小地图区域名(进入 PvP 区时提示) */
  setZoneText(text: string): void {
    const el = document.getElementById('zonetext');
    if (el) el.textContent = text;
  }

  // ---------- Toast / 死亡 ----------

  toast(text: string): void {
    const div = document.createElement('div');
    div.className = 'toast';
    div.textContent = text;
    this.toastsEl.appendChild(div);
    window.setTimeout(() => {
      div.classList.add('fade');
      window.setTimeout(() => div.remove(), 450);
    }, 2200);
    while (this.toastsEl.children.length > 4) this.toastsEl.firstChild?.remove();
  }

  showDeath(level: number, kills: number, lost = ''): void {
    this.deathLevel.textContent = String(level);
    this.deathKills.textContent = String(kills);
    const lostEl = document.getElementById('deathlost');
    if (lostEl) lostEl.textContent = lost ? t('death.lost', { lost }) : '';
    this.deathScreen.classList.remove('hidden');
  }

  hideDeath(): void {
    this.deathScreen.classList.add('hidden');
  }

  hideLoading(): void {
    document.getElementById('loadingscreen')!.classList.add('hidden');
  }

  /** HUD 显隐只由游戏流程控制(进入游戏显示/退出游戏隐藏),不再随 setSelf 首次回调变化 */
  showHud(): void { this.hud.classList.remove('hidden'); }
  hideHud(): void { this.hud.classList.add('hidden'); }

  showMenu(): void {
    document.getElementById('menuscreen')!.classList.remove('hidden');
  }

  hideMenu(): void {
    document.getElementById('menuscreen')!.classList.add('hidden');
  }

  // ---------- 背包 / 天赋 / 图鉴(左下三个功能键) ----------

  private invModal = document.getElementById('invmodal')!;
  private talentModal = document.getElementById('talentmodal')!;
  private bestModal = document.getElementById('bestmodal')!;
  talents: Record<string, number> = {};
  tp = 0;

  loadTalents(): void {
    try {
      const raw = localStorage.getItem('glorr.talents');
      if (raw) this.talents = JSON.parse(raw) as Record<string, number>;
      this.tp = Number(localStorage.getItem('glorr.tp') ?? '0') || 0;
    } catch {
      /* 忽略损坏的本地数据 */
    }
    this.cb.onTalents(this.talents);
    this.refreshTalents();
  }

  saveTalents(): void {
    localStorage.setItem('glorr.talents', JSON.stringify(this.talents));
    localStorage.setItem('glorr.tp', String(this.tp));
  }

  /** 升级奖励天赋点:普通 +1,尾数 5 额外 +1,尾数 0 额外 +9 */
  grantTp(level: number): number {
    const gain = 1 + (level % 10 === 5 ? 1 : 0) + (level % 10 === 0 ? 9 : 0);
    this.tp += gain;
    this.saveTalents();
    this.refreshTalents();
    return gain;
  }

  /** 四个面板互斥显示,再按同一个键即关闭(which=null) */
  private showModal(which: 'inv' | 'tal' | 'best' | 'craft' | null): void {
    this.invModal.classList.toggle('hidden', which !== 'inv');
    this.talentModal.classList.toggle('hidden', which !== 'tal');
    this.bestModal.classList.toggle('hidden', which !== 'best');
    this.craftModal.classList.toggle('hidden', which !== 'craft');
    if (which === 'inv') this.buildInventory();
    else if (which === 'tal') this.refreshTalents();
    else if (which === 'best') this.buildBestiary();
    else if (which === 'craft') this.refreshCraftOptions();
  }

  toggleInventory(): void {
    this.showModal(this.invModal.classList.contains('hidden') ? 'inv' : null);
  }

  toggleTalents(): void {
    this.showModal(this.talentModal.classList.contains('hidden') ? 'tal' : null);
  }

  toggleBestiary(): void {
    this.showModal(this.bestModal.classList.contains('hidden') ? 'best' : null);
  }

  closeAllPanels(): void {
    this.showModal(null);
    this.craftModal.classList.add('hidden');
    this.settingsModal.classList.add('hidden');
  }

  /** 仅关闭背包/天赋/图鉴三个面板(不碰合成/设置) */
  closePanels(): void {
    this.showModal(null);
  }

  private buildInventory(): void {
    const grid = document.getElementById('invgrid');
    if (!grid || !this.self) return;
    const scrollTop = grid.scrollTop;
    grid.innerHTML = '';
    const searchEl = document.getElementById('invsearch') as HTMLInputElement | null;
    const keyword = (searchEl?.value ?? '').trim().toLowerCase();
    const byRarity = new Map<number, Map<string, number>>();
    for (const it of this.self.inv) {
      if (keyword && !petalName(it.id).toLowerCase().includes(keyword)) continue;
      let m = byRarity.get(it.rarity);
      if (!m) {
        m = new Map();
        byRarity.set(it.rarity, m);
      }
      m.set(it.id, (m.get(it.id) ?? 0) + 1);
    }
    const rarities = [...byRarity.keys()].sort((a, b) => b - a);
    for (const r of rarities) {
      const m = byRarity.get(r)!;
      const group = document.createElement('div');
      group.className = 'invgroup';
      const head = document.createElement('h4');
      const total = [...m.values()].reduce((a, b) => a + b, 0);
      head.textContent = `${rarityName(r)} · ${total}`;
      const rows = document.createElement('div');
      rows.className = 'invrows';
      for (const [id, count] of m) {
        const cell = document.createElement('div');
        cell.className = 'invcell';
        cell.style.background = RARITY_COLORS[r] ?? '#8a8f95';
        const cv = document.createElement('canvas');
        cv.width = 40;
        cv.height = 40;
        drawPetalIcon(cv.getContext('2d')!, id, 20, 20, 14, r);
        const pname = document.createElement('span');
        pname.className = 'pname';
        pname.textContent = petalName(id);
        const prar = document.createElement('span');
        prar.className = 'prar';
        prar.textContent = rarityName(r);
        const n = document.createElement('span');
        n.className = 'n';
        n.textContent = String(count);
        cell.append(cv, pname, prar, n);
        cell.title = `${petalName(id)}·${rarityName(r)} ×${count}(${t('inv.equipTip')})`;
        // 背包面板内花瓣也可直接拖到底部主/副槽
        cell.addEventListener('pointerdown', (e) => {
          const it = this.self?.inv.find((x) => x.id === id && x.rarity === r);
          if (!it) return;
          e.preventDefault();
          this.drag = { uid: it.uid, slot: -1, sub: -1, moved: false };
          this.ghost.classList.remove('hidden');
          this.moveGhost(e.clientX, e.clientY);
        });
        cell.addEventListener('click', () => this.equipById(id, r));
        rows.appendChild(cell);
      }
      group.append(head, rows);
      grid.appendChild(group);
    }
    // 已装备的花瓣也列入背包(与实机一致),标记为装备中
    const equipped = this.self.slotList.filter(Boolean) as { id: string; rarity: number }[];
    if (equipped.length) {
      const group = document.createElement('div');
      group.className = 'invgroup';
      const head = document.createElement('h4');
      head.textContent = `${t('inv.equipped')} · ${equipped.length}`;
      const rows = document.createElement('div');
      rows.className = 'invrows';
      for (const s of equipped) {
        const cell = document.createElement('div');
        cell.className = 'invcell';
        cell.style.background = RARITY_COLORS[s.rarity] ?? '#8a8f95';
        const cv = document.createElement('canvas');
        cv.width = 32;
        cv.height = 32;
        drawPetalIcon(cv.getContext('2d')!, s.id, 16, 16, 12, s.rarity);
        const pname = document.createElement('span');
        pname.className = 'pname';
        pname.textContent = petalName(s.id);
        const prar = document.createElement('span');
        prar.className = 'prar';
        prar.textContent = t('inv.equipped');
        cell.append(cv, pname, prar);
        rows.appendChild(cell);
      }
      group.append(head, rows);
      grid.appendChild(group);
    }
    if (!rarities.length && !equipped.length) {
      const empty = document.createElement('div');
      empty.className = 'fhint';
      empty.textContent = t('inv.empty');
      grid.appendChild(empty);
    }
    const cnt = document.getElementById('invcount');
    if (cnt) cnt.textContent = t('inv.count', { n: this.self.inv.length });
    grid.scrollTop = scrollTop;
  }

  private equipById(id: string, rarity: number): void {
    const it = this.self?.inv.find((x) => x.id === id && x.rarity === rarity);
    if (!it || !this.self) return;
    let target = this.self.slotList.findIndex((x, i) => !x && i < this.self!.slots);
    if (target < 0) target = 0;
    this.cb.onEquip(it.uid, target);
  }

  private refreshTalents(): void {
    const nodesEl = document.getElementById('talentnodes');
    if (!nodesEl) return;
    nodesEl.innerHTML = '';
    // 8 个天赋节点全部布局(树状四层);坐标与 #talentlinks 的 viewBox 420x400 对应
    const pos: Record<string, [number, number]> = {
      speed: [210, 40],
      magnet: [92, 132], heal: [328, 132],
      hp: [62, 244], dmg: [210, 244], slots: [358, 244],
      rotation: [136, 356], luck: [284, 356],
    };
    const links: [string, string][] = [
      ['speed', 'magnet'], ['speed', 'heal'], ['magnet', 'heal'],
      ['magnet', 'hp'], ['heal', 'slots'], ['heal', 'dmg'],
      ['hp', 'dmg'], ['dmg', 'slots'], ['hp', 'rotation'],
      ['dmg', 'luck'], ['slots', 'luck'],
    ];
    const svg = document.getElementById('talentlinks');
    if (svg) {
      svg.innerHTML = '';
      for (const [a, b] of links) {
        const line = document.createElementNS('http://www.w3.org/2000/svg', 'line');
        line.setAttribute('x1', String(pos[a][0]));
        line.setAttribute('y1', String(pos[a][1]));
        line.setAttribute('x2', String(pos[b][0]));
        line.setAttribute('y2', String(pos[b][1]));
        line.setAttribute('stroke', '#7d2b2b');
        line.setAttribute('stroke-width', '5');
        line.setAttribute('stroke-linecap', 'round');
        svg.appendChild(line);
      }
    }
    for (const def of TALENTS) {
      const lv = this.talents[def.id] ?? 0;
      const cost = def.baseCost + lv;
      const maxed = lv >= def.max;
      const node = document.createElement('div');
      node.className = `tnode${maxed ? ' maxed' : ''}${!maxed && this.tp < cost ? ' poor' : ''}`;
      node.style.left = `${pos[def.id][0]}px`;
      node.style.top = `${pos[def.id][1]}px`;
      const cv = document.createElement('canvas');
      cv.width = 54;
      cv.height = 54;
      drawTalentBadge(cv.getContext('2d')!, def.id, 27, 27, 24);
      const name = document.createElement('span');
      name.className = 'tl';
      const talentName = t(`talent.${def.id}`);
      name.textContent = `${talentName} ${lv}/${def.max}`;
      const cst = document.createElement('span');
      cst.className = 'tc';
      cst.textContent = maxed ? t('talent.full') : t('talent.cost', { n: cost });
      node.append(cv, name, cst);
      node.title = t(`talent.desc.${def.id}`);
      node.addEventListener('click', () => {
        const cur = this.talents[def.id] ?? 0;
        const price = def.baseCost + cur;
        if (cur >= def.max || this.tp < price) return;
        this.talents[def.id] = cur + 1;
        this.tp -= price;
        this.saveTalents();
        this.refreshTalents();
        this.cb.onTalents(this.talents);
        this.toast(t('talent.up', { name: talentName, lv: cur + 1 }));
      });
      nodesEl.appendChild(node);
    }
    const tpEl = document.getElementById('tpnum');
    if (tpEl) tpEl.textContent = String(this.tp);
  }

  /** 重置天赋:返还全部已投入点数 */
  private resetTalents(): void {
    let refund = 0;
    for (const t of TALENTS) {
      const lv = this.talents[t.id] ?? 0;
      for (let k = 0; k < lv; k++) refund += t.baseCost + k;
    }
    this.talents = {};
    this.tp += refund;
    this.saveTalents();
    this.refreshTalents();
    this.cb.onTalents(this.talents);
    this.toast(t('talent.resetOk', { n: refund }));
  }

  private buildBestiary(): void {
    const list = document.getElementById('bestlist');
    if (!list) return;
    list.innerHTML = '';
    MOBS.forEach((m, i) => {
      const row = document.createElement('div');
      row.className = 'brow';
      const cv = document.createElement('canvas');
      cv.width = 30;
      cv.height = 30;
      drawMob(cv.getContext('2d')!, i, 15, 15, 10, -Math.PI / 2, 0, 0, 1, 0);
      const nm = document.createElement('span');
      nm.className = 'bn';
      nm.textContent = localizedName(m.name, m.en);
      const st = document.createElement('span');
      st.className = 'bs';
      const behavior = m.behavior
        ? t(`best.behavior.${m.behavior}`)
        : '—';
      st.innerHTML = `${t('best.hp')} <b>${m.hp}</b> · ${t('best.dmg')} <b>${m.dmg}</b> · ${t('best.xp')} <b>${m.xp}</b> · ${behavior}`;
      row.append(cv, nm, st);
      list.appendChild(row);
    });
    const c = document.getElementById('bestcount');
    if (c) c.textContent = t('best.count', { n: MOBS.length });
  }

  /** 升级时闪一下经验条 */
  flashLevel(): void {
    const w = document.querySelector('.xpwrap') as HTMLElement | null;
    if (!w) return;
    w.classList.remove('levelup');
    void w.offsetWidth;
    w.classList.add('levelup');
  }
}
