// 纯逻辑：不碰网络、不碰 DOM、不读时钟，全部可以在 node 里直接测。

export const PICK_GUARD_MS = 6000; // 一首歌只剩这么点时间就不再接受点歌：请求到 Spotify 时可能已经换歌了
export const IDLE_CONFIRM_MS = 12000; // 连续这么久没在播放才算"真的停了"，免得换歌的瞬间被当成空档
export const PICK_GRACE_MS = 20000; // 点的歌按预计早该放完却一直没见到，再等这么久就解锁
export const SETTLE_MS = 3000; // 发完指令后 Spotify 的状态要过一会儿才更新
export const MAX_PAIRS = 30; // 一次交给 Spotify 的"歌 + 唐诗"组数上限
export const MIN_PAIRS = 20; // 歌单很短时循环凑够这么多组，不依赖 Spotify 的循环播放
export const LAST_CUT_MS = 700; // 一轮的最后一首只剩这么点时间就收尾：提前一点停，免得下一首漏出声音

const norm = (s) => String(s || '').trim().toLowerCase();

export function pickImage(images, target = 300) {
  const list = (Array.isArray(images) ? images : []).filter((im) => im && im.url);
  if (!list.length) return '';
  let best = list[0];
  for (const im of list) {
    if (Math.abs((im.width || target) - target) < Math.abs((best.width || target) - target)) best = im;
  }
  return best.url;
}

// Spotify 的曲目或播客单集 -> 我们用的精简结构
export function normItem(it) {
  if (!it || typeof it !== 'object' || !it.uri) return null;
  const episode = it.type === 'episode';
  const by = episode
    ? (it.show && it.show.name) || ''
    : (it.artists || []).map((a) => a && a.name).filter(Boolean).join('、');
  return {
    uri: it.uri,
    name: it.name || '',
    by,
    img: pickImage(episode ? it.images : it.album && it.album.images),
    dur: it.duration_ms || 0,
  };
}

// 歌单里的一行。2026 年 2 月起曲目在 `item` 里，`track` 已弃用（有报告说它变成了布尔值），所以只在它是对象时才用。
export function rowItem(row) {
  if (!row || typeof row !== 'object') return null;
  const it =
    row.item && typeof row.item === 'object' ? row.item : row.track && typeof row.track === 'object' ? row.track : null;
  if (!it || row.is_local || it.is_local) return null;
  if (it.type && it.type !== 'track' && it.type !== 'episode') return null;
  if (it.is_playable === false) return null;
  if (!it.uri || String(it.uri).startsWith('spotify:local:')) return null;
  return normItem(it);
}

export function uniqueByUri(items) {
  const seen = new Set();
  return items.filter((it) => it && !seen.has(it.uri) && seen.add(it.uri));
}

// 同一首歌在不同地区可能换成另一个版本（URI 不同），用"歌名 + 第一位歌手"兜底认出来
export function sigOf(item) {
  const n = norm(item && item.name);
  return n ? `${n}|${norm(String((item && item.by) || '').split('、')[0])}` : '';
}

export function same(a, b) {
  if (!a || !b) return false;
  if (a.uri && a.uri === b.uri) return true;
  const s = sigOf(a);
  return !!s && s === sigOf(b);
}

export function makeSets(lib) {
  const songs = (lib && lib.songs) || [];
  const poems = (lib && lib.poems) || [];
  return {
    songs: new Set(songs.map((s) => s.uri)),
    poems: new Set(poems.map((p) => p.uri)),
    songSigs: new Set(songs.map(sigOf).filter(Boolean)),
    poemSigs: new Set(poems.map(sigOf).filter(Boolean)),
  };
}

export function classify(item, sets) {
  if (!item) return 'other';
  if (sets.poems.has(item.uri)) return 'poem';
  if (sets.songs.has(item.uri)) return 'song';
  const sig = sigOf(item);
  if (sig && sets.poemSigs.has(sig)) return 'poem';
  if (sig && sets.songSigs.has(sig)) return 'song';
  return 'other';
}

export function shuffled(arr, rng = Math.random) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

// 交给 Spotify 的播放列表：歌、唐诗、歌、唐诗……由 Spotify 自己按顺序放，
// 所以就算手机锁屏、这个页面睡着了，顺序也不会乱。
export function buildList(songs, poems, opts = {}) {
  const { first = null, rng = Math.random, maxPairs = MAX_PAIRS, minPairs = MIN_PAIRS, trailingPoem = true } = opts;
  if (!songs.length) return [];
  const want = Math.min(maxPairs, Math.max(songs.length, minPairs));
  const order = first
    ? [first, ...shuffled(songs.filter((s) => s.uri !== first.uri), rng)]
    : shuffled(songs, rng);
  while (order.length < want) {
    const round = shuffled(songs, rng);
    if (round.length > 1 && round[0].uri === order[order.length - 1].uri) round.push(round.shift());
    order.push(...round);
  }
  order.length = Math.min(order.length, want);

  const uris = [];
  let bag = [];
  let lastPoem = null;
  for (const s of order) {
    uris.push(s.uri);
    if (!poems.length) continue;
    if (!bag.length) {
      bag = shuffled(poems, rng);
      if (bag.length > 1 && bag[bag.length - 1].uri === lastPoem) bag.unshift(bag.pop());
    }
    const p = bag.pop();
    lastPoem = p.uri;
    uris.push(p.uri);
  }
  if (!trailingPoem && poems.length && uris.length > 1) uris.pop();
  return uris;
}

export function choosePoem(poems, avoidUri, rng = Math.random) {
  if (!poems.length) return null;
  const pool = poems.length > 1 ? poems.filter((p) => p.uri !== avoidUri) : poems;
  return pool[Math.floor(rng() * pool.length)];
}

// GET /me/player 的返回 -> 精简快照。204（没有活动设备）时 raw 为 null。
export function normPlayer(raw, now) {
  if (!raw || typeof raw !== 'object') return null;
  const item = normItem(raw.item);
  return {
    at: now,
    isPlaying: !!raw.is_playing,
    item,
    progressMs: raw.progress_ms || 0,
    durMs: item ? item.dur : 0,
    device: raw.device
      ? {
          id: raw.device.id || null,
          name: raw.device.name || '',
          type: raw.device.type || '',
          volume: typeof raw.device.volume_percent === 'number' ? raw.device.volume_percent : null,
        }
      : null,
  };
}

export function position(player, now) {
  if (!player) return 0;
  const p = player.isPlaying ? player.progressMs + (now - player.at) : player.progressMs;
  return Math.max(0, player.durMs ? Math.min(p, player.durMs) : p);
}

// 小孩点了 song：记下"已选"，并估计它什么时候开始、什么时候放完（页面睡着错过了也能按时间解锁）
export function makePick(song, poem, view, now) {
  const eta = now + view.remaining + (poem ? poem.dur || 60000 : 0);
  return {
    uri: song.uri,
    name: song.name,
    by: song.by,
    img: song.img,
    at: now,
    during: view.item.uri,
    poemUri: poem ? poem.uri : null,
    eta,
    until: eta + (song.dur || 240000),
  };
}

// 每次拿到新的播放状态后更新会话：点的歌开始放了就解锁，等等
export function applyPoll(session, player, sets, now) {
  if (!session || !session.active) return session;
  const s = { ...session };
  const live = !!(player && player.item && player.isPlaying);
  if (live) s.silentSince = null;
  else if (!s.pausedAt) s.silentSince = s.silentSince || now;

  if (s.pick && live) {
    const p = s.pick;
    // 点的正好是当前这首（想再听一遍）时，要等这一遍放完才算数
    const waitedOut = p.during !== p.uri || now >= p.eta - 4000;
    if (same(player.item, p) && waitedOut) {
      s.nowPicked = { uri: p.uri, name: p.name, by: p.by };
      s.pick = null;
    }
  }
  if (s.pick && !s.pausedAt && now > s.pick.until + PICK_GRACE_MS) s.pick = null;
  if (live && s.nowPicked && !same(player.item, s.nowPicked)) s.nowPicked = null;
  if (live && classify(player.item, sets) === 'poem') s.lastPoem = player.item.uri;

  // 数这一轮放到第几首歌。换了曲目，或者同一首从头再来，都算新的一首。
  if (live) {
    const pos = position(player, now);
    const t = s.track;
    if (!t || !same(player.item, t) || pos + 3000 < t.pos) {
      if (s.limit > 0 && (s.songs || 0) >= s.limit) s.over = true; // 最后一首已经放完，后面的不该再响
      else if (classify(player.item, sets) === 'song') s.songs = (s.songs || 0) + 1;
    }
    s.track = { uri: player.item.uri, name: player.item.name, by: player.item.by, pos };
  }
  return s;
}

// 当前该给小孩看什么、能不能点
//   song  我们的歌在放：到了可以点的时候、还没点过，就可以点一首当"下一首"
//   poem  唐诗在放：只能听
//   other 在放别的东西 / idle 真的停了：点一首直接开始
//   wait  状态还没稳定：什么都不能点（宁可多锁一会儿，也不给切歌的空子）
//   done  这一轮听够了：音乐盒休息，什么都点不动
// 会话里的两个家长设置：
//   window 一首歌只剩这么多毫秒时才可以点下一首（0 = 随时）。点得晚，等得就短。
//   limit  一轮听几首歌（0 = 不限）。最后一首不再接受点歌。
export function deriveView(session, player, sets, now) {
  if (!session || !session.active) return { kind: 'off' };
  const limit = session.limit || 0;
  const count = session.songs || 0;
  const round = limit > 0 ? { total: limit, at: Math.min(count, limit) } : null;
  const spent = limit > 0 && count >= limit;
  if (session.done) return { kind: 'done', item: null, pick: null, round };

  const pick = session.pick || null;
  const item = (player && player.item) || null;
  if (session.pausedAt) return { kind: 'paused', item, pick, round };
  if (now < (session.settleUntil || 0)) return { kind: 'wait', item, pick, round };

  const silentLong = !!session.silentSince && now - session.silentSince >= IDLE_CONFIRM_MS;
  if (!item) return silentLong ? { kind: 'idle', item: null, pick: null, round, canStart: !spent } : { kind: 'wait', item, pick, round };

  const dur = player.durMs || 0;
  const pos = position(player, now);
  const base = { item, pos, dur, remaining: Math.max(0, dur - pos), pick, round };
  if (!player.isPlaying) return silentLong ? { ...base, pick: null, kind: 'idle', canStart: !spent } : { ...base, kind: 'wait' };

  const cls = classify(item, sets);
  if (cls === 'poem') return { ...base, kind: 'poem' };
  if (cls === 'song') {
    const win = session.window || 0;
    const open = win <= 0 || base.remaining <= win;
    return {
      ...base,
      kind: 'song',
      last: spent,
      opensIn: spent || pick || open ? 0 : base.remaining - win,
      openAt: spent || win <= 0 ? 0 : Math.max(0, dur - win), // 唱到这个位置（毫秒）才可以点；0 = 从头就可以（画面上不用标）
      canPick: !pick && !spent && open && base.remaining > PICK_GUARD_MS,
      mine: same(item, session.nowPicked),
    };
  }
  // 正等着点的歌出场时不给重新开始，否则认不出歌的时候就成了切歌的后门
  return { ...base, kind: 'other', canStart: !pick && !spent };
}
