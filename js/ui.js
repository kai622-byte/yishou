// 界面。来自音乐服务的文字（歌名、歌单名）一律用 textContent 放进页面，不拼 HTML。

// 现在接的是哪家：'spotify' | 'apple' | 'files' | 'demo'。只影响说法，不影响行为。
let service = 'spotify';

export function setService(s) {
  service = s === 'apple' || s === 'files' || s === 'demo' ? s : 'spotify';
}

const appName = () => (service === 'apple' ? 'Apple Music' : service === 'files' ? '自己的音频文件' : 'Spotify');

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

// keep：同一个画面重画一遍（比如改了一项设置）。滚到哪里、哪些折叠块开着，保持原样。
export function mount(el, { keep = false } = {}) {
  closeOverlay();
  const app = document.getElementById('app');
  const old = keep ? app.firstElementChild : null;
  const top = old ? old.scrollTop : 0;
  const open = old ? Array.from(old.querySelectorAll('details[open][data-key]'), (d) => d.dataset.key) : [];
  app.replaceChildren(el);
  for (const d of el.querySelectorAll('details[data-key]')) {
    if (open.includes(d.dataset.key)) d.open = true;
  }
  if (top) el.scrollTop = top;
}

let overlayEl = null;
let overlayClosed = null;

export function closeOverlay() {
  if (overlayEl) overlayEl.remove();
  overlayEl = null;
  const fn = overlayClosed;
  overlayClosed = null;
  if (fn) fn();
}

// top：贴着屏幕上沿放（里面有输入框时，键盘弹出来不会把它盖住）。onClose：不管怎么关掉的，都会调用。
export function overlay(card, { top = false, onClose = null } = {}) {
  closeOverlay();
  overlayClosed = onClose;
  overlayEl = h('div', { class: `sheet${top ? ' top' : ''}`, onclick: (e) => e.target === overlayEl && closeOverlay() }, card);
  document.body.append(overlayEl);
}

const page = (...kids) => h('main', { class: 'page' }, ...kids);

// 封面图。加载不出来（断网、地址失效）就换成 fallback()，不留一个破图标。
function picture(src, props, fallback) {
  const img = h('img', { src, alt: '', ...props });
  img.addEventListener('error', () => img.replaceWith(fallback()), { once: true });
  return img;
}

function brand(sub) {
  return h(
    'header',
    { class: 'brand' },
    h('img', { class: 'brand-icon', src: 'icons/icon-180.png', alt: '' }),
    h('div', null, h('h1', { text: '一首一首' }), sub && h('p', { class: 'muted', text: sub })),
  );
}

const TAGLINE = '小孩点歌，听完这首才放下一首';

function dateText(d) {
  return `${d.getFullYear()} 年 ${d.getMonth() + 1} 月 ${d.getDate()} 日`;
}

// —— 出了问题时给家长看的话 ——

const PROBLEMS = {
  // Spotify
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

  // 两家都有
  quota: { title: '请求次数用完了', body: () => `${appName()} 限制了请求的总量，过一阵再试。` },
  network: { title: '网络不通', body: '检查一下手机的网络。' },
  empty: {
    title: () => (service === 'files' ? '还没有能放的歌' : '歌单里没有能放的歌'),
    body: () => (service === 'files' ? '先加几首歌：点“小孩的歌”旁边的“管理”。' : `换一个歌单，或者先在 ${appName()} 里往歌单加几首歌。`),
  },
  other: { title: '出了点问题', body: '' },

  // Apple Music
  'tap-to-play': { title: '再点一下，就开始放歌', body: 'iPhone 只在手指点下去的那一刻才让网页出声。歌已经排好了，再点一下就行。' },
  'apple-silent': { title: '没能放出声音', body: '歌排好了，却没有放起来。再试一次；还不行就把这个页面整个关掉再打开。' },
  'apple-token': {
    title: 'Apple Music 的令牌不能用了',
    body: '开发者令牌过期了，或者被撤销了（一个令牌最长用 6 个月）。请准备令牌的人重新生成一个。',
  },
  'apple-signin': { title: '需要重新登录 Apple Music', body: 'Apple 那边的登录失效了。重新登录一次，用有 Apple Music 订阅的那个 Apple 账户。' },
  'apple-subscription': {
    title: '这个 Apple 账户没有 Apple Music 订阅',
    body: '完整的歌只有订阅了 Apple Music 的账户才放得出来。请换成有订阅的那个 Apple 账户登录。',
  },
  'apple-preview': {
    title: '每首歌只放得出 30 秒',
    body: '这是试听，不是完整的歌。多半是登录的 Apple 账户没有 Apple Music 订阅，或者登录失效了：重新登录一次，用有订阅的那个账户。',
  },
  'apple-elsewhere': {
    title: '这个账户正在别的设备上放歌',
    body: 'Apple Music 的个人订阅同一时间只能在一台设备上放。先把另一台（比如大人自己的手机）上的音乐停掉，再试一次。',
  },
  'apple-content': { title: '有一首歌放不出来', body: '可能是它在 Apple Music 下架了，或者这个账户所在的地区听不了。把它从歌单里拿掉。' },
  'apple-drm': {
    title: '这个浏览器放不了 Apple Music',
    body: 'Apple Music 的歌带版权保护，要浏览器支持才放得出来。在 iPhone 上请用 Safari，或者用装到主屏幕的那个图标。',
  },
  'apple-load': { title: '连不上 Apple Music', body: '没能把 Apple 的播放器加载进来。检查一下网络，再试一次。' },
  'apple-other': { title: 'Apple Music 出了点问题', body: '' },

  // 自己的音频文件。p.name 是歌名
  'file-broken': {
    title: (p) => (p.name ? `《${p.name}》放不出来` : '有一首歌放不出来'),
    body: '已经跳过它了。到“管理”里点它旁边的 ▶ 试听一下：放得出来就没事；放不出来，就把它删掉，换一个文件。',
  },
  'file-missing': {
    title: (p) => (p.name ? `《${p.name}》的文件不见了` : '有一首歌的文件不见了'),
    body: '存在这台手机上的这首歌读不到了，已经跳过它。到“管理”里把它删掉，重新加一次。',
  },
  'file-storage': { title: '存在手机上的歌一时读不出来', body: '再试一次。老是这样的话，把这个页面整个关掉再打开。' },
  'file-silent': { title: '没能放出声音', body: '歌准备好了，却没有放起来。再试一次；还不行就把这个页面整个关掉再打开。' },
  'file-stalled': { title: '歌卡住了', body: '放到一半不往前走了。点“再试一次”；还不行就按“跳过这一首”，或者把这个页面整个关掉再打开。' },
  'file-full': { title: '手机的存储空间不够了', body: '删掉几首不听的歌，或者到 iPhone 的“设置 → 通用 → iPhone 储存空间”里腾一些地方，再加。' },
  'file-image': { title: '这张图用不了', body: '换一张照片试试。' },
  'file-other': { title: '出了点问题', body: '' },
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

const say = (v, p) => (typeof v === 'function' ? v(p) : v);

// detail 是对方服务器的原话（多半是英文代码）：不混在说明里，单独小字列出来，方便照着念给懂的人听
function problemCopy(problem) {
  const kind = String(problem.kind || '');
  const ours = kind.startsWith('file-'); // 自己的文件：detail 里带的是歌名，写进标题，不另外列
  const copy = PROBLEMS[kind] || (kind.startsWith('apple-') ? PROBLEMS['apple-other'] : ours ? PROBLEMS['file-other'] : PROBLEMS.other);
  const extra = problem.detail && problem.detail !== kind && kind !== 'tap-to-play' ? String(problem.detail) : '';
  const info = ours ? { ...problem, name: extra } : problem;
  return { title: say(copy.title, info), body: say(copy.body, info), detail: ours ? '' : extra };
}

function problemText(copy) {
  return [h('strong', { text: copy.title }), copy.body && h('p', { text: copy.body }), copy.detail && h('p', { class: 'muted small detail', text: copy.detail })];
}

const APPLE_RELOGIN = new Set(['apple-signin', 'apple-subscription', 'apple-preview']);

// actions：{ retry, relogin, chooseDevice(d), token, reload, manage }。按钮直接调用它们，中间不等别的：
// 在页面里放歌时，“开始放歌”必须发生在点击的当下。
export function problemBox(problem, actions) {
  if (!problem) return null;
  const copy = problemCopy(problem);
  const kind = problem.kind;
  const button = (text, fn, primary) => h('button', { class: `btn${primary ? ' primary' : ''}`, type: 'button', onclick: () => fn && fn(), text });
  const openSpotify = () => h('a', { class: 'btn', href: 'spotify:', text: '打开 Spotify' });
  const deviceButtons = (prefix) => (problem.devices || []).map((d) => button(prefix + deviceLabel(d), () => actions.chooseDevice(d)));
  const buttons = [];
  const more = [];
  if (kind === 'choose-device') {
    buttons.push(...deviceButtons(''), openSpotify(), button('再找一次', actions.retry));
  } else if (kind === 'device-missing') {
    buttons.push(openSpotify(), button('再试一次', actions.retry, true));
    // 别的设备在线也不自动换过去：声音从哪里出来，得家长说了算
    if ((problem.devices || []).length) more.push(h('p', { class: 'muted small', text: '或者换一台设备出声：' }), h('div', { class: 'row' }, deviceButtons('改用 ')));
  } else if (kind === 'relogin') {
    buttons.push(button('重新连接', actions.relogin, true));
  } else if (APPLE_RELOGIN.has(kind)) {
    buttons.push(button('重新登录 Apple Music', actions.relogin, true));
    if (kind !== 'apple-signin') buttons.push(button('再试一次', actions.retry));
  } else if (kind === 'apple-token') {
    buttons.push(button('换一个令牌', actions.token, true));
  } else if (kind === 'apple-load') {
    buttons.push(button('重新加载', actions.reload || (() => location.reload()), true));
  } else if (kind === 'tap-to-play') {
    buttons.push(button('▶ 开始放歌', actions.retry, true));
  } else if (service === 'files' && actions.manage && (kind === 'empty' || kind === 'file-broken' || kind === 'file-missing')) {
    // 自己的文件：这几种要到歌单里去处理
    if (kind !== 'empty') buttons.push(button('再试一次', actions.retry, true));
    buttons.push(button(kind === 'empty' ? '去加歌' : '去管理歌单', actions.manage, kind === 'empty'));
  } else {
    if (kind === 'no-device') buttons.push(openSpotify());
    buttons.push(button('再试一次', actions.retry, true));
  }
  return h('div', { class: 'card warn' }, problemText(copy), h('div', { class: 'row' }, buttons), more);
}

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

const NOT_SAFARI = '你现在不是在 Safari 里（比如是从微信里点开的）。只有 Safari 能把这个页面“添加到主屏幕”。点右上角的 ··· 选“在 Safari 中打开”；或者复制下面的网址，到 Safari 里粘贴打开。';

const out = (href, text) => h('a', { href, target: '_blank', rel: 'noopener', text });

const demoLink = (href) => h('p', { class: 'foot' }, h('a', { href, text: '先看看演示（不用登录，没有声音）' }));

// —— 家长：选哪家音乐服务 ——

export function serviceScreen({ notSafari, url, onFiles, onApple, onSpotify, demoHref, onBack, current }) {
  const choice = (id, title, lines, onclick) =>
    h(
      'button',
      { class: `choice${current === id ? ' current' : ''}`, type: 'button', onclick },
      h('span', { class: 'choice-txt' }, h('strong', { text: current === id ? `${title}（现在用的）` : title }), lines.map((t) => h('span', { class: 'muted small', text: t }))),
      h('span', { class: 'choice-go', text: '›' }),
    );
  return page(
    onBack ? h('header', { class: 'bar' }, h('button', { class: 'link', type: 'button', onclick: onBack, text: '‹ 返回' }), h('span')) : brand(TAGLINE),
    notSafari && notSafariCard(NOT_SAFARI, url),
    h(
      'section',
      { class: 'card' },
      h('h2', { text: '用哪家放歌？' }),
      choice('files', '自己的音频文件', ['不用账号，不花钱。把歌的文件（MP3、M4A 这些）加进来，存在这台手机上，由这个页面自己放。', '要自己手里有歌的文件，或者自己录。'], onFiles),
      choice('apple', 'Apple Music', ['歌直接从这个页面放出来。', '要有 Apple Music 订阅；另外要有人用 Apple 开发者账号准备一个“令牌”。'], onApple),
      choice('spotify', 'Spotify', ['这个页面当遥控器，声音从 Spotify app 出来。', '要有 Spotify Premium。'], onSpotify),
      h('p', { class: 'muted small', text: '后两家的免费账户用不了：Spotify 免费版不让遥控，Apple Music 没有免费版。它们 app 里的歌也拿不出来当文件用。' }),
    ),
    !onBack && demoLink(demoHref),
  );
}

// —— 家长：连接 Spotify ——

const ID_RE = /^[0-9a-f]{32}$/i;

export function connectScreen({ clientId, simple, redirect, notice, notSafari, prepare, begin, demoHref, onSwitch }) {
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
    brand(TAGLINE),
    notSafari && notSafariCard(NOT_SAFARI, location.href),
    notice && h('div', { class: 'card warn' }, h('strong', { text: notice.title }), h('p', { text: notice.body })),
    card,
    h('p', { class: 'foot' }, h('button', { class: 'link', type: 'button', onclick: onSwitch, text: '换一种放歌方式' })),
    demoLink(demoHref),
  );
}

// —— 家长：连接 Apple Music ——
// 两步：先要一个“开发者令牌”（懂电脑的人准备好，发一条链接过来），再用有订阅的 Apple 账户登录。

const TOKEN_NOTICES = {
  expired: { title: '令牌过期了', body: '一个令牌最长用 6 个月。请准备令牌的人重新生成一个，把新的链接发过来。' },
  origin: { title: '这个令牌是给别的网址用的', body: '生成令牌时限定了网址，和现在这个页面的网址对不上。请对方按这个页面的网址重新生成。' },
  bad: { title: '存着的令牌读不出来', body: '请把链接重新点开一次，或者在下面重新粘贴。' },
  'bad-link': { title: '链接里的令牌不完整', body: '多半是复制的时候少了一截。请对方把链接重新发一次，整条点开。' },
};

const REPO = 'https://github.com/kai622-byte/yishou#用-apple-music';

function tokenStage(p) {
  const input = h('textarea', {
    class: 'field',
    rows: '4',
    autocapitalize: 'off',
    autocorrect: 'off',
    spellcheck: 'false',
    placeholder: '把令牌（eyJ 开头的一长串）或者整条链接粘贴到这里',
  });
  const hint = h('p', { class: 'muted small' });
  const save = h('button', { class: 'btn primary wide', type: 'button', disabled: true, text: '用这个令牌' });
  // 整条链接贴进来也认：令牌是 am= 后面的那一截
  const read = () => {
    const raw = input.value.trim();
    const m = /am=([A-Za-z0-9._-]+)/.exec(raw);
    return m ? m[1] : raw;
  };
  function refresh() {
    const token = read();
    const res = token ? p.check(token) : { status: 'none' };
    save.disabled = res.status !== 'ok';
    hint.textContent =
      res.status === 'ok'
        ? `这个令牌可以用，有效期到 ${dateText(res.until)}。`
        : res.status === 'expired'
          ? '这个令牌已经过期了，要重新生成一个。'
          : res.status === 'origin'
            ? `这个令牌只能在 ${res.origins.join('、')} 上用，和这个页面的网址（${p.origin}）对不上。`
            : res.status === 'bad'
              ? '这不像是令牌。它是用两个点连起来的三段、eyJ 开头的一长串。'
              : '';
  }
  input.addEventListener('input', refresh);
  save.addEventListener('click', () => {
    if (!save.disabled) p.onToken(read());
  });

  const notice = TOKEN_NOTICES[p.notice];
  return [
    notice && h('div', { class: 'card warn' }, h('strong', { text: notice.title }), h('p', { text: notice.body })),
    h(
      'section',
      { class: 'card' },
      h('h2', { text: p.replacing ? '换一个令牌' : '连接 Apple Music：先要一个“令牌”' }),
      h('p', { text: 'Apple 规定，放 Apple Music 的网页要带一个“开发者令牌”。它得用 Apple 开发者账号在电脑上生成，一个管 6 个月。' }),
      h(
        'p',
        null,
        p.replacing ? '拿到新的链接以后，把整条链接粘贴到下面。' : '有人替你准备好了的话：请对方把链接发过来，在 Safari 里点开，这一步会自动跳过。也可以把链接粘贴到下面。',
      ),
      input,
      hint,
      save,
      h(
        'details',
        { class: 'more', 'data-key': 'token-how' },
        h('summary', { text: '我就是准备令牌的人' }),
        h(
          'ol',
          { class: 'steps' },
          h('li', null, '加入 Apple Developer Program（个人就行，每年 99 美元）：', out('https://developer.apple.com/programs/', 'developer.apple.com/programs'), '。'),
          h('li', null, '在 ', out('https://developer.apple.com/account', '开发者后台'), ' 的 Certificates, Identifiers & Profiles 里登记一个 Media ID，再建一个勾了 Media Services 的 Key，下载 .p8 文件（只能下载一次）。'),
          h('li', null, '在电脑上运行 ', h('code', { text: 'node tools/apple-token.mjs --key AuthKey_XXXXXXXXXX.p8 --team 你的TeamID' }), '，它会打印一条链接。'),
          h('li', { text: '把那条链接发到这台 iPhone 上，用 Safari 打开。' }),
        ),
        h('p', { class: 'muted small' }, '每一步点哪里，见 ', out(REPO, '说明文档'), '（在电脑上看）。'),
      ),
    ),
  ];
}

function signinStage(p) {
  const hint = h('p', { class: 'muted small' });
  const btn = h('button', { class: 'btn primary wide', type: 'button', text: '登录 Apple Music' });
  btn.addEventListener('click', () => {
    btn.disabled = true;
    hint.textContent = '在弹出来的 Apple 窗口里登录…';
    // 必须在点击里直接调用：Apple 的登录窗口是弹出来的，晚一步就会被浏览器拦住
    p.onSignIn().then((ok) => {
      if (ok) return;
      btn.disabled = false;
      hint.textContent = '没有登录成功，再点一次。要是什么窗口都没弹出来：到 iPhone 的“设置”里找到 Safari，把“阻止弹出式窗口”先关掉再试。';
    });
  });
  return [
    h(
      'section',
      { class: 'card' },
      h('h2', { text: '登录 Apple Music' }),
      h('p', null, '点下面的按钮，在弹出来的 Apple 窗口里登录。要用', h('b', { text: '有 Apple Music 订阅的那个 Apple 账户' }), '，不一定是这台手机自己的账户。'),
      h('p', { class: 'muted small', text: '登录时 Apple 可能把 6 位验证码发到那个账户的其他设备上（比如订阅人自己的手机），请对方把数字告诉你。' }),
      btn,
      hint,
      p.standalone &&
        h(
          'details',
          { class: 'more', 'data-key': 'signin-safari' },
          h('summary', { text: '在这里登录不上？' }),
          h('p', { text: '从主屏幕的图标进来时，iPhone 有时会把登录窗口开在别处，结果送不回来。改走这条路：用 Safari 打开下面的网址，在 Safari 里登录，再“添加到主屏幕”（旧图标先删掉）。' }),
          h('code', { class: 'uri', text: p.url }),
          h('div', { class: 'row' }, copier(p.url, '复制网址')),
        ),
    ),
    p.until && h('p', { class: 'foot', text: `令牌有效期到 ${dateText(p.until)}` }),
  ];
}

// stage：'loading' | 'failed' | 'token' | 'signin'
export function appleScreen(p) {
  let body;
  if (p.stage === 'loading') {
    body = [h('section', { class: 'card' }, h('h2', { text: '正在连接 Apple Music…' }), h('p', { class: 'muted', text: '第一次要多等几秒。' }))];
  } else if (p.stage === 'failed') {
    body = [problemBox(p.problem, { retry: p.onRetry, reload: p.onRetry, token: p.onReplace, relogin: p.onRetry })];
  } else if (p.stage === 'token') {
    body = tokenStage(p);
  } else {
    body = signinStage(p);
  }
  return page(
    brand(TAGLINE),
    p.notSafari && notSafariCard(NOT_SAFARI, p.url),
    body,
    h(
      'p',
      { class: 'foot' },
      p.onBack && h('button', { class: 'link', type: 'button', onclick: p.onBack, text: '‹ 返回' }),
      p.onBack && ' · ',
      p.stage !== 'token' && p.stage !== 'loading' && h('button', { class: 'link', type: 'button', onclick: p.onReplace, text: '换一个令牌' }),
      p.stage !== 'token' && p.stage !== 'loading' && ' · ',
      h('button', { class: 'link', type: 'button', onclick: p.onSwitch, text: '换一种放歌方式' }),
    ),
    p.demoHref && demoLink(p.demoHref),
  );
}

// —— 家长：在 iPhone 的 Safari 里登录好了，提示装到主屏幕 ——

export function installScreen({ onUseHere, notSafari, url, files }) {
  const name = appName();
  const steps = (last) =>
    h(
      'ol',
      { class: 'steps' },
      h('li', { text: '点 Safari 的“分享”按钮（方框加一个向上的箭头；没看到就先点 ···）' }),
      h('li', { text: '在弹出的菜单里往下找，选“添加到主屏幕”，再点“添加”' }),
      h('li', { text: last }),
    );
  // 自己的音频文件：歌是存在"主屏幕上的那个图标"里的，所以先装，再加歌
  if (files) {
    return page(
      brand(),
      notSafari && notSafariCard('这里不是 Safari，没法“添加到主屏幕”。请在 Safari 里打开下面的网址。', url),
      h(
        'section',
        { class: 'card ok' },
        h('h2', { text: '先把它装到主屏幕，再加歌' }),
        h('p', { text: '歌是存在主屏幕上那个图标里的。在 Safari 里加的歌带不过去，而且 Safari 里存的东西，7 天不打开就可能被系统清掉。所以先装好，再到那边加歌。' }),
        steps('回到主屏幕，点开“一首一首”，在那里加歌'),
        h('p', { class: 'muted small', text: '要是它又问“用哪家放歌”，再选一次“自己的音频文件”。' }),
        h('p', { class: 'muted small', text: '装成 app 以后，才能用“引导式访问”把手机锁在这个页面里。' }),
      ),
      h('p', { class: 'foot' }, h('button', { class: 'link', type: 'button', onclick: onUseHere, text: '不装，直接在浏览器里用' })),
    );
  }
  return page(
    brand(),
    notSafari && notSafariCard(`${name} 是连上了，但这里不是 Safari，没法“添加到主屏幕”。请在 Safari 里打开下面的网址，在那边再连接一次。`, url),
    h(
      'section',
      { class: 'card ok' },
      h('h2', { text: `✅ ${name} 已连接` }),
      h('p', { text: '最后一步：把它装到主屏幕。装成 app 以后，才能用“引导式访问”把手机锁在这个页面里。' }),
      steps('回到主屏幕，点开“一首一首”接着设置'),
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
  // 刚建好歌单再回来时，点“重新读取”就行，不用重开页面
  function refresh() {
    const mine = ++round;
    const current = () => mine === round; // 连点两次时，只认最后一次的结果
    list.replaceChildren(h('p', { class: 'muted', text: '正在读取歌单…' }));
    load()
      .then((items) => current() && show(items))
      .catch((e) => {
        if (!current()) return;
        list.replaceChildren(h('div', { class: 'card warn' }, problemText(problemCopy(toProblem(e)))));
      });
  }
  function show(items) {
    if (!items.length) {
      list.replaceChildren(h('p', { class: 'muted', text: `没有找到歌单。先在 ${appName()} 里建一个，再点上面的“重新读取”。` }));
      return;
    }
    list.replaceChildren(
      ...items.map((p) =>
        h(
          'button',
          { class: 'prow', type: 'button', onclick: () => onPick(p) },
          p.img ? picture(p.img, { class: 'prow-img', loading: 'lazy' }, () => h('span', { class: 'prow-img blank', text: '♪' })) : h('span', { class: 'prow-img blank', text: '♪' }),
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

// 一排可以选的格子，选中的那个按下去
function option(label, hint, choices, value, onPick) {
  return h(
    'div',
    { class: 'opt' },
    h('div', { class: 'label', text: label }),
    h(
      'div',
      { class: 'seg', role: 'group', 'aria-label': label },
      choices.map(([v, text]) => h('button', { class: 'seg-btn', type: 'button', 'aria-pressed': String(v === value), onclick: () => v !== value && onPick(v), text })),
    ),
    hint && h('p', { class: 'muted small', text: hint }),
  );
}

function handover(local, demo) {
  if (demo) return ['点上面的“开始”', '连按三下侧边按钮，开启引导式访问，再把手机给小孩'];
  if (local) {
    return ['点上面的“开始”，听到歌声', '连按三下侧边按钮，开启引导式访问，再把手机给小孩', '别让屏幕锁上：歌是这个页面自己放的，屏幕一黑，唱完当前这首就接不下去了'];
  }
  return ['先打开 Spotify 随便放一首歌，让它醒着', '回到这里点“开始”', '连按三下侧边按钮，开启引导式访问，再把手机给小孩'];
}

export function homeScreen(p) {
  const { cfg, lib, demo, local, busy, problem, files } = p;
  const songCount = lib.songs.length;
  const poemCount = lib.poems.length;
  const limit = Number(cfg.sessionSongs) || 0;
  const toggle = h('input', { type: 'checkbox', class: 'switch', checked: cfg.poemsOn && poemCount > 0, disabled: !poemCount });
  toggle.addEventListener('change', () => p.onSet({ poemsOn: toggle.checked }));
  const sample = songCount ? lib.songs[0].name : '小星星';
  const left = p.tokenUntil ? Math.ceil((p.tokenUntil.getTime() - Date.now()) / 86400000) : null;

  return page(
    brand(demo ? '演示模式：假的播放器，没有声音' : TAGLINE),
    demo &&
      h(
        'section',
        { class: 'card info' },
        h('strong', { text: '🔇 演示没有声音' }),
        h('p', { text: '这里接的是假的播放器，只演示画面和规则，歌也只有一分钟左右。家长面板（右上角齿轮）里可以快进。' }),
        h('div', { class: 'row' }, h('a', { class: 'btn', href: p.realHref, text: '接上真的音乐' })),
      ),
    left != null &&
      left <= 21 &&
      h(
        'section',
        { class: 'card warn' },
        h('strong', { text: left > 0 ? `Apple Music 的令牌还有 ${left} 天到期` : 'Apple Music 的令牌到期了' }),
        h('p', { text: '到期以后就放不出歌了。请准备令牌的人重新生成一个；拿到新链接后，点这一页最下面的“换令牌”，把链接粘贴进去。' }),
      ),
    problemBox(problem, p.problemActions),
    h(
      'section',
      { class: 'card' },
      h(
        'div',
        { class: 'setting' },
        files
          ? h('div', null, h('div', { class: 'label', text: '小孩的歌' }), h('strong', { text: songCount ? `${songCount} 首` : '还没有' }), h('span', { class: 'muted small', text: ' · 存在这台手机上' }))
          : h('div', null, h('div', { class: 'label', text: '小孩的歌' }), h('strong', { text: cfg.songs ? cfg.songs.name : '还没选' }), h('span', { class: 'muted small', text: songCount ? ` · ${songCount} 首` : '' })),
        !demo && h('button', { class: `btn small${files && !songCount ? ' primary' : ''}`, type: 'button', onclick: p.onSongs, text: files ? (songCount ? '管理' : '加歌') : '换' }),
      ),
      files && p.broken > 0 && h('p', { class: 'muted small', text: `另有 ${p.broken} 首这台手机放不出来，没有摆给小孩。到“管理”里看看。` }),
      option(
        '摆几首给小孩选',
        '摆的是歌单最前面的几首，位置每天都一样。少一点，好选。',
        [
          [4, '4 首'],
          [6, '6 首'],
          [0, '全部'],
        ],
        Number(cfg.shelf) || 0,
        (v) => p.onSet({ shelf: v }),
      ),
      option(
        '什么时候可以点下一首',
        '点完要等这么久才换歌。从最短的开始，顺了再加长。',
        [
          [30, '最后 30 秒'],
          [60, '最后 1 分钟'],
          [0, '随时'],
        ],
        Number(cfg.pickWindow) || 0,
        (v) => p.onSet({ pickWindow: v }),
      ),
      option(
        '一轮听几首',
        '听完音乐盒就睡觉。最后一首不再点下一首。',
        [
          [3, '3 首'],
          [5, '5 首'],
          [8, '8 首'],
          [0, '不限'],
        ],
        limit,
        (v) => p.onSet({ sessionSongs: v }),
      ),
    ),
    h(
      'section',
      { class: 'card' },
      h(
        'div',
        { class: 'setting' },
        files
          ? h('div', null, h('div', { class: 'label', text: '唐诗' }), h('strong', { text: poemCount ? `${poemCount} 首` : '没有' }))
          : h('div', null, h('div', { class: 'label', text: '唐诗' }), h('strong', { text: cfg.poems ? cfg.poems.name : '没有' }), h('span', { class: 'muted small', text: poemCount ? ` · ${poemCount} 首` : '' })),
        !demo && h('button', { class: 'btn small', type: 'button', onclick: p.onPoems, text: files ? (poemCount ? '管理' : '添加') : cfg.poems ? '换' : '选' }),
      ),
      h('label', { class: 'setting' }, h('span', { text: '每首歌唱完，念一首唐诗' }), toggle),
      h('p', { class: 'muted small', text: '刚开始先别开：等“这首唱完再换”顺了，再加唐诗。' }),
      !demo &&
        !local &&
        h(
          'div',
          { class: 'setting' },
          h('div', null, h('div', { class: 'label', text: '播放设备' }), h('strong', { text: cfg.deviceName || '开始时自动找' })),
          h('button', { class: 'btn small', type: 'button', onclick: p.onChooseDevice, text: cfg.deviceName ? '换' : '选' }),
        ),
    ),
    // 在页面里放歌时，“开始”必须是点击里的第一件事：直接调用，不要包别的
    h('button', { class: 'btn primary wide big-btn', type: 'button', disabled: busy || !songCount, onclick: () => p.onStart(), text: busy ? '正在开始…' : '▶ 开始' }),
    h(
      'section',
      { class: 'card soft' },
      h('h3', { text: '每次交给小孩之前' }),
      h(
        'ol',
        { class: 'steps' },
        handover(local, demo).map((text) => h('li', { text })),
      ),
      h(
        'details',
        { class: 'more', 'data-key': 'guided' },
        h('summary', { text: '第一次用引导式访问？先这样设好' }),
        h(
          'ol',
          { class: 'steps' },
          h('li', { text: '打开 iPhone 的“设置”，点“辅助功能”（有的系统版本显示为“无障碍”，英文是 Accessibility）' }),
          h('li', { text: '拉到最下面，点“引导式访问”（Guided Access），把开关打开' }),
          h('li', { text: '点“密码设置”，设一个小孩不知道的密码' }),
          local && h('li', { text: '还是这一页，把管自动锁定的那一项（英文是 Display Auto-Lock）改成“永不”' }),
          h('li', { text: '回到这个页面，连按三下侧边按钮（有 Home 键的 iPhone 是连按三下 Home 键）。第一次先点左下角的“选项”（新系统里叫“会话设置”）：“触摸”要开着，小孩才点得了歌；“侧边按钮”“软件键盘”“动作”关掉。然后点右上角的“开始”' }),
        ),
        h('p', { class: 'muted small', text: '结束时再连按三下，输入密码。' }),
      ),
    ),
    h(
      'section',
      { class: 'card soft' },
      h('h3', { text: '陪着听的时候' }),
      h(
        'ul',
        { class: 'says' },
        h('li', null, '开始前说好：', h('b', { text: limit ? `“我们听 ${limit} 首，听完音乐盒就睡觉。”` : '“一首唱完，再听下一首。”' })),
        h('li', null, '想换歌的时候：', h('b', { text: '“想换歌，等这首唱完。不想听了，我们可以关掉。”' })),
        h('li', null, '点的歌来了：', h('b', { text: `“你点的《${sample}》来了！”` }), '说歌就好，不用夸“真有耐心”。'),
        h('li', { text: '哭闹得厉害就停，改天再来。连着两周越用越拧，就先收起来不用。' }),
      ),
      h('p', { class: 'muted small', text: '最好大人拿着手机，陪着一起听。' }),
    ),
    !demo &&
      h(
        'p',
        { class: 'foot' },
        p.expiresOn && h('span', { text: `登录有效期到 ${dateText(p.expiresOn)} · ` }),
        p.tokenUntil && h('span', { text: `令牌有效期到 ${dateText(p.tokenUntil)} · ` }),
        p.onReplaceToken && h('button', { class: 'link', type: 'button', onclick: p.onReplaceToken, text: '换令牌' }),
        p.onReplaceToken && ' · ',
        !files && h('button', { class: 'link', type: 'button', onclick: p.onSignOut, text: '退出登录' }),
        !files && ' · ',
        h('button', { class: 'link', type: 'button', onclick: p.onSwitch, text: '换一种放歌方式' }),
      ),
  );
}

// —— 小孩的画面 ——

function badgeText(view) {
  if (view.kind === 'paused') return '💤 休息一下';
  if (view.kind === 'poem') return '📜 唐诗时间';
  if (view.kind === 'song' && view.mine) return '🎵 你点的歌来了';
  return '';
}

const WAITING = { state: 'wait', title: '稍等一下…', sub: '', glyph: '…' };

// “下一首”那一栏说什么。说的都是接下来真会发生的事：中间要念诗就说念诗，不能点的时候说什么时候能点。
function nextCopy(view, problem) {
  if (view.kind === 'paused') return { state: 'wait', title: '休息一下', sub: '', glyph: '💤' };
  if (view.pick) {
    const sub = view.kind === 'poem' ? '诗念完就到它' : view.pick.poemUri ? '这首唱完，念一首诗，就到它' : '这首唱完就到它';
    return { state: 'picked', title: view.pick.name, sub, img: view.pick.img, glyph: '♪' };
  }
  switch (view.kind) {
    case 'song':
      if (view.last) return { state: 'last', title: '最后一首', sub: '唱完音乐盒就睡觉了', glyph: '🌙' };
      if (view.canPick) return { state: 'empty', title: '下一首听什么？', sub: '点一首，当下一首', glyph: '?' };
      if (view.opensIn > 0) return { state: 'later', title: '先听这一首', sub: '蜗牛爬到小旗子，再选下一首', glyph: '🎵' };
      return { state: 'wait', title: '马上换歌了', sub: '等下一首再选', glyph: '…' };
    case 'poem':
      return { state: 'poem', title: '唐诗时间', sub: '念完接着唱歌', glyph: '📜' };
    case 'other':
    case 'idle':
      if (!view.canStart) return WAITING;
      return problem && problem.kind === 'tap-to-play'
        ? { state: 'empty', title: '再点一下', sub: '点一首歌就开始', glyph: '▶' }
        : { state: 'empty', title: '点一首歌开始', sub: '', glyph: '▶' };
    default:
      return WAITING;
  }
}

// 这几种情况不用叫家长：过一会儿自己会好，或者小孩再点一下就行
const QUIET = new Set(['rate', 'network', 'tap-to-play']);

// songs：摆出来给小孩选的那几首。onTap 在点击里直接调用（在页面里放歌时，出声必须发生在点击的当下）。
export function kidScreen({ songs, onTap, onGear, demo }) {
  const img = h('img', { class: 'cover-img', alt: '', hidden: true });
  img.addEventListener('error', () => {
    img.hidden = true; // 露出底下的音符；换歌时会再试新的封面
  });
  const badge = h('div', { class: 'badge', hidden: true });
  // 演示接的是假的播放器，不会出声；不写出来的话，看的人只会觉得坏了
  const cover = h('div', { class: 'cover' }, h('div', { class: 'cover-blank', text: '♪' }), h('div', { class: 'cover-moon', text: '🌙' }), img, demo && h('div', { class: 'demo-tag', text: '🔇 演示 · 没有声音' }), badge);
  const name = h('div', { class: 'now-name' });
  const by = h('div', { class: 'now-by' });
  // 小旗子：蜗牛爬到这里，就可以选下一首了
  const flag = h('div', { class: 'road-flag', text: '🚩', hidden: true });
  const road = h('div', { class: 'road' }, h('div', { class: 'road-fill' }), flag, h('div', { class: 'road-home', text: '🏠' }), h('div', { class: 'road-walker', text: '🐌' }));
  // 一轮听几首：一首一个圆点，听到第几首就亮到第几个
  const dots = h('div', { class: 'dots', hidden: true });

  const thumb = h('div', { class: 'next-thumb' });
  const nextTitle = h('div', { class: 'next-title' });
  const nextSub = h('div', { class: 'next-sub' });
  const next = h('section', { class: 'next' }, thumb, h('div', { class: 'next-txt' }, nextTitle, nextSub), h('div', { class: 'next-lock', text: '🔒' }));

  // 摆得少（6 首以内）就一屏摆完、不滚动：每首歌的位置固定，小孩靠位置认
  const fit = songs.length <= 6;
  const cols = songs.length <= 4 ? 2 : 3;
  const tiles = new Map();
  const grid = h(
    'section',
    { class: `grid locked${fit ? ' fit' : ''}`, 'data-cols': fit && cols, 'data-rows': fit && Math.max(1, Math.ceil(songs.length / cols)) },
    songs.map((s) => {
      const tile = h(
        'button',
        { class: 'tile', type: 'button', onclick: () => onTap(s) },
        h('span', { class: 'tile-art' }, s.img ? picture(s.img, { loading: 'lazy', draggable: 'false' }, () => h('span', { class: 'tile-blank', text: '♪' })) : h('span', { class: 'tile-blank', text: '♪' })),
        h('span', { class: 'tile-name', text: s.name }),
      );
      tiles.set(s.uri, tile);
      return tile;
    }),
  );

  const help = h('button', { class: 'help', type: 'button', hidden: true, onclick: onGear, text: '🙋 请爸爸妈妈来看一下' });
  const gear = h('button', { class: 'gear', type: 'button', 'aria-label': '家长', onclick: onGear, text: '⚙︎' });
  const toast = h('div', { class: 'toast', hidden: true });
  const el = h('main', { class: 'kid' }, gear, toast, h('section', { class: 'now' }, cover, name, by, road, dots), next, grid, help);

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
    const done = view.kind === 'done';
    const n = nextCopy(view, problem);
    const round = view.round || null;
    set('kind', view.kind, (v) => {
      el.dataset.kind = v;
    });
    set('img', (item && item.img) || '', (v) => {
      img.hidden = !v;
      if (v) img.src = v;
      else img.removeAttribute('src');
    });
    set('name', done ? '音乐盒睡觉了' : item ? item.name : n.title, (v) => {
      name.textContent = v;
    });
    set('by', done ? (round ? `听完 ${round.total} 首啦` : '') : item ? item.by : '', (v) => {
      by.textContent = v;
    });
    set('frac', (view.dur ? Math.min(1, view.pos / view.dur) : 0).toFixed(3), (v) => road.style.setProperty('--f', v));
    set('flag', view.kind === 'song' && view.openAt > 0 && view.dur ? Math.min(1, view.openAt / view.dur).toFixed(3) : '', (v) => {
      flag.hidden = !v;
      if (v) flag.style.setProperty('--g', v);
    });
    set('round', round ? `${round.at}/${round.total}` : '', (v) => {
      dots.hidden = !v;
      dots.replaceChildren(...(round ? Array.from({ length: round.total }, (_, i) => h('span', { class: i < round.at ? 'dot on' : 'dot' })) : []));
    });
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
      thumb.replaceChildren(n.img ? picture(n.img, null, () => document.createTextNode(n.glyph)) : document.createTextNode(n.glyph));
    });
    set('locked', !(view.canPick || view.canStart), (v) => grid.classList.toggle('locked', v));
    set('playing', item && view.kind === 'song' ? item.uri : '', mark('is-playing'));
    set('picked', view.pick ? view.pick.uri : '', mark('is-picked'));
    set('help', !!problem && !QUIET.has(problem.kind), (v) => {
      help.hidden = !v;
    });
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

  return { el, update, announce };
}

// —— 家长验证：一道乘法题（引导式访问可能关了系统键盘，所以自己画数字键） ——

export function gate({ onPass }) {
  const a = 3 + Math.floor(Math.random() * 7);
  const b = 3 + Math.floor(Math.random() * 7);
  const answer = String(a * b);
  let typed = '';
  let wrong = 0;
  const output = h('div', { class: 'gate-out', text: '?' });

  function press(d) {
    typed = (typed + d).slice(0, 3);
    output.textContent = typed;
    if (typed === answer) {
      closeOverlay();
      onPass();
    } else if (typed.length >= answer.length) {
      typed = '';
      output.textContent = '?';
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
    h('div', { class: 'gate-q' }, h('span', { text: `${a} × ${b} = ` }), output),
    h(
      'div',
      { class: 'keys' },
      ['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((d) => key(d, () => press(d))),
      key('✕', closeOverlay),
      key('0', () => press('0')),
      key('⌫', () => {
        typed = typed.slice(0, -1);
        output.textContent = typed || '?';
      }),
    ),
  );
  return card;
}

// —— 家长面板 ——

export function parentPanel(p) {
  const { view, problem, device, deviceName, demo, local } = p;
  // 先关面板再做事。fn 是直接调用的，中间不等别的（“开始放歌”要发生在点击的当下）
  const run = (fn) => () => {
    closeOverlay();
    return fn ? fn() : undefined;
  };
  const done = view.kind === 'done';
  const playing = done ? '这一轮听完了，音乐盒在休息' : view.item ? `${view.item.name}${view.item.by ? ` · ${view.item.by}` : ''}` : '没有在播放';
  const round = view.round && !done ? `这一轮第 ${Math.max(1, view.round.at)} 首，共 ${view.round.total} 首` : '';
  // 声音实际在哪台设备上，以播放器报的为准；它没报就说我们让它在哪台上放的
  const name = (device && device.name) || deviceName;
  const live = view.kind === 'song' || view.kind === 'poem' || view.kind === 'other';
  const sound = demo
    ? '🔇 演示模式，没有声音'
    : !live
      ? ''
      : local
        ? '🔊 声音从这台手机直接出来'
        : name
          ? `🔊 声音在“${name}”上${device && device.volume === 0 ? '，但它的音量是 0' : ''}`
          : '';
  const hint = demo || !live ? '' : local ? '听不到？看看手机的音量、是不是开了静音、有没有连着蓝牙耳机或音箱。' : '听不到？先看是不是这台设备，再看它的音量、有没有连着蓝牙耳机或音箱。';
  const fresh = done || view.canStart; // 现在没有在放我们的歌：给一个“开始”的按钮

  return h(
    'div',
    { class: 'sheet-card panel' },
    h('div', { class: 'panel-head' }, h('h2', { text: '家长' }), h('button', { class: 'link', type: 'button', onclick: closeOverlay, text: '关闭' })),
    h('p', { class: 'muted small', text: [playing, round].filter(Boolean).join(' · ') }),
    sound && h('p', { class: 'sound', text: sound }),
    hint && h('p', { class: 'muted small', text: hint }),
    problemBox(problem, {
      retry: run(p.actions.retry),
      relogin: run(p.actions.relogin),
      token: run(p.actions.token),
      reload: p.actions.reload,
      chooseDevice: (d) => run(() => p.actions.chooseDevice(d))(),
    }),
    h(
      'div',
      { class: 'row' },
      fresh
        ? h('button', { class: 'btn primary', type: 'button', onclick: run(p.onAgain), text: done ? '▶ 再听一轮' : '▶ 开始放歌' })
        : view.kind === 'paused'
          ? h('button', { class: 'btn primary', type: 'button', onclick: run(p.onResume), text: '▶ 继续' })
          : h('button', { class: 'btn', type: 'button', onclick: run(p.onPause), text: '⏸ 暂停' }),
      !fresh && h('button', { class: 'btn', type: 'button', onclick: run(p.onSkip), text: '⏭ 跳过这一首' }),
      demo && !fresh && h('button', { class: 'btn', type: 'button', onclick: run(p.onFastForward), text: '⏩ 快进' }),
    ),
    !demo && !local && h('p', { class: 'muted small', text: '暂停久了 Spotify 会在后台睡着，要先打开它才能继续。' }),
    h('button', { class: 'btn danger wide', type: 'button', onclick: run(p.onEnd), text: '⏹ 结束，回到家长首页' }),
  );
}

// —— 家长：选声音从哪台设备出来（Spotify） ——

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
      list.replaceChildren(h('div', { class: 'card warn' }, problemText(problemCopy(toProblem(e)))));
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

// —— 自己的音频文件 ——

// 给家长看的一句话（歌单管理里用，不带按钮）
export function problemSentence(problem) {
  const copy = problemCopy(problem);
  return [copy.title, copy.body].filter(Boolean).join('。');
}

const clockText = (ms) => {
  const sec = Math.round((ms || 0) / 1000);
  return sec > 0 ? `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}` : '';
};

export function sizeText(bytes) {
  const mb = (bytes || 0) / (1024 * 1024);
  if (mb >= 100) return `${Math.round(mb)} MB`;
  if (mb >= 1) return `${mb.toFixed(1)} MB`;
  return `${Math.max(1, Math.round((bytes || 0) / 1024))} KB`;
}

// stage：'loading' | 'failed'
export function filesScreen({ stage, problem, onRetry, onSwitch }) {
  const body =
    stage === 'loading'
      ? h('section', { class: 'card' }, h('h2', { text: '正在打开歌单…' }))
      : h(
          'div',
          { class: 'card warn' },
          h('strong', { text: '这个浏览器不让把歌存下来' }),
          h('p', { text: '多半是开着“无痕浏览”，或者浏览器的存储被关掉了。换成普通的窗口再打开；在 iPhone 上，最好用装到主屏幕的那个图标。' }),
          problem && problem.detail && problem.detail !== problem.kind && h('p', { class: 'muted small detail', text: problem.detail }),
          h('div', { class: 'row' }, h('button', { class: 'btn primary', type: 'button', onclick: onRetry, text: '再试一次' })),
        );
  return page(brand(TAGLINE), body, h('p', { class: 'foot' }, h('button', { class: 'link', type: 'button', onclick: onSwitch, text: '换一种放歌方式' })));
}

// 没加进来的文件，各是什么原因
const WHY = {
  dup: () => '已经加过了',
  'dup-other': (r) => `已经在“${r.other}”里了（一个文件只能放一边）`,
  format: () => '不是这台手机放得了的音频',
  big: () => '太大了（一个文件最多 64 MB）',
  empty: () => '是空的',
  unreadable: () => '读不出来。要是它在 iCloud 云盘里，先到“文件”里点它一下，等它下载完再选',
  full: () => '手机的存储空间不够，没加进去',
  storage: () => '没能存进去',
};

const nameList = (names) => (names.length > 4 ? `${names.slice(0, 4).join('、')} 等 ${names.length} 个` : names.join('、'));

// 加完以后说清楚：加了几首，哪些没加、为什么。report：{ added, broken: [歌名], skipped: [{ name, why }], other }
function importReport(report) {
  const groups = new Map();
  for (const { name, why } of report.skipped) {
    if (!groups.has(why)) groups.set(why, []);
    groups.get(why).push(name);
  }
  const good = report.added - report.broken.length;
  const nothing = !report.added && !report.skipped.length;
  return h(
    'div',
    { class: `card ${report.skipped.length || report.broken.length ? 'warn' : 'ok'}` },
    h('strong', { text: nothing ? '没有选中文件' : good > 0 ? `✅ 加了 ${good} 首` : '一首都没加进来' }),
    report.broken.length > 0 &&
      h('p', { text: `${nameList(report.broken)}：收下了，但这台手机放不出来（多半带着版权保护），不会摆给小孩。可以点它旁边的 ▶ 再试试，或者删掉。` }),
    [...groups].map(([why, names]) => h('p', { text: `${nameList(names)}：${(WHY[why] || WHY.storage)(report)}。` })),
  );
}

// 家长：管理存在手机上的歌（或唐诗）
// p：{ list: 'songs' | 'poems', ios, rows: [{ id, name, img, dur, size, broken, shelf }], total: { count, bytes }, volatile, report, notice,
//      onBack, onBless(), onAdd(files, say), onPreview(id, onStop) -> Promise<{ ok, row, text }>, onStopPreview(), onMove(id, ±1), onEdit(id) }
export function libraryScreen(p) {
  const songs = p.list === 'songs';
  const status = h('p', { class: 'muted small status', text: p.notice || '' });

  // 不写 accept：iPhone 上写了 audio/* 反而选不了 mp3（WebKit 的老毛病），所以什么都让选，是不是音频我们自己看内容
  const input = h('input', { class: 'file-input', type: 'file', multiple: true, tabindex: '-1' });
  // 点"添加"的这一下，顺便让试播放器领好资格（见 files.js 的 makeProbe）
  const add = h('label', { class: 'btn primary wide big-btn file-btn', onclick: () => p.onBless() }, songs ? '＋ 添加歌曲' : '＋ 添加唐诗', input);
  input.addEventListener('change', () => {
    const files = Array.from(input.files || []);
    input.value = '';
    if (!files.length) return;
    input.disabled = true;
    add.classList.add('busy');
    status.textContent = `正在加 ${files.length} 个文件…`;
    p.onAdd(files, (text) => {
      status.textContent = text;
    });
  });

  // 试听：同时只放一首
  let playing = null;
  const unmark = () => {
    if (!playing) return;
    playing.textContent = '▶';
    playing.classList.remove('on');
    playing = null;
  };
  const subText = (row) => (row.broken ? '⚠ 放不出来 · 点 ▶ 再试试' : [clockText(row.dur), sizeText(row.size)].filter(Boolean).join(' · '));
  const blank = () => h('span', { class: 'lrow-art blank', text: '♪' });

  const last = p.rows.reduce((at, row, i) => (row.shelf ? i : at), -1);
  const shelved = p.rows.filter((r) => r.shelf).length;
  const list = h(
    'div',
    { class: 'llist' },
    p.rows.map((row, i) => {
      const sub = h('span', { class: 'muted small', text: subText(row) });
      const play = h('button', { class: 'lbtn', type: 'button', 'aria-label': `试听 ${row.name}`, text: '▶' });
      const el = h(
        'div',
        { class: `lrow${row.broken ? ' broken' : ''}` },
        h(
          'button',
          { class: 'lrow-main', type: 'button', onclick: () => p.onEdit(row.id) },
          row.img ? picture(row.img, { class: 'lrow-art', loading: 'lazy' }, blank) : blank(),
          h('span', { class: 'lrow-txt' }, h('strong', { text: row.name }), sub),
        ),
        play,
        h('button', { class: 'lbtn', type: 'button', 'aria-label': '往前挪', disabled: i === 0, onclick: () => p.onMove(row.id, -1), text: '↑' }),
        h('button', { class: 'lbtn', type: 'button', 'aria-label': '往后挪', disabled: i === p.rows.length - 1, onclick: () => p.onMove(row.id, 1), text: '↓' }),
      );
      play.addEventListener('click', () => {
        if (playing === play) return p.onStopPreview();
        unmark();
        playing = play;
        play.textContent = '■';
        play.classList.add('on');
        status.textContent = '';
        // 直接调用，中间不等别的：试听的声音要在点击的当下发出
        return p
          .onPreview(row.id, () => {
            if (playing === play) unmark();
          })
          .then((res) => {
            if (!res) return;
            if (!res.ok && playing === play) unmark();
            if (res.row) {
              el.classList.toggle('broken', !!res.row.broken);
              sub.textContent = subText(res.row);
            }
            if (res.text) status.textContent = res.text;
          });
      });
      // 摆给小孩的和先不摆的，中间画一条线
      return i === last && i < p.rows.length - 1 ? [el, h('p', { class: 'ldivider', text: `↑ 上面 ${shelved} 首摆给小孩选 · 下面的先不摆` })] : el;
    }),
  );

  return page(
    h('header', { class: 'bar' }, h('button', { class: 'link', type: 'button', onclick: p.onBack, text: '‹ 返回' }), h('span')),
    h('h2', { class: 'big', text: songs ? '小孩的歌' : '唐诗' }),
    h('p', {
      class: 'muted',
      text: songs
        ? '排在最前面的几首摆给小孩选，用 ↑ ↓ 调顺序。点一首可以改名字、换图。'
        : '每首歌唱完，从这里随机念一首。可以用“语音备忘录”自己念几首录下来。点一首可以改名字、换图。',
    }),
    add,
    h('p', { class: 'muted small', text: p.ios ? '点了以后选“选取文件”，在“文件”里点一首就加进来。想一次加好几首：先点右上角的“选择”（可能收在 ··· 里），勾好再点“打开”。' : '可以一次选好几个文件。' }),
    status,
    p.report && importReport(p.report),
    list,
    !p.rows.length && h('p', { class: 'muted', text: songs ? '还没有歌。' : '还没有唐诗。不加也可以，只听歌。' }),
    h(
      'details',
      { class: 'more card soft', 'data-key': 'files-how', open: !p.rows.length },
      h('summary', { text: '歌的文件从哪来？' }),
      h(
        'ul',
        { class: 'says' },
        h('li', { text: '电脑里有歌的文件（MP3、M4A）：用“隔空投送”发到这台 iPhone（它问用什么打开时选“文件”），或者放进 iCloud 云盘，然后在“文件”里就能找到。' }),
        h('li', { text: '微信里收到的音频文件：点开它，点右上角的 ···，选“用其他应用打开”，再选“存储到‘文件’”。邮件里的：点开附件，点“分享”按钮，选“存储到‘文件’”。' }),
        h('li', { text: '自己录：用 iPhone 自带的“语音备忘录”录一段（念唐诗、唱儿歌都行），录完点 ···，选“存储到‘文件’”（没看到就先点“共享”）。' }),
      ),
      h('p', { class: 'muted small', text: '放得出来：MP3、M4A、WAV、AIFF、FLAC 这些没有保护的文件。放不出来：Apple Music、Spotify、QQ 音乐、网易云这些 app 里下载的歌（带版权保护，文件也拿不出来）。' }),
    ),
    h('p', { class: 'foot', text: p.total.count ? `歌和唐诗一共 ${p.total.count} 首 · ${sizeText(p.total.bytes)}，都存在这台手机上，不会上传到任何地方。` : '加进来的文件只存在这台手机上，不会上传到任何地方。' }),
    p.volatile &&
      h('div', { class: 'card warn' }, h('strong', { text: '现在是在 Safari 里用' }), h('p', { text: '在这里加的歌，7 天不打开这个页面就可能被系统清掉。把它“添加到主屏幕”，在主屏幕的图标里加歌，就不会。' })),
  );
}

// 家长：改一首歌的名字、图，试听，或者删掉它
// p：{ row: { id, name, img, broken, emoji, canRestore }, emojis, notice,
//      onRename(name), onPhoto(file), onEmoji(emoji), onCover(), onPreview(onStop) -> Promise<{ ok, text }>, onStopPreview(), onDelete() }
export function songEditor(p) {
  const { row } = p;
  const note = h('p', { class: 'small warn-text', text: p.notice || '', hidden: !p.notice });
  const say = (text) => {
    note.textContent = text || '';
    note.hidden = !text;
  };

  const name = h('input', { class: 'field plain', type: 'text', value: row.name, maxlength: '60', enterkeyhint: 'done', autocapitalize: 'off', autocorrect: 'off', 'aria-label': '歌名' });
  const save = h('button', { class: 'btn small primary', type: 'button', disabled: true, text: '改名' });
  const changed = () => !!name.value.trim() && name.value.trim() !== row.name;
  const commit = () => changed() && p.onRename(name.value);
  name.addEventListener('input', () => {
    save.disabled = !changed();
  });
  name.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    name.blur();
    commit();
  });
  save.addEventListener('click', commit);

  const photo = h('input', { class: 'file-input', type: 'file', accept: 'image/*', tabindex: '-1' });
  photo.addEventListener('change', () => {
    const file = photo.files && photo.files[0];
    photo.value = '';
    if (file) p.onPhoto(file);
  });

  const play = h('button', { class: 'btn', type: 'button', text: '▶ 试听' });
  let on = false;
  const off = () => {
    on = false;
    play.textContent = '▶ 试听';
  };
  play.addEventListener('click', () => {
    if (on) return p.onStopPreview();
    on = true;
    play.textContent = '■ 停下';
    say('');
    // 直接调用：试听的声音要在点击的当下发出
    return p.onPreview(off).then((res) => {
      if (res && !res.ok) off();
      if (res && res.text) say(res.text);
    });
  });

  const remove = h('div', { class: 'row' });
  const askRemove = () =>
    remove.replaceChildren(
      h('span', { class: 'small confirm', text: '真的删除？' }),
      h('button', { class: 'btn small danger', type: 'button', onclick: () => p.onDelete(), text: '删除' }),
      h('button', { class: 'btn small', type: 'button', onclick: resetRemove, text: '不删' }),
    );
  function resetRemove() {
    remove.replaceChildren(h('button', { class: 'btn small danger', type: 'button', onclick: askRemove, text: '删除这一首' }));
  }
  resetRemove();

  const blank = () => h('span', { class: 'editor-art blank', text: '♪' });
  return h(
    'div',
    { class: 'sheet-card panel editor' },
    h('div', { class: 'panel-head' }, h('h2', { text: '这一首' }), h('button', { class: 'link', type: 'button', onclick: closeOverlay, text: '关闭' })),
    h('div', { class: 'editor-top' }, row.img ? picture(row.img, { class: 'editor-art' }, blank) : blank(), h('div', { class: 'editor-name' }, name, h('div', { class: 'row' }, save, play))),
    row.broken && h('p', { class: 'small warn-text', text: '⚠ 这台手机放不出这个文件，没有摆给小孩。点“试听”再试一次；还是不行就删掉，换一个文件。' }),
    note,
    h('div', { class: 'label', text: '格子上的图' }),
    h('div', { class: 'row' }, h('label', { class: 'btn small file-btn' }, '从照片里选', photo), row.canRestore && h('button', { class: 'btn small', type: 'button', onclick: () => p.onCover(), text: '用文件自带的封面' })),
    h(
      'div',
      { class: 'emos', role: 'group', 'aria-label': '选一个图案' },
      p.emojis.map((e) => h('button', { class: 'emo', type: 'button', 'aria-pressed': String(e === row.emoji), onclick: () => e !== row.emoji && p.onEmoji(e), text: e })),
    ),
    remove,
  );
}
