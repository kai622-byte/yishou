// Apple Music：用 Apple 的 MusicKit on the Web（v3）在这个页面里直接放歌。接口和 spotify.js / mock.js 相同。
// 和 Spotify 不一样的地方：播放器就在页面里（local = true）。没有"别的设备"，问状态不花网络；
// 但浏览器只在手指点击的当下允许出声，页面也得开着、屏幕亮着。
// 文档：https://js-cdn.music.apple.com/musickit/v3/docs/

export const MUSICKIT_SRC = 'https://js-cdn.music.apple.com/musickit/v3/musickit.js';

const PREVIEW_MAX_MS = 31000; // 没登录、没订阅或者浏览器放不了完整版时，MusicKit 只给 30 秒试听
const PREVIEW_MIN_FULL_MS = 45000; // 整首歌至少这么长，才能凭"只有 30 秒"判断是试听
const START_GRACE_MS = 2500; // 说"开始播放"之后，这么久还没动静就算没放出来

// MusicKit 的错误代码 -> 家长该怎么办的类别（controller.js 的 explain 认这些类别）
const KIND_OF = {
  USER_INTERACTION_REQUIRED: 'tap-to-play',
  UNAUTHORIZED_ERROR: 'apple-token',
  CONFIGURATION_ERROR: 'apple-token',
  ACCESS_DENIED: 'apple-signin',
  AUTHORIZATION_ERROR: 'apple-signin',
  TOKEN_EXPIRED: 'apple-signin',
  SUBSCRIPTION_ERROR: 'apple-subscription',
  DEVICE_LIMIT: 'apple-elsewhere',
  STREAM_UPSELL: 'apple-elsewhere',
  CONTENT_RESTRICTED: 'apple-content',
  CONTENT_UNAVAILABLE: 'apple-content',
  CONTENT_UNSUPPORTED: 'apple-content',
  CONTENT_EQUIVALENT: 'apple-content',
  GEO_BLOCK: 'apple-content',
  AGE_GATE: 'apple-content',
  NOT_FOUND: 'apple-content',
  MEDIA_KEY: 'apple-drm',
  MEDIA_LICENSE: 'apple-drm',
  MEDIA_SESSION: 'apple-drm',
  MEDIA_PLAYBACK: 'apple-drm',
  MEDIA_CERTIFICATE: 'apple-drm',
  MEDIA_DESCRIPTOR: 'apple-drm',
  UNSUPPORTED_ERROR: 'apple-drm',
  OUTPUT_RESTRICTED: 'apple-drm',
  WIDEVINE_CDM_EXPIRED: 'apple-drm',
  PLAYREADY_CBC_ENCRYPTION_ERROR: 'apple-drm',
  NETWORK_ERROR: 'network',
  SERVER_ERROR: 'network',
  SERVICE_UNAVAILABLE: 'network',
  BUFFER_STALLED_ERROR: 'network',
  QUOTA_EXCEEDED: 'quota',
};

// Apple Music API 的规矩：401 是开发者令牌不行，403 是用户的登录不行
const KIND_OF_STATUS = { 401: 'apple-token', 403: 'apple-signin', 404: 'apple-content', 429: 'quota', 500: 'network', 502: 'network', 503: 'network', 504: 'network' };
const STATUS_OF = { UNAUTHORIZED_ERROR: 401, ACCESS_DENIED: 403, NOT_FOUND: 404, QUOTA_EXCEEDED: 429 };

function coded(code, message, extra) {
  return Object.assign(new Error(message || code), { code, apple: true }, extra);
}

// MusicKit 抛出来的东西五花八门：MKError、原始的 Response、DOMException，取消登录时甚至是数字。
// 统一成带 code 的 Error；认不出来的归到 fallback。
export function appleError(e, fallback = 'apple-other') {
  if (e && e.apple) return e;
  const obj = e && typeof e === 'object' ? e : {};
  const mk = String(obj.errorCode || obj.reason || '');
  const status = Number(obj.status || (obj.data && obj.data.status) || STATUS_OF[mk] || 0) || 0;
  const name = String(obj.name || '');
  let kind = KIND_OF[mk] || KIND_OF_STATUS[status] || '';
  if (!kind && name === 'NotAllowedError') kind = 'tap-to-play';
  if (!kind && (name === 'TypeError' || e instanceof TypeError)) kind = 'network';
  if (!kind) kind = fallback;
  const text = String(obj.description || obj.message || obj.statusText || (typeof e === 'string' ? e : '') || '');
  const detail = [mk, status || '', text && text !== mk ? text : ''].filter(Boolean).join(' · ').slice(0, 180);
  return coded(kind, detail || kind, { status, mk });
}

// —— 开发者令牌（JWT）——
// 这里只是把它拆开看看（谁签的、什么时候过期、限定在哪个网址用），验签是 Apple 的事。

function b64urlJson(part) {
  const s = String(part || '').replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(s + '='.repeat((4 - (s.length % 4)) % 4));
  return JSON.parse(decodeURIComponent(Array.from(bin, (c) => `%${c.charCodeAt(0).toString(16).padStart(2, '0')}`).join('')));
}

// 返回 { kid, teamId, iat, exp, origins } ；不像一个 Apple 的开发者令牌就返回 null
export function tokenInfo(jwt) {
  const parts = String(jwt || '').trim().split('.');
  if (parts.length !== 3 || parts.some((p) => !/^[A-Za-z0-9_-]+$/.test(p))) return null;
  try {
    const head = b64urlJson(parts[0]);
    const body = b64urlJson(parts[1]);
    if (!head || head.alg !== 'ES256' || !head.kid || !body || !body.iss || typeof body.exp !== 'number') return null;
    const origin = body.origin;
    return {
      kid: String(head.kid),
      teamId: String(body.iss),
      iat: Number(body.iat) || 0,
      exp: body.exp,
      origins: Array.isArray(origin) ? origin.map(String) : origin ? [String(origin)] : [],
    };
  } catch {
    return null;
  }
}

// 这个令牌现在、在这个网址上能不能用：'ok' | 'bad'（不是令牌）| 'expired' | 'origin'（限定了别的网址）
export function tokenStatus(jwt, { now = Date.now(), origin = '' } = {}) {
  const info = tokenInfo(jwt);
  if (!info) return 'bad';
  if (info.exp * 1000 <= now) return 'expired';
  if (origin && info.origins.length && !info.origins.includes(origin)) return 'origin';
  return 'ok';
}

// —— 加载 MusicKit ——

let loading = null;

export function loadMusicKit({ doc = document, win = window, src = MUSICKIT_SRC, timeout = 25000 } = {}) {
  if (win.MusicKit) return Promise.resolve(win.MusicKit);
  if (!loading) {
    loading = new Promise((resolve, reject) => {
      const script = doc.createElement('script');
      const fail = () => {
        script.remove();
        reject(coded('apple-load'));
      };
      const timer = setTimeout(fail, timeout);
      // 文档要求等这个事件：脚本执行完不等于 MusicKit 准备好了
      doc.addEventListener(
        'musickitloaded',
        () => {
          clearTimeout(timer);
          if (win.MusicKit) resolve(win.MusicKit);
          else fail();
        },
        { once: true },
      );
      script.src = src;
      script.async = true;
      script.onerror = () => {
        clearTimeout(timer);
        fail();
      };
      doc.head.append(script);
    });
    loading.catch(() => {
      loading = null; // 失败了，下次可以重来
    });
  }
  return loading;
}

// 锁屏和控制中心上的"上一首 / 下一首 / 快进"按钮：MusicKit 会把它们接到切歌上。
// 在它加载之前先把这几个动作换成"什么都不做"，于是按了也没用。播放、暂停不动。
const SWALLOWED = new Set(['nexttrack', 'previoustrack', 'seekforward', 'seekbackward', 'seekto']);

export function guardMediaSession(nav = typeof navigator !== 'undefined' ? navigator : null) {
  const ms = nav && nav.mediaSession;
  if (!ms || typeof ms.setActionHandler !== 'function' || ms.yishouGuarded) return false;
  const original = ms.setActionHandler.bind(ms);
  const set = (action, handler) => {
    try {
      original(action, SWALLOWED.has(action) ? () => {} : handler);
    } catch {
      /* 这个浏览器不认识这个动作 */
    }
  };
  try {
    ms.setActionHandler = set;
    ms.yishouGuarded = true;
    for (const action of SWALLOWED) set(action, null);
    return true;
  } catch {
    return false;
  }
}

// 加载、配置，返回 { MusicKit, music }。userToken：上次登录时存下来的 Music User Token，
// 添加到主屏幕以后 MusicKit 自己的存储是空的，靠它把登录带过来。
export async function connect({ developerToken, userToken = null, MusicKit = null }) {
  if (!MusicKit) guardMediaSession();
  const MK = MusicKit || (await loadMusicKit());
  let music;
  try {
    // suppressErrorDialog：出错时 MusicKit 默认会在页面上弹一个自己的对话框（上面可能带着跳去别处的按钮）。
    // 小孩的画面上不能出现这种东西，出错由我们自己的"请爸爸妈妈来看一下"来说。
    music = (await MK.configure({ developerToken, app: { name: '一首一首', build: '2' }, suppressErrorDialog: true })) || MK.getInstance();
  } catch (e) {
    throw appleError(e, 'apple-token');
  }
  if (!music) throw coded('apple-load');
  if (userToken && !music.isAuthorized) {
    try {
      music.musicUserToken = userToken;
    } catch {
      /* 设不进去就当没登录，后面会请家长登录 */
    }
  }
  return { MusicKit: MK, music };
}

// —— 小工具 ——

export function artUrl(artwork, size = 300) {
  const url = artwork && typeof artwork.url === 'string' ? artwork.url : '';
  if (!/^https:\/\//i.test(url)) return '';
  return url.replace(/\{w\}/g, size).replace(/\{h\}/g, size).replace(/\{c\}/g, 'bb').replace(/\{f\}/g, 'jpg');
}

// MusicKit 一次调用里不能出现重复的编号：它内部按编号建表，重复的会互相覆盖，队列的顺序和长度就都不对了
// （读它的源码确认的，见 README）。所以把列表切成几段，每一段里没有重复的。
export function uniqueRuns(ids) {
  const runs = [];
  let run = [];
  let seen = new Set();
  for (const id of ids) {
    if (seen.has(id)) {
      runs.push(run);
      run = [];
      seen = new Set();
    }
    run.push(id);
    seen.add(id);
  }
  if (run.length) runs.push(run);
  return runs;
}

const uriOf = (id) => `apple:${id}`;
const idOfUri = (uri) => String(uri).replace(/^apple:/, '');

function attrsOf(item) {
  return (item && item.attributes) || {};
}

// 一首歌可能有好几个编号（资料库里的、目录里的、买的那一份），都记下来
function idsOf(item) {
  const a = attrsOf(item);
  const out = [];
  for (const pp of [a.playParams, item && item.playParams]) {
    if (pp) out.push(pp.id, pp.catalogId, pp.purchasedId);
  }
  if (item) out.push(item.id);
  return out.filter((x) => x != null && x !== '').map(String);
}

export class AppleMusic {
  // here：页面开在手机还是电脑上（只影响"声音在哪"的说法）
  // onChange：换歌了、播放状态变了；onProblem：放着放着出错了；onAuth：登录状态变了
  constructor({ MusicKit, music, here = 'mobile', sleep = null, onChange = null, onProblem = null, onAuth = null }) {
    this.MK = MusicKit;
    this.music = music;
    this.local = true;
    this.here = here;
    this.sleep = sleep || ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.onChange = onChange || (() => {});
    this.onProblem = onProblem || (() => {});
    this.onAuth = onAuth || (() => {});
    this.known = new Map(); // 各种编号 -> 我们歌单里的那一首
    this.previewFlagged = null;
    this.caught = null; // 最近一次被 MusicKit 自己吞掉的播放错误

    // 除了少数几种，play() 遇到的错误 MusicKit 都自己吞掉、只弹它的对话框（已经关了），不往外抛。
    // 它内部统一经过 _handlePlaybackError；在那里接一下，才知道具体是什么错（比如账号正在别的设备上放）。
    // 这是它的内部方法：哪天没有了，这里什么也不做，只是报错会笼统一些。
    const inner = music._handlePlaybackError;
    if (typeof inner === 'function') {
      music._handlePlaybackError = (e) => {
        try {
          this.caught = appleError(e);
          this.onProblem(this.caught);
        } catch {
          /* 记不下来就算了 */
        }
        return inner.call(music, e);
      };
    }

    const listen = (name, fn) => {
      try {
        music.addEventListener(name, fn);
      } catch {
        /* 没有这个事件就算了，反正还有定时去问 */
      }
    };
    listen('nowPlayingItemDidChange', () => this.onChange());
    listen('playbackStateDidChange', () => this.onChange());
    listen('mediaPlaybackError', (ev) => this.onProblem(appleError((ev && (ev.error || ev.detail)) || ev)));
    listen('authorizationStatusDidChange', () => this.onAuth());
    listen('userTokenDidChange', () => this.onAuth());
  }

  get device() {
    const desktop = this.here === 'desktop';
    return { id: 'this-page', name: desktop ? '这台电脑' : '这台手机', type: desktop ? 'Computer' : 'Smartphone', is_active: true, is_restricted: false };
  }

  get authorized() {
    return !!this.music.isAuthorized;
  }

  get userToken() {
    return this.music.musicUserToken || null;
  }

  // 必须直接在点击里调用：它要弹出 Apple 的登录窗口
  async authorize() {
    try {
      await this.music.authorize();
    } catch {
      /* 取消登录时它用一个数字来拒绝，不算出错 */
    }
    return this.authorized ? this.userToken : null;
  }

  async signOut() {
    try {
      await this.music.unauthorize();
    } catch {
      /* 本来就没登录 */
    }
  }

  // true / false；问不出来返回 null（不拿猜的结果吓人）
  async hasSubscription() {
    try {
      if (typeof this.music.hasMusicSubscription !== 'function') return null;
      const yes = await this.music.hasMusicSubscription();
      return typeof yes === 'boolean' ? yes : null;
    } catch {
      return null;
    }
  }

  async get(path, query) {
    try {
      const res = await this.music.api.music(path, query);
      return (res && res.data) || {};
    } catch (e) {
      throw appleError(e);
    }
  }

  // 资料库里的歌单（自己建的、从 Apple Music 加进来的都算）
  async playlists(max = 300) {
    const out = [];
    for (let offset = 0; offset < max; ) {
      const page = await this.get('/v1/me/library/playlists', { limit: 100, offset });
      const rows = page.data || [];
      for (const p of rows) {
        if (!p || !p.id) continue;
        const a = attrsOf(p);
        out.push({ id: p.id, name: a.name || '', count: null, img: artUrl(a.artwork, 160), owner: '' });
      }
      if (!page.next || !rows.length) break;
      offset += rows.length;
    }
    return out;
  }

  async playlistItems(id, max = 500) {
    const out = [];
    for (let offset = 0; offset < max; ) {
      let page;
      try {
        page = await this.get(`/v1/me/library/playlists/${encodeURIComponent(id)}/tracks`, { limit: 100, offset });
      } catch (e) {
        if (e.status === 404) break; // 空歌单：Apple 回的是 404
        throw e;
      }
      const rows = page.data || [];
      for (const row of rows) {
        const item = this.remember(row);
        if (item) out.push(item);
      }
      if (!page.next || !rows.length) break;
      offset += rows.length;
    }
    return out;
  }

  // 歌单里的一行 -> 我们用的精简结构；放不了的（没有 playParams）和 MV 不要
  remember(row) {
    const a = attrsOf(row);
    const pp = a.playParams;
    if (!row || !pp || !pp.id) return null;
    if (row.type && !/songs$/.test(row.type)) return null;
    const item = { uri: uriOf(pp.id), name: a.name || '', by: a.artistName || '', img: artUrl(a.artwork, 300), dur: a.durationInMillis || 0 };
    for (const key of idsOf(row)) this.known.set(key, item);
    return item;
  }

  // 页面重开以后，先拿上次存下来的歌单认歌（各种编号要等重新读过歌单才齐）
  recall(items) {
    for (const item of items || []) {
      const id = item && item.uri ? idOfUri(item.uri) : '';
      if (id && !this.known.has(id)) this.known.set(id, item);
    }
  }

  lookup(mediaItem) {
    for (const key of idsOf(mediaItem)) {
      const hit = this.known.get(key);
      if (hit) return hit;
    }
    return null;
  }

  async devices() {
    return [this.device];
  }

  active() {
    const S = this.MK.PlaybackStates || {};
    const st = this.music.playbackState;
    // 加载中、缓冲中也算"在放"：这时候当然不能让小孩点一首重新开始
    return [S.playing ?? 2, S.loading ?? 1, S.seeking ?? 6, S.waiting ?? 8, S.stalled ?? 9].includes(st);
  }

  // 拼成和 Spotify 的 GET /me/player 一样的形状，规则层不用知道是谁在放
  state() {
    const m = this.music;
    const item = m.nowPlayingItem;
    if (!item) return null;
    const a = attrsOf(item);
    const mine = this.lookup(item);
    const active = this.active();
    const full = a.durationInMillis || item.playbackDuration || (mine && mine.dur) || 0;
    const live = Math.round((Number(m.currentPlaybackDuration) || 0) * 1000);
    if (active && live > 0 && live <= PREVIEW_MAX_MS && full >= PREVIEW_MIN_FULL_MS) this.flagPreview(item);
    const img = (mine && mine.img) || artUrl(a.artwork, 300);
    return {
      is_playing: active,
      progress_ms: Math.max(0, Math.round((Number(m.currentPlaybackTime) || 0) * 1000)),
      item: {
        type: 'track',
        uri: mine ? mine.uri : uriOf(idsOf(item)[0] || 'unknown'),
        name: a.name || item.title || (mine && mine.name) || '',
        duration_ms: live > 0 ? live : full,
        artists: [{ name: a.artistName || item.artistName || (mine && mine.by) || '' }],
        album: { images: img ? [{ url: img, width: 300, height: 300 }] : [] },
      },
      device: { ...this.device, volume_percent: null },
    };
  }

  // 整首歌有好几分钟，放出来的却只有 30 秒：是试听。每首歌只报一次。
  flagPreview(item) {
    const key = idsOf(item)[0] || '';
    if (this.previewFlagged === key) return;
    this.previewFlagged = key;
    this.onProblem(coded('apple-preview'));
  }

  // 不随机、放完不自动接别的歌（Apple Music 的"自动播放"会在队列放完后接着放相似的歌）
  modes(loop) {
    const m = this.music;
    const MK = this.MK;
    const set = (key, value) => {
      try {
        m[key] = value;
      } catch {
        /* 有的版本不让设，尽力而为 */
      }
    };
    set('autoplayEnabled', false);
    set('shuffleMode', (MK.PlayerShuffleMode && MK.PlayerShuffleMode.off) ?? 0);
    const R = MK.PlayerRepeatMode || {};
    set('repeatMode', loop ? R.all ?? 2 : R.none ?? 0);
  }

  // iPhone 只让"手指点击的当下"碰过的播放器出声。MusicKit 的办法是趁点击先备好一批播放器（deferPlayback），
  // 它自己的 setQueue / playNext 开头也会这么做；这里再明确做一次，免得中间等网络把这一下错过了。
  bless() {
    try {
      if (typeof this.music.deferPlayback === 'function') this.music.deferPlayback();
    } catch {
      /* 没有这个方法就靠 MusicKit 自己 */
    }
  }

  // 排好整轮的队，然后开始放。从点击到这里之间没有别的等待（见 controller.js 的 start）。
  // 整轮先排完再出声：万一这一下没能出声，排好的队是完整的，再点一下直接放就行。
  async play({ uris, loop = false }) {
    this.bless();
    this.modes(loop);
    const [head = [], ...rest] = uniqueRuns(uris.map(idOfUri));
    try {
      await this.music.setQueue({ songs: head, startPlaying: false });
      for (const run of rest) await this.music.playLater({ songs: run }); // 有重复的歌：后面的几段接在队尾
    } catch (e) {
      throw appleError(e);
    }
    this.modes(loop);
    await this.resume();
  }

  async resume() {
    this.bless();
    this.caught = null;
    try {
      await this.music.play();
    } catch (e) {
      throw appleError(e); // 浏览器不让出声时是 USER_INTERACTION_REQUIRED -> tap-to-play
    }
    // 别的失败 play() 多半不报错。等一小会儿，确认真的动起来了；没动的话，有具体原因就说具体原因。
    for (let waited = 0; !this.active(); waited += 100) {
      if (waited >= START_GRACE_MS) throw this.caught || coded('apple-silent');
      await this.sleep(100);
    }
  }

  async pause() {
    try {
      await this.music.pause();
    } catch (e) {
      throw appleError(e);
    }
  }

  async next() {
    try {
      await this.music.skipToNextItem();
    } catch (e) {
      throw appleError(e);
    }
  }

  // 把曲目排到"当前这首"后面，顺序就是 uris 的顺序（唐诗、歌）。
  // playNext 每次都插在当前这首的紧后面，所以倒着插：先插歌，再插唐诗。
  // 歌插不进去才算失败；唐诗插不进去就不念了，点的歌照样是下一首。
  async enqueueNext(uris) {
    const ids = uris.map(idOfUri);
    const song = ids[ids.length - 1];
    try {
      await this.music.playNext({ song });
    } catch (e) {
      throw appleError(e);
    }
    for (const id of ids.slice(0, -1).reverse()) {
      try {
        await this.music.playNext({ song: id });
      } catch {
        break;
      }
    }
  }

  // Spotify 才需要的指令，这里没有对应的东西
  async shuffle() {}
  async repeat() {}
  async transfer() {}
}
