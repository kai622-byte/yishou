// 会话控制：把"小孩点了一首歌"翻译成对播放器的指令。
// api 可以是 Spotify（spotify.js）、Apple Music（apple.js）、自己的音频文件（files.js）或模拟的（mock.js），接口相同。
// api.local 为真表示播放器就在这个页面里（Apple Music、自己的文件）：问状态不花网络，也没有"别的设备"。
// api.stopAfterCurrent 存在表示播放器完全是我们自己的（自己的文件）：一轮的最后一首可以让它完整放完再停。

import {
  IDLE_CONFIRM_MS,
  LAST_CUT_MS,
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
const PASSING = new Set(['network', 'rate']); // 能问到状态了，这些提示就过时了
// 已经在响了，这些也过时了
const PLAYBACK = new Set(['tap-to-play', 'apple-silent', 'apple-content', 'apple-elsewhere', 'apple-drm', 'file-silent', 'file-stalled', 'file-broken', 'file-missing', 'file-storage']);

// shelf        摆几首歌给小孩选（0 = 歌单里全部）。少而固定，位置每天一样。
// pickWindow   一首歌只剩多少秒时才可以点下一首（0 = 随时）。点得晚，等得就短。
// sessionSongs 一轮听几首（0 = 不限）。
export const DEFAULT_CFG = {
  songs: null,
  poems: null,
  poemsOn: true,
  deviceId: null,
  deviceName: null,
  shelf: 4,
  pickWindow: 30,
  sessionSongs: 3,
};

// 把各种错误翻译成"家长该怎么办"的类别
export function explain(e) {
  const status = e && e.status;
  const text = `${(e && e.reason) || ''} ${(e && e.message) || ''}`;
  const code = e && e.code;
  if (code === 'no-device') return { kind: 'no-device' };
  if (code === 'choose-device') return { kind: 'choose-device', devices: e.devices || [] };
  if (code === 'device-missing') return { kind: 'device-missing', deviceName: e.deviceName || '', devices: e.devices || [] };
  if (code === 'empty') return { kind: 'empty' };
  if (code === 'relogin' || code === 'signed_out') return { kind: 'relogin' };
  if (code === 'network' || code === 'quota') return { kind: code };
  if (typeof code === 'string' && (code === 'tap-to-play' || code.startsWith('apple-') || code.startsWith('file-'))) return { kind: code, detail: text.trim() };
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
    // 播放器就在页面里时，页面一重开声音就没了：上次存下来的"正在放、已经点了下一首、暂停着"都不算数。
    // 直接回到"点一首歌开始"（这一轮已经听够的话，照样是音乐盒休息），不让小孩对着不会动的画面干等。
    if (api.local && this.session && this.session.active) {
      this.session = { ...this.session, pick: null, nowPicked: null, pausedAt: null, track: null, settleUntil: 0, silentSince: this.now() - IDLE_CONFIRM_MS };
    }
    this.sets = makeSets(this.lib);
    this.player = null;
    this.problem = null;
    this.busy = false;
    this.polling = null;
    this.primed = null; // 队列已经排好，只差一次带着手指点击的"播放"（浏览器不让页面自己出声）：{ first }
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
    this.primed = null;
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
    const key = (lib) => JSON.stringify([lib.songs, lib.poems].map((list) => list.map((it) => it.uri)));
    if (key({ songs, poems }) !== key(this.lib)) this.primed = null; // 歌单变了，排好的队不能用了
    this.lib = { songs, poems, at: this.now() };
    this.storage.set('lib', this.lib);
    this.sets = makeSets(this.lib);
    this.emit();
    return this.lib;
  }

  // 歌一首都没有了（自己的文件全删了）：上次存下来的歌单不能再用
  clearLibrary() {
    this.lib = { songs: [], poems: [] };
    this.storage.set('lib', this.lib);
    this.sets = makeSets(this.lib);
    this.primed = null;
    this.emit();
  }

  // 摆出来给小孩选的歌：歌单最前面的几首。自动往下放的也只在这几首里挑，看到的就是会放的。
  shelf() {
    const n = Number(this.cfg.shelf) || 0;
    return n > 0 ? this.lib.songs.slice(0, n) : this.lib.songs;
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
    if (this.api.local) return list[0];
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

  // 开始（或重新开始）一轮：播放我们排好的"歌、唐诗、歌、唐诗……"
  async start(first = null) {
    if (this.busy) return 'busy';
    this.busy = true;
    this.problem = null;
    const local = !!this.api.local;
    try {
      const songs = this.shelf();
      if (!songs.length) throw coded('empty');
      const poemsOn = !!this.cfg.poemsOn && this.lib.poems.length > 0;
      const limit = Math.max(0, Number(this.cfg.sessionSongs) || 0);
      // 播放器就在页面里时，从点击到"播放"之间不能先等别的：浏览器只认点击当下发出的播放
      const dev = local ? this.api.device : await this.resolveDevice();

      if (this.primed) {
        // 上一次排好了队却没能出声：这次是亲手点的，直接播放。先点的那首算数，不重新排队
        // （重新排队要先等网络，等完这一下点击就不作数了，又会放不出来）。
        try {
          await this.api.resume();
        } catch (e) {
          if (e.code !== 'tap-to-play') this.primed = null; // 排好的队不管用了，下次从头排
          throw e;
        }
      } else {
        // 限定首数的一轮：正好排这么多首，最后一首后面什么都不跟，放完自己停。
        // 不限首数：Spotify 那边多排几遍（不指望它的循环播放）；页面里的播放器排一遍就够，循环由它自己来，
        // 排得短，从点击到出声等得也短。
        const uris = buildList(
          songs,
          poemsOn ? this.lib.poems : [],
          limit ? { first, rng: this.rng, maxPairs: limit, minPairs: limit, trailingPoem: false } : { first, rng: this.rng, ...(local ? { minPairs: 1 } : {}) },
        );
        if (!local) {
          // 随机播放开着的话，交给 Spotify 的顺序会被打乱，先关掉（没有活动设备时会失败，忽略）
          await this.api.shuffle(false, dev.id).catch(() => {});
          await this.wait(250);
        }
        try {
          await this.api.play({ deviceId: dev.id, uris, loop: !limit });
        } catch (e) {
          if (e.code === 'tap-to-play') this.primed = { first: first ? first.uri : null };
          if (local || e.status !== 404) throw e;
          await this.api.transfer(dev.id, false);
          await this.wait(800);
          await this.api.play({ deviceId: dev.id, uris, loop: !limit });
        }
      }
      this.primed = null;

      const now = this.now();
      this.session = {
        active: true,
        startedAt: now,
        poemsOn,
        window: Math.max(0, Number(this.cfg.pickWindow) || 0) * 1000,
        limit,
        songs: 0,
        track: null,
        over: false,
        done: false,
        pick: null,
        nowPicked: null,
        pausedAt: null,
        silentSince: null,
        lastPoem: null,
        settleUntil: now + (local ? 600 : SETTLE_MS),
      };
      this.cfg = { ...this.cfg, deviceId: dev.id, deviceName: dev.name };
      this.storage.set('cfg', this.cfg);
      this.saveSession();
      this.emit();

      if (!local) {
        await this.wait(700);
        await this.api.shuffle(false).catch(() => {});
        await this.api.repeat(limit ? 'off' : 'context').catch(() => {});
        await this.wait(600);
      }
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
      const live = !!(this.player && this.player.item && this.player.isPlaying);
      if (this.problem && (PASSING.has(this.problem.kind) || (live && PLAYBACK.has(this.problem.kind)))) this.problem = null;
      // 这一轮听够了，几种收尾：
      //   最后一首快放完：提前一点停，免得后面排着的漏出声音
      //     （播放器是我们自己的话不用掐：告诉它"放完这首就停"，让歌完整放完，它说放完了就收尾）
      //   没赶上，后面的已经开始响了（over）：马上停
      //   最后一首自己放完、后面什么都没有：确认真的停了就算结束
      const s = this.session;
      const v = deriveView(s, this.player, this.sets, now);
      const spent = s.limit > 0 && (s.songs || 0) >= s.limit;
      const whole = typeof this.api.stopAfterCurrent === 'function';
      const lastSong = v.kind === 'song' && v.last;
      if (whole && lastSong && !s.done) this.api.stopAfterCurrent();
      const cut = !whole && lastSong && v.remaining <= LAST_CUT_MS;
      const ranOut = spent && (v.kind === 'idle' || (whole && !!raw && raw.ended === true));
      if (!s.done && (s.over || cut || ranOut)) {
        await this.finish();
      }
    } catch (e) {
      const p = explain(e);
      if (p.kind === 'rate') this.backoffUntil = this.now() + p.retryAfter * 1000;
      // 偶尔断一下网不打扰人；状态保持原样（原样就是锁着的）
      if (p.kind === 'network' && ++this.netFails < 3) return;
      this.problem = p;
    }
  }

  // 一轮结束：音乐盒休息。先记下"结束了"再去暂停，暂停失败也不会回到可以点的状态。
  async finish() {
    if (!this.session || this.session.done) return;
    this.session = { ...this.session, done: true, pick: null, nowPicked: null };
    this.saveSession();
    this.emit();
    await this.api.pause().catch(() => {});
  }

  // 多久之后再问一次播放器。Spotify 官方示例是 10 秒；一首歌快放完时提前到它结束后 1 秒多。
  nextPollDelay() {
    const now = this.now();
    if (this.api.local) {
      // 播放器就在页面里，问状态不花网络；换歌时它还会主动通知。最后一首要掐着点收尾。
      if (this.session && this.session.done) return 5000;
      const lv = this.view();
      if (lv.kind === 'song' && lv.last && typeof this.api.stopAfterCurrent !== 'function') return Math.min(1000, Math.max(40, lv.remaining - LAST_CUT_MS + 20));
      return 1000;
    }
    if (this.session && this.session.done) return 60000;
    if (this.problem && this.problem.kind === 'quota') return 60000;
    if (this.backoffUntil > now) return this.backoffUntil - now;
    const v = this.view();
    if (v.kind === 'wait') return 2500;
    // 一轮的最后一首：赶在它放完之前问，好及时收尾
    if (v.kind === 'song' && v.last) return Math.min(10000, Math.max(250, v.remaining - LAST_CUT_MS + 100));
    if (v.remaining != null && (v.kind === 'song' || v.kind === 'poem' || v.kind === 'other')) {
      return Math.min(10000, Math.max(2000, v.remaining + 1200));
    }
    return 10000;
  }

  // 小孩点了一首歌
  async tap(song) {
    // 趁手指还在屏幕上，让页面里的播放器把"可以出声"的资格领好（见 apple.js 的 bless）
    if (this.api.bless) this.api.bless();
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
        // 排在"当前这首"之后、列表剩下的部分之前，而且不能撤回。
        // 先唐诗后歌，于是：当前这首 → 唐诗 → 点的歌 → 列表里原本跟着的
        const uris = poem ? [poem.uri, song.uri] : [song.uri];
        if (this.api.enqueueNext) {
          await this.api.enqueueNext(uris);
        } else {
          for (let i = 0; i < uris.length; i++) {
            if (i) await this.wait(ENQUEUE_GAP_MS);
            await this.api.enqueue(uris[i]);
          }
        }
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

  // 点好的那首放不出来（文件坏了）：把"已选"撤掉，不让小孩白等一首歌的时间
  unpick(uri) {
    if (!this.session || !this.session.pick || this.session.pick.uri !== uri) return;
    this.session = { ...this.session, pick: null };
    this.saveSession();
    this.emit();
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
      settleUntil: now + (this.api.local ? 600 : SETTLE_MS),
      pick: pick ? { ...pick, eta: pick.eta + delta, until: pick.until + delta } : null,
    };
    this.problem = null;
    this.saveSession();
    this.emit();
    await this.wait(this.api.local ? 100 : 800);
    await this.poll();
    return 'resumed';
  }

  async skip() {
    const v = this.view();
    if (v.kind === 'song' && v.last) {
      await this.finish(); // 最后一首不听了：这一轮就到这里
      return 'skipped';
    }
    try {
      await this.api.next();
    } catch (e) {
      return this.fail(e);
    }
    this.session = { ...this.session, settleUntil: this.now() + (this.api.local ? 600 : SETTLE_MS) };
    this.saveSession();
    this.emit();
    await this.wait(this.api.local ? 100 : 800);
    await this.poll();
    return 'skipped';
  }

  async end() {
    if (this.session && this.session.active) await this.api.pause().catch(() => {});
    this.session = null;
    this.player = null;
    this.problem = null;
    this.primed = null;
    this.saveSession();
    this.emit();
  }
}
