// 会话控制：把"小孩点了一首歌"翻译成对 Spotify 的指令。
// api 可以是真的 Spotify（spotify.js）也可以是模拟的（mock.js），接口相同。

import {
  SETTLE_MS,
  applyPoll,
  buildList,
  choosePoem,
  deriveView,
  makePick,
  makeSets,
  normPlayer,
  uniqueByUri,
} from './engine.js';

const ENQUEUE_GAP_MS = 450; // 唐诗和歌分两次入队，Spotify 不保证并发指令的顺序，隔一下
const DEFAULT_CFG = { songs: null, poems: null, poemsOn: true, deviceId: null, deviceName: null };

// 把各种错误翻译成"家长该怎么办"的类别
export function explain(e) {
  const status = e && e.status;
  const text = `${(e && e.reason) || ''} ${(e && e.message) || ''}`;
  if (e && e.code === 'no-device') return { kind: 'no-device' };
  if (e && e.code === 'choose-device') return { kind: 'choose-device', devices: e.devices || [] };
  if (e && e.code === 'device-missing') return { kind: 'device-missing', deviceName: e.deviceName || '', devices: e.devices || [] };
  if (e && e.code === 'empty') return { kind: 'empty' };
  if (e && (e.code === 'relogin' || e.code === 'signed_out')) return { kind: 'relogin' };
  if (status === 401) return { kind: 'relogin' };
  if (status === 403) {
    if (/not be registered|not registered/i.test(text)) return { kind: 'not-registered' };
    if (/premium/i.test(text)) return { kind: 'premium' };
    return { kind: 'forbidden', detail: text.trim() };
  }
  if (status === 404) return { kind: 'no-device' };
  if (status === 429) {
    return /QUOTA_EXCEEDED/i.test(text) ? { kind: 'quota' } : { kind: 'rate', retryAfter: Number(e.retryAfter) || 5 };
  }
  if (e instanceof TypeError || (e && e.name === 'TypeError')) return { kind: 'network' };
  return { kind: 'other', detail: text.trim() || String(e) };
}

function coded(code, extra) {
  return Object.assign(new Error(code), { code }, extra);
}

export class Controller {
  // here：这个页面开在什么上面（'mobile' | 'desktop'），用来判断唯一的那台设备是不是眼前这台；不给就不判断
  constructor({ api, storage, now = Date.now, rng = Math.random, wait, here = null }) {
    this.api = api;
    this.storage = storage;
    this.now = now;
    this.rng = rng;
    this.here = here;
    this.wait = wait || ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.cfg = { ...DEFAULT_CFG, ...(storage.get('cfg') || {}) };
    this.lib = storage.get('lib') || { songs: [], poems: [] };
    this.session = storage.get('session') || null;
    this.sets = makeSets(this.lib);
    this.player = null;
    this.problem = null;
    this.busy = false;
    this.polling = null;
    this.backoffUntil = 0;
    this.netFails = 0;
    this.listeners = new Set();
  }

  subscribe(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  emit() {
    for (const fn of this.listeners) fn();
  }

  view() {
    return deriveView(this.session, this.player, this.sets, this.now());
  }

  setConfig(patch) {
    this.cfg = { ...this.cfg, ...patch };
    this.storage.set('cfg', this.cfg);
    this.emit();
  }

  saveSession() {
    if (this.session) this.storage.set('session', this.session);
    else this.storage.del('session');
  }

  fail(e) {
    this.problem = explain(e);
    this.emit();
    return 'problem';
  }

  clearProblem() {
    this.problem = null;
    this.emit();
  }

  // 读歌单。歌单里同时出现在"唐诗"里的曲目只算唐诗，否则交替顺序会乱。
  async loadLibrary() {
    if (!this.cfg.songs) throw coded('empty');
    const [songRows, poemRows] = await Promise.all([
      this.api.playlistItems(this.cfg.songs.id),
      this.cfg.poems ? this.api.playlistItems(this.cfg.poems.id) : [],
    ]);
    const poems = uniqueByUri(poemRows);
    const poemUris = new Set(poems.map((p) => p.uri));
    const songs = uniqueByUri(songRows).filter((s) => !poemUris.has(s.uri));
    if (!songs.length) throw coded('empty');
    this.lib = { songs, poems, at: this.now() };
    this.storage.set('lib', this.lib);
    this.sets = makeSets(this.lib);
    this.emit();
    return this.lib;
  }

  async usableDevices() {
    return (await this.api.devices()).filter((d) => d && d.id && !d.is_restricted);
  }

  // 页面上显示在放、声音却从别的设备出来，是最让人摸不着头脑的事，所以这里宁可多问一句：
  // - 记住过设备：只用那一台（ID 会变，所以也认名字）。它不在线就报出来，绝不悄悄换一台。
  // - 还没记住：只有一台、而且看起来就是眼前这台，才直接用；否则让家长选。
  async resolveDevice() {
    const list = await this.usableDevices();
    if (!list.length) throw coded('no-device');
    const { deviceId, deviceName } = this.cfg;
    if (deviceId || deviceName) {
      const found = list.find((d) => d.id === deviceId) || (deviceName && list.find((d) => d.name === deviceName));
      if (found) return found;
      throw coded('device-missing', { deviceName: deviceName || '', devices: list });
    }
    if (list.length === 1 && this.looksLikeHere(list[0])) return list[0];
    throw coded('choose-device', { devices: list });
  }

  looksLikeHere(device) {
    if (!this.here) return true;
    const type = String(device.type || '').toLowerCase();
    return this.here === 'mobile' ? type === 'smartphone' || type === 'tablet' : type === 'computer';
  }

  // 开始（或重新开始）播放我们排好的"歌、唐诗、歌、唐诗……"
  async start(first = null) {
    if (this.busy) return 'busy';
    this.busy = true;
    this.problem = null;
    try {
      if (!this.lib.songs.length) throw coded('empty');
      const dev = await this.resolveDevice();
      const poemsOn = !!this.cfg.poemsOn && this.lib.poems.length > 0;
      const uris = buildList(this.lib.songs, poemsOn ? this.lib.poems : [], { first, rng: this.rng });

      // 随机播放开着的话，交给 Spotify 的顺序会被打乱，先关掉（没有活动设备时会失败，忽略）
      await this.api.shuffle(false, dev.id).catch(() => {});
      await this.wait(250);
      try {
        await this.api.play({ deviceId: dev.id, uris });
      } catch (e) {
        if (e.status !== 404) throw e;
        await this.api.transfer(dev.id, false);
        await this.wait(800);
        await this.api.play({ deviceId: dev.id, uris });
      }

      const now = this.now();
      this.session = {
        active: true,
        startedAt: now,
        poemsOn,
        pick: null,
        nowPicked: null,
        pausedAt: null,
        silentSince: null,
        lastPoem: null,
        settleUntil: now + SETTLE_MS,
      };
      this.cfg = { ...this.cfg, deviceId: dev.id, deviceName: dev.name };
      this.storage.set('cfg', this.cfg);
      this.saveSession();
      this.emit();

      await this.wait(700);
      await this.api.shuffle(false).catch(() => {});
      await this.api.repeat('context').catch(() => {});
      await this.wait(600);
      await this.poll();
      return 'started';
    } catch (e) {
      return this.fail(e);
    } finally {
      this.busy = false;
      this.emit();
    }
  }

  // 同时只发一个状态请求；后来的调用者等同一个结果
  poll() {
    if (!this.session || !this.session.active) return Promise.resolve();
    if (!this.polling) {
      this.polling = this.pollOnce().finally(() => {
        this.polling = null;
        this.emit();
      });
    }
    return this.polling;
  }

  async pollOnce() {
    try {
      const raw = await this.api.state();
      const now = this.now();
      this.player = normPlayer(raw, now);
      this.session = applyPoll(this.session, this.player, this.sets, now);
      this.saveSession();
      this.netFails = 0;
      if (this.problem && (this.problem.kind === 'network' || this.problem.kind === 'rate')) this.problem = null;
    } catch (e) {
      const p = explain(e);
      if (p.kind === 'rate') this.backoffUntil = this.now() + p.retryAfter * 1000;
      // 偶尔断一下网不打扰人；状态保持原样（原样就是锁着的）
      if (p.kind === 'network' && ++this.netFails < 3) return;
      this.problem = p;
    }
  }

  // 多久之后再问一次 Spotify。官方示例是 10 秒；一首歌快放完时提前到它结束后 1 秒多。
  nextPollDelay() {
    const now = this.now();
    if (this.problem && this.problem.kind === 'quota') return 60000;
    if (this.backoffUntil > now) return this.backoffUntil - now;
    const v = this.view();
    if (v.kind === 'wait') return 2500;
    if (v.remaining != null && (v.kind === 'song' || v.kind === 'poem' || v.kind === 'other')) {
      return Math.min(10000, Math.max(2000, v.remaining + 1200));
    }
    return 10000;
  }

  // 小孩点了一首歌
  async tap(song) {
    if (this.busy) return 'busy';
    const v = this.view();
    if (v.canPick) return this.pick(song);
    if (v.canStart) return this.start(song);
    return 'locked';
  }

  async pick(song) {
    this.busy = true;
    try {
      await this.poll(); // 手上的状态可能是好几秒前的，先确认当前这首还在放
      const v = this.view();
      if (!v.canPick) return 'locked';
      const poem =
        this.session.poemsOn && this.lib.poems.length
          ? choosePoem(this.lib.poems, this.session.lastPoem, this.rng)
          : null;
      this.session = { ...this.session, pick: makePick(song, poem, v, this.now()) };
      this.saveSession();
      this.emit();
      try {
        // Spotify 的队列排在"当前这首"之后、播放列表剩下的部分之前，而且不能撤回。
        // 先唐诗后歌，于是：当前这首 → 唐诗 → 点的歌 → （列表里原本跟着的）唐诗 → 列表下一首
        if (poem) {
          await this.api.enqueue(poem.uri);
          await this.wait(ENQUEUE_GAP_MS);
        }
        await this.api.enqueue(song.uri);
      } catch (e) {
        this.session = { ...this.session, pick: null };
        this.saveSession();
        return this.fail(e);
      }
      return 'picked';
    } finally {
      this.busy = false;
      this.emit();
    }
  }

  // —— 以下是家长面板里的操作 ——

  async pause() {
    try {
      await this.api.pause();
    } catch (e) {
      if (e.status !== 403) return this.fail(e); // 403 多半是本来就停着
    }
    this.session = { ...this.session, pausedAt: this.now() };
    this.saveSession();
    this.emit();
    return 'paused';
  }

  async resume() {
    try {
      await this.api.resume();
    } catch (e) {
      if (e.status !== 403) return this.fail(e);
    }
    const now = this.now();
    const delta = now - (this.session.pausedAt || now);
    const pick = this.session.pick;
    this.session = {
      ...this.session,
      pausedAt: null,
      silentSince: null,
      settleUntil: now + SETTLE_MS,
      pick: pick ? { ...pick, eta: pick.eta + delta, until: pick.until + delta } : null,
    };
    this.problem = null;
    this.saveSession();
    this.emit();
    await this.wait(800);
    await this.poll();
    return 'resumed';
  }

  async skip() {
    try {
      await this.api.next();
    } catch (e) {
      return this.fail(e);
    }
    this.session = { ...this.session, settleUntil: this.now() + SETTLE_MS };
    this.saveSession();
    this.emit();
    await this.wait(800);
    await this.poll();
    return 'skipped';
  }

  async end() {
    if (this.session && this.session.active) await this.api.pause().catch(() => {});
    this.session = null;
    this.player = null;
    this.problem = null;
    this.saveSession();
    this.emit();
  }
}
