// 假的 MusicKit：只模拟 apple.js 用到的那部分，行为照 Apple 的文档写。时间是虚拟的。
// 故意把"随机播放"和"自动播放"默认打开：apple.js 要是忘了关，测试会放出不该放的歌。
//
// 它替不了真的 MusicKit：真机上能不能出声、登录窗口能不能弹出来，这里测不到。

export const PlaybackStates = { none: 0, loading: 1, playing: 2, paused: 3, stopped: 4, ended: 5, seeking: 6, waiting: 8, stalled: 9, completed: 10 };
export const PlayerRepeatMode = { none: 0, one: 1, all: 2 };
export const PlayerShuffleMode = { off: 0, songs: 1 };

export function mkError(errorCode, message = errorCode) {
  return Object.assign(new Error(message), { errorCode, isMKError: true });
}

const SONGS = [
  ['小星星', 28],
  ['两只老虎', 24],
  ['小兔子乖乖', 30],
  ['数鸭子', 26],
  ['拔萝卜', 22],
  ['找朋友', 20],
  ['小燕子', 27],
  ['春天在哪里', 32],
  ['小毛驴', 25],
  ['蜗牛与黄鹂鸟', 29],
  ['丢手绢', 21],
  ['捉泥鳅', 31],
];
const POEMS = [
  ['静夜思', 9],
  ['春晓', 8],
  ['咏鹅', 7],
  ['登鹳雀楼', 9],
  ['悯农', 8],
];

// 资料库里的一首歌，形状照 Apple Music API 的 library-songs
export function libSong(id, name, artist, seconds, extra = {}) {
  return {
    id,
    type: 'library-songs',
    attributes: {
      name,
      artistName: artist,
      durationInMillis: seconds * 1000,
      artwork: { url: `https://is1-ssl.mzstatic.com/image/thumb/${id}/{w}x{h}bb.jpg`, width: 1200, height: 1200 },
      playParams: { id, kind: 'song', isLibrary: true, catalogId: `9${id.replace(/\D/g, '')}00` },
      ...extra,
    },
  };
}

export function demoLibrary() {
  return [
    { id: 'p.songs', name: '宝宝的歌', tracks: SONGS.map(([name, sec], i) => libSong(`i.s${i}`, name, '儿歌', sec)) },
    { id: 'p.poems', name: '唐诗', tracks: POEMS.map(([name, sec], i) => libSong(`i.p${i}`, name, '李白', sec)) },
    { id: 'p.empty', name: '空的', tracks: [] },
  ];
}

export class FakeMusic {
  constructor({ now = Date.now, playlists = demoLibrary(), pageSize = 100 } = {}) {
    this.now = now;
    this.playlists = playlists;
    this.pageSize = pageSize;
    this.byId = new Map(playlists.flatMap((p) => p.tracks).map((t) => [t.id, t]));
    this.listeners = new Map();

    this.items = [];
    this.position = -1;
    this.current = null; // 正在放（或暂停着）的那一首：{ item, startedAt, pausedPos }
    this.state = PlaybackStates.none;
    this.history = []; // 放过的每一首：{ id, startAt, endAt, natural }
    this.calls = { setQueue: 0, playNext: 0, playLater: 0, play: 0, api: [] };

    this.repeatMode = PlayerRepeatMode.none;
    this.shuffleMode = PlayerShuffleMode.songs;
    this.autoplayEnabled = true;

    // —— 测试用的开关 ——
    this.gesture = true; // false：浏览器不让出声（没有手指点击）
    this.silentFail = false; // true：play() 不报错，但也没放出来
    this.swallowed = null; // 设成一个错误：play() 遇到它，交给 _handlePlaybackError 以后照常返回（真的 MusicKit 就这样）
    this.blessed = 0; // deferPlayback 被调了几次
    this.handled = []; // _handlePlaybackError 收到过的错误
    this.previewOnly = false; // true：只放得出 30 秒试听
    this.apiError = null; // 设了就让每个 API 请求都这样失败
    this.failPlayNext = null; // (id) => 要抛的错误 | null
    this.authOutcome = 'ok'; // 'ok' | 'cancel'（用数字拒绝）| 'closed'（返回 undefined）
    this.subscribed = true;
    this.token = '';

    const self = this;
    this.api = { music: (path, query) => this.request(path, query || {}) };
    this.queue = {
      get items() {
        return self.items.slice();
      },
      get position() {
        return self.position;
      },
      get length() {
        return self.items.length;
      },
    };
  }

  // —— 事件 ——

  addEventListener(name, fn) {
    if (!this.listeners.has(name)) this.listeners.set(name, new Set());
    this.listeners.get(name).add(fn);
  }

  fire(name, payload = {}) {
    for (const fn of this.listeners.get(name) || []) fn(payload);
  }

  setState(state) {
    if (this.state === state) return;
    const oldState = this.state;
    this.state = state;
    this.fire('playbackStateDidChange', { oldState, state });
  }

  // —— 登录 ——

  get isAuthorized() {
    return !!this.token;
  }

  get musicUserToken() {
    return this.token;
  }

  set musicUserToken(value) {
    this.token = value || '';
    this.fire('userTokenDidChange', { userToken: this.token });
  }

  async authorize() {
    if (this.authOutcome === 'cancel') throw 0; // eslint-disable-line no-throw-literal
    if (this.authOutcome === 'closed') return undefined;
    this.musicUserToken = 'mut-from-apple';
    return this.token;
  }

  async unauthorize() {
    this.musicUserToken = '';
  }

  async hasMusicSubscription() {
    return this.isAuthorized && this.subscribed;
  }

  // —— API ——

  async request(path, query) {
    this.calls.api.push({ path, query });
    if (this.apiError) throw this.apiError;
    const page = (rows) => {
      const offset = Number(query.offset) || 0;
      const limit = Math.min(Number(query.limit) || 25, this.pageSize);
      const data = rows.slice(offset, offset + limit);
      const more = offset + limit < rows.length;
      return { data: { data, ...(more ? { next: `${path}?offset=${offset + limit}` } : {}), meta: { total: rows.length } } };
    };
    if (path === '/v1/me/library/playlists') {
      return page(this.playlists.map((p) => ({ id: p.id, type: 'library-playlists', attributes: { name: p.name, playParams: { id: p.id, kind: 'playlist', isLibrary: true }, artwork: p.artwork } })));
    }
    const m = path.match(/^\/v1\/me\/library\/playlists\/([^/]+)\/tracks$/);
    const list = m && this.playlists.find((p) => p.id === decodeURIComponent(m[1]));
    if (!list || !list.tracks.length) throw mkError('NOT_FOUND', 'No related resources found for tracks');
    return page(list.tracks);
  }

  // —— 播放 ——

  durOf(item) {
    return this.previewOnly ? 30000 : item.attributes.durationInMillis;
  }

  resolve(id) {
    const t = this.byId.get(id);
    if (!t) throw mkError('NOT_FOUND', `no such song ${id}`);
    return t;
  }

  // 真的 MusicKit 一次调用里碰到重复的编号会把队列弄乱（它按编号建表，后一个盖掉前一个）。
  // 这里干脆报错：apple.js 要是把重复的编号放进同一次调用，测试马上就红。
  load(ids) {
    if (new Set(ids).size !== ids.length) throw new Error(`fake MusicKit: 一次调用里有重复的编号 ${ids.join(',')}（真的 MusicKit 会把队列弄乱）`);
    return ids.map((id) => this.resolve(id));
  }

  begin(position, at) {
    this.position = position;
    this.current = { item: this.items[position], startedAt: at, pausedPos: 0 };
    this.fire('nowPlayingItemDidChange', { item: this.current.item });
  }

  advance() {
    while (this.current && this.state === PlaybackStates.playing) {
      const endAt = this.current.startedAt + this.durOf(this.current.item);
      if (this.now() < endAt) break;
      this.history.push({ id: this.current.item.id, startAt: this.current.startedAt, endAt, natural: true });
      this.step(endAt);
    }
  }

  step(at) {
    let next = this.position + 1;
    if (next >= this.items.length) {
      if (this.repeatMode === PlayerRepeatMode.all && this.items.length) next = 0;
      else if (this.autoplayEnabled) {
        // Apple Music 的"自动播放"：队列放完了，接着放它觉得相似的歌
        const n = this.items.filter((i) => i.id.startsWith('autoplay')).length;
        this.items.push(libSong(`autoplay.${n}`, `相似的歌 ${n}`, '别人', 200));
      } else {
        this.setState(PlaybackStates.completed);
        return;
      }
    }
    this.begin(next, at);
  }

  async setQueue({ songs = [], song = null }) {
    this.calls.setQueue += 1;
    this.advance();
    const items = this.load(song ? [song] : songs);
    if (this.current && this.state === PlaybackStates.playing) {
      this.history.push({ id: this.current.item.id, startAt: this.current.startedAt, endAt: this.now(), natural: false });
    }
    if (this.shuffleMode === PlayerShuffleMode.songs) items.reverse(); // 打乱顺序的替身：倒过来
    this.items = items;
    this.position = 0;
    this.current = null;
    this.setState(PlaybackStates.none);
    return this.queue;
  }

  async playNext({ song = null, songs = [] }) {
    this.calls.playNext += 1;
    this.advance();
    const ids = song ? [song] : songs;
    for (const id of ids) {
      const err = this.failPlayNext && this.failPlayNext(id);
      if (err) throw err;
    }
    this.items.splice(this.position + 1, 0, ...this.load(ids));
    this.fire('queueItemsDidChange', {});
  }

  // 接在队尾
  async playLater({ song = null, songs = [] }) {
    this.calls.playLater += 1;
    this.advance();
    this.items.push(...this.load(song ? [song] : songs));
    this.fire('queueItemsDidChange', {});
  }

  async play() {
    this.calls.play += 1;
    this.advance();
    if (!this.gesture) throw mkError('USER_INTERACTION_REQUIRED', 'Playback of media content requires user interaction first');
    if (this.swallowed) return void this._handlePlaybackError(this.swallowed);
    if (this.silentFail || !this.items.length) return;
    if (this.state === PlaybackStates.playing) return;
    if (!this.current || this.state === PlaybackStates.completed) {
      this.begin(this.state === PlaybackStates.completed ? 0 : this.position, this.now());
    } else {
      this.current.startedAt = this.now() - this.current.pausedPos;
    }
    this.setState(PlaybackStates.playing);
  }

  deferPlayback() {
    this.blessed += 1;
  }

  _handlePlaybackError(e) {
    this.handled.push(e);
  }

  async pause() {
    this.advance();
    if (this.current && this.state === PlaybackStates.playing) {
      this.current.pausedPos = this.now() - this.current.startedAt;
      this.setState(PlaybackStates.paused);
    }
  }

  async skipToNextItem() {
    this.advance();
    if (!this.current) return;
    if (this.state === PlaybackStates.playing) {
      this.history.push({ id: this.current.item.id, startAt: this.current.startedAt, endAt: this.now(), natural: false });
    }
    this.step(this.now());
  }

  get nowPlayingItem() {
    this.advance();
    return this.current ? this.current.item : null;
  }

  get playbackState() {
    this.advance();
    return this.state;
  }

  get isPlaying() {
    return this.playbackState === PlaybackStates.playing;
  }

  get currentPlaybackTime() {
    this.advance();
    if (!this.current) return 0;
    const ms = this.state === PlaybackStates.playing ? this.now() - this.current.startedAt : this.current.pausedPos;
    return ms / 1000;
  }

  get currentPlaybackDuration() {
    this.advance();
    return this.current ? this.durOf(this.current.item) / 1000 : 0;
  }
}

// MusicKit 全局对象的替身
export function fakeMusicKit(music) {
  const configured = [];
  return {
    PlaybackStates,
    PlayerRepeatMode,
    PlayerShuffleMode,
    configured,
    configure: async (config) => {
      configured.push(config);
      return music;
    },
    getInstance: () => music,
  };
}
