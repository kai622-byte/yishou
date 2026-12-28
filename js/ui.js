// 界面。来自 Spotify 的文字一律用 textContent 放进页面，不拼 HTML。

export function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'text') el.textContent = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  for (const kid of kids.flat(Infinity)) {
    if (kid != null && kid !== false) el.append(kid);
  }
  return el;
}

export function mount(el) {
  closeOverlay();
  document.getElementById('app').replaceChildren(el);
}

let overlayEl = null;

export function closeOverlay() {
  if (overlayEl) overlayEl.remove();
  overlayEl = null;
}

export function overlay(card) {
  closeOverlay();
  overlayEl = h('div', { class: 'sheet', onclick: (e) => e.target === overlayEl && closeOverlay() }, card);
  document.body.append(overlayEl);
}

const page = (...kids) => h('main', { class: 'page' }, ...kids);

function brand(sub) {
  return h(
    'header',
    { class: 'brand' },
    h('img', { class: 'brand-icon', src: 'icons/icon-180.png', alt: '' }),
    h('div', null, h('h1', { text: '一首一首' }), sub && h('p', { class: 'muted', text: sub })),
  );
}

// —— 出了问题时给家长看的话 ——

const PROBLEMS = {
  'no-device': {
    title: '找不到正在运行的 Spotify',
    body: 'Spotify 在后台停久了会睡着，遥控不到。先退出引导式访问（连按三下侧边按钮），打开 Spotify 随便放一首歌，再回到这里。',
  },
  'choose-device': {
    title: '声音从哪台设备出来？',
    body: '选一台，以后都用它。要用的那台不在里面？先打开它上面的 Spotify 随便放一首歌，再点“再找一次”。',
  },
  'device-missing': {
    title: (p) => `找不到“${p.deviceName || '上次那台设备'}”上的 Spotify`,
    body: 'Spotify 在后台停久了会睡着，遥控不到。打开它随便放一首歌，再点“再试一次”。',
  },
  premium: { title: '需要 Spotify Premium', body: '遥控播放只对 Premium 账号开放。' },
  'not-registered': {
    title: '这个 Spotify 账号不在白名单里',
    body: '到 developer.spotify.com/dashboard 打开你的 app，在 User Management 里加上这个账号。邮箱要和 Spotify 账号的邮箱一字不差。',
  },
  relogin: { title: '需要重新连接 Spotify', body: 'Spotify 的登录最长保留 6 个月，到期要重新连一次。' },
  forbidden: { title: 'Spotify 拒绝了这个操作', body: '可能是这台设备不接受遥控。' },
  rate: { title: '请求太频繁', body: '稍等一会儿会自动恢复。' },
  quota: { title: '今天的请求次数用完了', body: 'Spotify 对个人开发者有总量限制，过一阵再试。' },
  network: { title: '网络不通', body: '检查一下手机的网络。' },
  empty: { title: '歌单里没有能放的歌', body: '换一个歌单，或者先在 Spotify 里往歌单加几首歌。' },
  other: { title: '出了点问题', body: '' },
};

const DEVICE_KINDS = {
  computer: '电脑',
  smartphone: '手机',
  tablet: '平板',
  speaker: '音箱',
  tv: '电视',
  avr: '功放',
  stb: '机顶盒',
  audiodongle: '音频棒',
  gameconsole: '游戏机',
  castvideo: '投屏设备',
  castaudio: '投放音箱',
  automobile: '车机',
};

export function deviceLabel(d) {
  const kind = DEVICE_KINDS[String(d.type || '').toLowerCase()] || '设备';
  return `${d.name || '没有名字'}（${kind}）${d.is_active ? ' · 正在用' : ''}`;
}

function problemCopy(problem) {
  const copy = PROBLEMS[problem.kind] || PROBLEMS.other;
  return {
    title: typeof copy.title === 'function' ? copy.title(problem) : copy.title,
    body: [copy.body, problem.detail].filter(Boolean).join(' '),
  };
}

export function problemBox(problem, actions) {
  if (!problem) return null;
  const copy = problemCopy(problem);
  const openSpotify = () => h('a', { class: 'btn', href: 'spotify:', text: '打开 Spotify' });
  const deviceButtons = (prefix) =>
    (problem.devices || []).map((d) => h('button', { class: 'btn', type: 'button', onclick: () => actions.chooseDevice(d), text: prefix + deviceLabel(d) }));
  const buttons = [];
  const more = [];
  if (problem.kind === 'choose-device') {
    buttons.push(...deviceButtons(''), openSpotify(), h('button', { class: 'btn', type: 'button', onclick: actions.retry, text: '再找一次' }));
  } else if (problem.kind === 'device-missing') {
    buttons.push(openSpotify(), h('button', { class: 'btn primary', type: 'button', onclick: actions.retry, text: '再试一次' }));
    // 别的设备在线也不自动换过去：声音从哪里出来，得家长说了算
    if ((problem.devices || []).length) more.push(h('p', { class: 'muted small', text: '或者换一台设备出声：' }), h('div', { class: 'row' }, deviceButtons('改用 ')));
  } else if (problem.kind === 'relogin') {
    buttons.push(h('button', { class: 'btn primary', type: 'button', onclick: actions.relogin, text: '重新连接' }));
  } else {
    if (problem.kind === 'no-device') buttons.push(openSpotify());
    buttons.push(h('button', { class: 'btn primary', type: 'button', onclick: actions.retry, text: '再试一次' }));
  }
  return h('div', { class: 'card warn' }, h('strong', { text: copy.title }), h('p', { text: copy.body }), h('div', { class: 'row' }, buttons), more);
}

// —— 家长：连接 Spotify ——

const ID_RE = /^[0-9a-f]{32}$/i;

function copier(value, label) {
  const b = h('button', {
    class: 'btn small',
    type: 'button',
    text: label,
    onclick: async () => {
      try {
        await navigator.clipboard.writeText(value);
        b.textContent = '已复制';
      } catch {
        b.textContent = '长按上面的地址复制';
      }
    },
  });
  return b;
}

// 不在 Safari 里（比如从微信里点开）：这里装不到主屏幕，先请对方换到 Safari
function notSafariCard(text, url) {
  return h('div', { class: 'card warn' }, h('strong', { text: '先换到 Safari 里打开' }), h('p', { text }), h('code', { class: 'uri', text: url }), h('div', { class: 'row' }, copier(url, '复制网址')));
}

export function connectScreen({ clientId, simple, redirect, notice, notSafari, prepare, begin, demoHref }) {
  const input = h('input', {
    class: 'field',
    type: 'text',
    autocapitalize: 'off',
    autocorrect: 'off',
    spellcheck: 'false',
    placeholder: 'Client ID（32 位字母和数字）',
    value: clientId || '',
  });
  const hint = h('p', { class: 'muted small' });
  const btn = h('button', { class: 'btn primary wide', type: 'button', disabled: true, text: '连接 Spotify' });
  let ready = null;

  async function refresh() {
    const id = input.value.trim();
    ready = null;
    btn.disabled = true;
    hint.textContent = id && !ID_RE.test(id) ? 'Client ID 是 32 位的字母和数字。' : '';
    if (!ID_RE.test(id)) return;
    try {
      const prepared = await prepare(id);
      if (input.value.trim() !== id) return;
      ready = prepared;
      btn.disabled = false;
    } catch {
      hint.textContent = '这个页面必须用 https 打开才能登录。';
    }
  }
  input.addEventListener('input', refresh);
  btn.addEventListener('click', () => {
    if (ready && !begin(ready)) hint.textContent = '浏览器不让保存数据（是不是开了无痕模式？），没法登录。';
  });
  refresh();

  const out = (href, text) => h('a', { href, target: '_blank', rel: 'noopener', text });

  // 照着做就行的版本：不假设对方知道什么是 Client ID
  const steps = h(
    'ol',
    { class: 'steps' },
    h('li', null, 'Spotify 得是 Premium 会员，免费版不能遥控播放。还不是的话，先去', out('https://www.spotify.com/premium/', '升级 Premium'), '。'),
    h('li', null, '打开 ', out('https://developer.spotify.com/dashboard', 'developer.spotify.com/dashboard'), '，用同一个 Spotify 账号登录，点 ', h('b', { text: 'Create app' }), '。'),
    h(
      'li',
      null,
      'App name 和 App description 随便填，比如 yishou。',
      h('b', { text: 'Redirect URI' }),
      ' 那一格粘贴下面这个地址，一个字都不能差：',
      h('code', { class: 'uri', text: redirect }),
      copier(redirect, '复制这个地址'),
      h('div', null, '然后勾上同意条款的方框，点 ', h('b', { text: 'Save' }), '。（如果有一项问用哪种 API，勾 Web API。）'),
    ),
    h('li', null, '保存后页面上会有 ', h('b', { text: 'Client ID' }), '，是一串 32 位的字母和数字（没看到就点 Settings）。复制它，回到这个页面，粘贴到下面：'),
  );

  const card = simple
    ? h(
        'section',
        { class: 'card' },
        h('h2', { text: '连接 Spotify' }),
        h('p', { text: '点下面的按钮，用平时放歌的那个 Spotify 账号登录，然后点“同意”（Agree）。' }),
        h('p', { class: 'muted small', text: '需要 Spotify Premium 会员，免费版不能遥控播放。' }),
        btn,
        hint,
        h('details', { class: 'more' }, h('summary', { text: '换一个 Client ID' }), steps, input),
      )
    : h('section', { class: 'card' }, h('h2', { text: '连接 Spotify（只做一次）' }), steps, input, hint, btn);

  return page(
    brand('小孩点歌，听完这首才放下一首'),
    notSafari &&
      notSafariCard('你现在不是在 Safari 里（比如是从微信里点开的）。只有 Safari 能把这个页面“添加到主屏幕”。点右上角的 ··· 选“在 Safari 中打开”；或者复制下面的网址，到 Safari 里粘贴打开。', location.href),
    notice && h('div', { class: 'card warn' }, h('strong', { text: notice.title }), h('p', { text: notice.body })),
    card,
    h('p', { class: 'foot' }, h('a', { href: demoHref, text: '先看看演示（不用登录，没有声音）' })),
  );
}

// —— 家长：在 iPhone 的 Safari 里登录好了，提示装到主屏幕 ——

export function installScreen({ onUseHere, notSafari, url }) {
  return page(
    brand(),
    notSafari && notSafariCard('Spotify 是连上了，但这里不是 Safari，没法“添加到主屏幕”。请在 Safari 里打开下面的网址，在那边再连接一次。', url),
    h(
      'section',
      { class: 'card ok' },
      h('h2', { text: '✅ Spotify 已连接' }),
      h('p', { text: '最后一步：把它装到主屏幕。装成 app 以后，才能用“引导式访问”把手机锁在这个页面里。' }),
      h(
        'ol',
        { class: 'steps' },
        h('li', { text: '点 Safari 的“分享”按钮（方框加一个向上的箭头；没看到就先点 ···）' }),
        h('li', { text: '在弹出的菜单里往下找，选“添加到主屏幕”，再点“添加”' }),
        h('li', { text: '回到主屏幕，点开“一首一首”接着设置' }),
      ),
      h('p', { class: 'muted small', text: '登录信息会跟着带过去。装好以后就只用主屏幕上的那个图标。' }),
      h('p', { class: 'muted small', text: '如果你本来就是从主屏幕的图标进来的：点左上角的“完成”回去就行。' }),
    ),
    h('p', { class: 'foot' }, h('button', { class: 'link', type: 'button', onclick: onUseHere, text: '不装，直接在浏览器里用' })),
  );
}

// —— 家长：选歌单 ——

export function chooserScreen({ title, hint, load, toProblem, onPick, skipLabel, onSkip, onBack }) {
  const list = h('div', { class: 'plist' });
  let round = 0;
  // 刚在 Spotify 里建好歌单再回来时，点“重新读取”就行，不用重开页面
  function refresh() {
    const mine = ++round;
    const current = () => mine === round; // 连点两次时，只认最后一次的结果
    list.replaceChildren(h('p', { class: 'muted', text: '正在读取歌单…' }));
    load()
      .then((items) => current() && show(items))
      .catch((e) => {
        if (!current()) return;
        const copy = problemCopy(toProblem(e));
        list.replaceChildren(h('div', { class: 'card warn' }, h('strong', { text: copy.title }), h('p', { text: copy.body })));
      });
  }
  function show(items) {
    if (!items.length) {
      list.replaceChildren(h('p', { class: 'muted', text: '没有找到歌单。先在 Spotify 里建一个，再点上面的“重新读取”。' }));
      return;
    }
    list.replaceChildren(
      ...items.map((p) =>
        h(
          'button',
          { class: 'prow', type: 'button', onclick: () => onPick(p) },
          p.img ? h('img', { class: 'prow-img', src: p.img, alt: '', loading: 'lazy' }) : h('span', { class: 'prow-img blank', text: '♪' }),
          h(
            'span',
            { class: 'prow-txt' },
            h('strong', { text: p.name || '（没有名字）' }),
            h('span', { class: 'muted small', text: [p.count != null ? `${p.count} 首` : '', p.owner].filter(Boolean).join(' · ') }),
          ),
        ),
      ),
    );
  }
  refresh();

  return page(
    h(
      'header',
      { class: 'bar' },
      onBack ? h('button', { class: 'link', type: 'button', onclick: onBack, text: '‹ 返回' }) : h('span'),
      h('button', { class: 'link', type: 'button', onclick: refresh, text: '↻ 重新读取' }),
    ),
    h('h2', { class: 'big', text: title }),
    hint && h('p', { class: 'muted', text: hint }),
    skipLabel && h('button', { class: 'btn', type: 'button', onclick: onSkip, text: skipLabel }),
    list,
  );
}

// —— 家长：首页（开始之前） ——

export function homeScreen(p) {
  const { cfg, lib, demo, busy, problem, expiresOn } = p;
  const songCount = lib.songs.length;
  const poemCount = lib.poems.length;
  const toggle = h('input', { type: 'checkbox', class: 'switch', checked: cfg.poemsOn && poemCount > 0, disabled: !poemCount });
  toggle.addEventListener('change', () => p.onTogglePoems(toggle.checked));

  return page(
    brand(demo ? '演示模式：假的 Spotify，没有声音' : '小孩点歌，听完这首才放下一首'),
    demo &&
      h(
        'section',
        { class: 'card info' },
        h('strong', { text: '🔇 演示没有声音' }),
        h('p', { text: '这里接的是假的 Spotify，只演示画面和规则，歌也只有二三十秒。真的歌声来自手机上的 Spotify app，这个页面只是它的遥控器。' }),
        h('div', { class: 'row' }, h('a', { class: 'btn', href: p.realHref, text: '连接真的 Spotify' })),
      ),
    problemBox(problem, p.problemActions),
    h(
      'section',
      { class: 'card' },
      h(
        'div',
        { class: 'setting' },
        h('div', null, h('div', { class: 'label', text: '小孩的歌' }), h('strong', { text: cfg.songs ? cfg.songs.name : '还没选' }), h('span', { class: 'muted small', text: songCount ? ` · ${songCount} 首` : '' })),
        !demo && h('button', { class: 'btn small', type: 'button', onclick: p.onSongs, text: '换' }),
      ),
      h(
        'div',
        { class: 'setting' },
        h('div', null, h('div', { class: 'label', text: '唐诗' }), h('strong', { text: cfg.poems ? cfg.poems.name : '没有' }), h('span', { class: 'muted small', text: poemCount ? ` · ${poemCount} 首` : '' })),
        !demo && h('button', { class: 'btn small', type: 'button', onclick: p.onPoems, text: cfg.poems ? '换' : '选' }),
      ),
      h('label', { class: 'setting' }, h('span', { text: '每首歌放完，插一首唐诗' }), toggle),
      !demo &&
        h(
          'div',
          { class: 'setting' },
          h('div', null, h('div', { class: 'label', text: '播放设备' }), h('strong', { text: cfg.deviceName || '开始时自动找' })),
          h('button', { class: 'btn small', type: 'button', onclick: p.onChooseDevice, text: cfg.deviceName ? '换' : '选' }),
        ),
    ),
    h('button', { class: 'btn primary wide big-btn', type: 'button', disabled: busy || !songCount, onclick: p.onStart, text: busy ? '正在开始…' : '▶ 开始' }),
    h(
      'section',
      { class: 'card soft' },
      h('h3', { text: '每次交给小孩之前' }),
      h(
        'ol',
        { class: 'steps' },
        h('li', { text: '先打开 Spotify 随便放一首歌，让它醒着' }),
        h('li', { text: '回到这里点“开始”' }),
        h('li', { text: '连按三下侧边按钮，开启引导式访问，再把手机给小孩' }),
      ),
      h(
        'details',
        { class: 'more' },
        h('summary', { text: '第一次用引导式访问？先这样打开它' }),
        h(
          'ol',
          { class: 'steps' },
          h('li', { text: '打开 iPhone 的“设置”，点“辅助功能”（新系统里叫“无障碍”，英文是 Accessibility）' }),
          h('li', { text: '拉到最下面，点“引导式访问”（Guided Access），把开关打开' }),
          h('li', { text: '点“密码设置”，设一个小孩不知道的密码' }),
        ),
        h('p', { class: 'muted small', text: '设好以后，在这个页面里连按三下侧边按钮（有 Home 键的 iPhone 是连按三下 Home 键），手机就锁在这一页了；第一次会多一步，要点右上角的“开始”。结束时再连按三下，输入密码。' }),
      ),
    ),
    !demo &&
      h(
        'p',
        { class: 'foot' },
        expiresOn && h('span', { text: `登录有效期到 ${expiresOn.getFullYear()} 年 ${expiresOn.getMonth() + 1} 月 ${expiresOn.getDate()} 日 · ` }),
        h('button', { class: 'link', type: 'button', onclick: p.onSignOut, text: '退出登录' }),
      ),
  );
}

// —— 小孩的画面 ——

function badgeText(view) {
  if (view.kind === 'paused') return '💤 休息一下';
  if (view.kind === 'poem') return '📜 唐诗时间';
  if (view.kind === 'song' && view.mine) return '⭐ 你点的歌';
  return '';
}

function nextCopy(view) {
  if (view.kind === 'paused') return { state: 'wait', title: '休息一下', sub: '', glyph: '💤' };
  if (view.pick) {
    return { state: 'picked', title: view.pick.name, sub: view.kind === 'poem' ? '唐诗念完就放它' : '这首放完就轮到它', img: view.pick.img, glyph: '♪' };
  }
  switch (view.kind) {
    case 'song':
      return view.canPick
        ? { state: 'empty', title: '下一首听什么？', sub: '点一首，这首放完就放它', glyph: '?' }
        : { state: 'wait', title: '马上换歌了', sub: '等下一首再点', glyph: '…' };
    case 'poem':
      return { state: 'poem', title: '唐诗时间', sub: '听完再点歌', glyph: '📜' };
    case 'other':
    case 'idle':
      return { state: 'empty', title: '点一首歌开始', sub: '', glyph: '▶' };
    default:
      return { state: 'wait', title: '稍等一下…', sub: '', glyph: '…' };
  }
}

export function kidScreen({ songs, onTap, onGear, demo }) {
  const img = h('img', { class: 'cover-img', alt: '', hidden: true });
  const badge = h('div', { class: 'badge', hidden: true });
  // 演示接的是假的 Spotify，不会出声；不写出来的话，看的人只会觉得坏了
  const cover = h('div', { class: 'cover' }, h('div', { class: 'cover-blank', text: '♪' }), img, demo && h('div', { class: 'demo-tag', text: '🔇 演示 · 没有声音' }), badge);
  const name = h('div', { class: 'now-name' });
  const by = h('div', { class: 'now-by' });
  const road = h('div', { class: 'road' }, h('div', { class: 'road-fill' }), h('div', { class: 'road-home', text: '🏠' }), h('div', { class: 'road-walker', text: '🐌' }));

  const thumb = h('div', { class: 'next-thumb' });
  const nextTitle = h('div', { class: 'next-title' });
  const nextSub = h('div', { class: 'next-sub' });
  const next = h('section', { class: 'next' }, thumb, h('div', { class: 'next-txt' }, nextTitle, nextSub), h('div', { class: 'next-lock', text: '🔒' }));

  const tiles = new Map();
  const grid = h(
    'section',
    { class: 'grid locked' },
    songs.map((s) => {
      const tile = h(
        'button',
        { class: 'tile', type: 'button', onclick: () => onTap(s) },
        h('span', { class: 'tile-art' }, s.img ? h('img', { src: s.img, alt: '', loading: 'lazy', draggable: 'false' }) : h('span', { class: 'tile-blank', text: '♪' })),
        h('span', { class: 'tile-name', text: s.name }),
      );
      tiles.set(s.uri, tile);
      return tile;
    }),
  );

  const help = h('button', { class: 'help', type: 'button', hidden: true, onclick: onGear, text: '🙋 请爸爸妈妈来看一下' });
  const gear = h('button', { class: 'gear', type: 'button', 'aria-label': '家长', onclick: onGear, text: '⚙︎' });
  const toast = h('div', { class: 'toast', hidden: true });
  const el = h('main', { class: 'kid' }, gear, toast, h('section', { class: 'now' }, cover, name, by, road), next, grid, help);

  const last = {};
  const set = (key, value, apply) => {
    if (last[key] === value) return;
    const before = last[key];
    last[key] = value;
    apply(value, before);
  };
  const mark = (cls) => (uri, before) => {
    if (before && tiles.has(before)) tiles.get(before).classList.remove(cls);
    if (uri && tiles.has(uri)) tiles.get(uri).classList.add(cls);
  };

  function update(view, problem) {
    const item = view.item;
    const n = nextCopy(view);
    set('kind', view.kind, (v) => {
      el.dataset.kind = v;
    });
    set('img', (item && item.img) || '', (v) => {
      img.hidden = !v;
      if (v) img.src = v;
      else img.removeAttribute('src');
    });
    set('name', item ? item.name : n.title, (v) => {
      name.textContent = v;
    });
    set('by', item ? item.by : '', (v) => {
      by.textContent = v;
    });
    set('frac', (view.dur ? Math.min(1, view.pos / view.dur) : 0).toFixed(3), (v) => road.style.setProperty('--f', v));
    set('badge', badgeText(view), (v) => {
      badge.textContent = v;
      badge.hidden = !v;
    });
    set('nstate', n.state, (v) => {
      next.dataset.state = v;
    });
    set('ntitle', n.title, (v) => {
      nextTitle.textContent = v;
    });
    set('nsub', n.sub, (v) => {
      nextSub.textContent = v;
    });
    set('nthumb', n.img ? `img:${n.img}` : `glyph:${n.glyph}`, () => {
      thumb.replaceChildren(n.img ? h('img', { src: n.img, alt: '' }) : document.createTextNode(n.glyph));
    });
    set('locked', !(view.canPick || view.canStart), (v) => grid.classList.toggle('locked', v));
    set('playing', item && view.kind === 'song' ? item.uri : '', mark('is-playing'));
    set('picked', view.pick ? view.pick.uri : '', mark('is-picked'));
    set('help', !!problem && problem.kind !== 'rate' && problem.kind !== 'network', (v) => {
      help.hidden = !v;
    });
  }

  function nudge() {
    next.classList.remove('nudge');
    void next.offsetWidth; // 让动画可以连着重放
    next.classList.add('nudge');
  }

  // 刚开始的几秒告诉家长声音在哪台设备上（家长这时还看着屏幕）
  let toastTimer = 0;
  function announce(text, ms = 9000) {
    clearTimeout(toastTimer);
    toast.textContent = text;
    toast.hidden = false;
    toastTimer = setTimeout(() => {
      toast.hidden = true;
    }, ms);
  }

  return { el, update, nudge, announce };
}

// —— 家长验证：一道乘法题（引导式访问可能关了系统键盘，所以自己画数字键） ——

export function gate({ onPass }) {
  const a = 3 + Math.floor(Math.random() * 7);
  const b = 3 + Math.floor(Math.random() * 7);
  const answer = String(a * b);
  let typed = '';
  let wrong = 0;
  const out = h('div', { class: 'gate-out', text: '?' });

  function press(d) {
    typed = (typed + d).slice(0, 3);
    out.textContent = typed;
    if (typed === answer) {
      closeOverlay();
      onPass();
    } else if (typed.length >= answer.length) {
      typed = '';
      out.textContent = '?';
      card.classList.remove('nudge');
      void card.offsetWidth;
      card.classList.add('nudge');
      if (++wrong >= 3) closeOverlay();
    }
  }

  const key = (label, fn) => h('button', { class: 'key', type: 'button', onclick: fn, text: label });
  const card = h(
    'div',
    { class: 'sheet-card gate' },
    h('p', { class: 'muted', text: '家长请回答' }),
    h('div', { class: 'gate-q' }, h('span', { text: `${a} × ${b} = ` }), out),
    h(
      'div',
      { class: 'keys' },
      ['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((d) => key(d, () => press(d))),
      key('✕', closeOverlay),
      key('0', () => press('0')),
      key('⌫', () => {
        typed = typed.slice(0, -1);
        out.textContent = typed || '?';
      }),
    ),
  );
  return card;
}

// —— 家长面板 ——

export function parentPanel(p) {
  const { view, problem, device, deviceName, demo } = p;
  const run = (fn) => async () => {
    closeOverlay();
    await fn();
  };
  const playing = view.item ? `${view.item.name}${view.item.by ? ` · ${view.item.by}` : ''}` : '没有在播放';
  // 声音实际在哪台设备上，以 Spotify 报的为准；它没报就说我们让它在哪台上放的
  const name = (device && device.name) || deviceName;
  const live = view.kind === 'song' || view.kind === 'poem' || view.kind === 'other';
  const sound = demo
    ? '🔇 演示模式，没有声音'
    : live && name
      ? `🔊 声音在“${name}”上${device && device.volume === 0 ? '，但它的音量是 0' : ''}`
      : '';
  return h(
    'div',
    { class: 'sheet-card panel' },
    h('div', { class: 'panel-head' }, h('h2', { text: '家长' }), h('button', { class: 'link', type: 'button', onclick: closeOverlay, text: '关闭' })),
    h('p', { class: 'muted small', text: playing }),
    sound && h('p', { class: 'sound', text: sound }),
    !demo && live && h('p', { class: 'muted small', text: '听不到？先看是不是这台设备，再看它的音量、有没有连着蓝牙耳机或音箱。' }),
    problemBox(problem, {
      retry: run(p.actions.retry),
      relogin: run(p.actions.relogin),
      chooseDevice: (d) => run(() => p.actions.chooseDevice(d))(),
    }),
    h(
      'div',
      { class: 'row' },
      view.kind === 'paused'
        ? h('button', { class: 'btn primary', type: 'button', onclick: run(p.onResume), text: '▶ 继续' })
        : h('button', { class: 'btn', type: 'button', onclick: run(p.onPause), text: '⏸ 暂停' }),
      h('button', { class: 'btn', type: 'button', onclick: run(p.onSkip), text: '⏭ 跳过这一首' }),
      demo && h('button', { class: 'btn', type: 'button', onclick: run(p.onFastForward), text: '⏩ 快进到快放完' }),
    ),
    h('p', { class: 'muted small', text: '暂停久了 Spotify 会在后台睡着，要先打开它才能继续。' }),
    h('button', { class: 'btn danger wide', type: 'button', onclick: run(p.onEnd), text: '⏹ 结束，回到家长首页' }),
  );
}

// —— 家长：选声音从哪台设备出来 ——

export function devicePicker({ load, current, toProblem, onPick }) {
  const list = h('div', { class: 'stack' });
  async function refresh() {
    list.replaceChildren(h('p', { class: 'muted', text: '正在找设备…' }));
    try {
      const devices = await load();
      if (!devices.length) {
        list.replaceChildren(h('p', { text: '没有找到开着 Spotify 的设备。打开要用的那台设备上的 Spotify，随便放一首歌，再点“再找一次”。' }));
        return;
      }
      list.replaceChildren(
        ...devices.map((d) =>
          h('button', {
            class: `btn wide${d.name === current ? ' primary' : ''}`,
            type: 'button',
            text: (d.name === current ? '✓ ' : '') + deviceLabel(d),
            onclick: () => {
              closeOverlay();
              onPick(d);
            },
          }),
        ),
      );
    } catch (e) {
      const copy = problemCopy(toProblem(e));
      list.replaceChildren(h('div', { class: 'card warn' }, h('strong', { text: copy.title }), h('p', { text: copy.body })));
    }
  }
  refresh();
  return h(
    'div',
    { class: 'sheet-card panel' },
    h('div', { class: 'panel-head' }, h('h2', { text: '声音从哪台设备出来？' }), h('button', { class: 'link', type: 'button', onclick: closeOverlay, text: '关闭' })),
    h('p', { class: 'muted small', text: '选一台，以后都用它。这里只列得出开着 Spotify 的设备。' }),
    list,
    h('div', { class: 'row' }, h('a', { class: 'btn', href: 'spotify:', text: '打开 Spotify' }), h('button', { class: 'btn', type: 'button', onclick: refresh, text: '再找一次' })),
  );
}
