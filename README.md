# 一首一首

给小孩用的 Spotify 点歌页面。小孩可以点歌，但点的歌只会排成“下一首”，当前这首必须放完；每首歌放完自动插一首唐诗。

![三个画面：歌在放、点好了下一首、唐诗时间](docs/preview.png)

## 规则

- 歌在放的时候，小孩点一首，它就成为“下一首”。之后再怎么点都没用，直到点的那首开始放。
- 唐诗在放的时候不能点歌。
- 没有暂停、没有切歌、没有进度条。这些只在家长面板里（右上角齿轮，要答一道乘法题）。
- 整个顺序交给 Spotify 自己放：开始时把“歌、唐诗、歌、唐诗……”一次交过去，小孩点的歌用 Spotify 的队列插到当前这首后面。所以锁屏以后、页面睡着了，顺序也不会乱。

这个页面只是遥控器，声音来自手机上的 Spotify app。它拦不住小孩退出去直接开 Spotify，所以**必须配合 iPhone 的引导式访问**把手机锁在这个页面里。

## 先看演示

不用登录，用的是假的 Spotify，歌只有二三十秒：<https://kai622-byte.github.io/yishou/?demo>

家长面板里有“快进到快放完”，不用干等。想在电脑上本地跑：`npm run serve`，然后打开 `http://127.0.0.1:5173/?demo`。

## 用真的 Spotify

网页放在 GitHub Pages 上：<https://kai622-byte.github.io/yishou/>。另外需要放歌的那个 Spotify 账号是 Premium。

1. **Spotify 后台建 app**：用放歌的那个账号登录 <https://developer.spotify.com/dashboard>，Create app，API 选 Web API。Redirect URI 填 `https://kai622-byte.github.io/yishou/`，要一字不差（包括结尾的 `/`）。把 Client ID 填进 `js/config.js`，或者到手机上再粘贴。
   - 如果建 app 的账号和放歌的账号不是同一个：在 app 的 User Management 里加上放歌账号的邮箱，而且建 app 的账号也得是 Premium。
2. **在 Spotify 里准备两个歌单**：一个放小孩的歌，一个放唐诗（可以没有）。
3. **iPhone 上**：用 Safari 打开上面的网址 → 连接 Spotify → 按提示“添加到主屏幕” → 从主屏幕打开，选歌单。
4. **设好引导式访问**（只做一次）：设置 → 无障碍 → 引导式访问，打开并设密码。

想先在电脑上试：Redirect URI 再登记一个 `http://127.0.0.1:5173/`，`npm run serve` 后在浏览器里打开它，电脑上的 Spotify 就是播放设备。

换个地方放也行（Cloudflare Pages、Netlify 之类）：整个目录原样放上去，没有构建步骤；Redirect URI 换成新地址，连接页上会显示该填什么。

## 每次交给小孩之前

1. 打开 Spotify 随便放一首歌，让它醒着。
2. 打开“一首一首”，点“开始”。
3. 连按三下侧边按钮，开启引导式访问。结束时再连按三下，输密码。

## 已知的限制

- **Spotify 停下来就会睡着。** iPhone 上的 Spotify 在后台暂停几秒到几分钟后就遥控不到了，只能回到 Spotify 里把它叫醒，而引导式访问不让切 app。所以这里的设计是一直放、不停。家长面板里的“暂停”停久了，要先退出引导式访问、打开 Spotify，才能继续。
- **登录半年要重来一次。** Spotify 的登录从授权那天起 180 天失效。
- **耳机上的按键还是能切歌**，这个页面和引导式访问都管不到。
- **唐诗建议用普通曲目**，不要用播客单集：播客单集能不能放进这种播放列表，没有对着真的 Spotify 试过。
- **Spotify 的开发者条款**不允许面向儿童的产品。自己家里用是一回事，不要推广给别人用。网页地址是公开的，但别人打开也用不了你的 Spotify：登录信息只存在你自己的手机里，页面也标了不让搜索引擎收录。
- 它会改动这个账号的随机播放、循环播放设置，也会往队列里加歌。

## 没有在真机上验证过的部分

规则和 Spotify 请求的格式都有测试（`npm test`），界面在桌面浏览器里按手机尺寸走过一遍。但下面这些只能在真的 iPhone + 真的 Spotify 上确认：

- 在主屏幕 app 里直接登录 Spotify。iOS 有时会把登录页开在独立的小窗口里，登录结果回不来。所以上面的步骤是先在 Safari 里登录再添加到主屏幕（登录信息靠 cookie 带过去，iOS 17.2 起支持）。
- 引导式访问锁在这个页面时，后台的 Spotify 是否一直保持可遥控。
- 唐诗和点的歌分两次入队，Spotify 不保证并发指令的顺序；代码里隔了不到半秒。

## 文件

```
index.html  manifest.webmanifest  css/app.css  icons/
js/engine.js      规则（纯函数）
js/controller.js  把点歌翻译成对 Spotify 的指令
js/spotify.js     真的 Spotify Web API        js/mock.js  演示和测试用的假 Spotify
js/auth.js        登录（PKCE）                js/store.js 本地存储
js/ui.js  js/main.js  界面
test/             npm test
```
