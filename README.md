# 一首一首

给两三岁小孩用的点歌页面。小孩可以自己点歌，但点的歌只会排成“下一首”，当前这首要唱完才换。

可以接 **Apple Music**（歌直接从这个页面放出来）或 **Spotify**（这个页面当遥控器，声音从 Spotify app 出来）。

![三个画面：先听这一首、点好了下一首、音乐盒睡觉了](docs/preview.png)

## 规则

- **摆出来的歌少而固定。** 默认只摆歌单最前面的 4 首，位置每天一样，小孩靠位置和封面认歌。
- **快唱完才可以点下一首。** 默认是最后 30 秒：进度条上有一面小旗子，蜗牛爬到旗子，格子亮起来，才点得动。点得晚，等得就短。
- **点了就定了。** 点的那首一定是下一首，之后再怎么点都没用，直到它开始唱。
- **一轮听 3 首。** 上面有三个圆点，听到第几首亮到第几个。最后一首不再点下一首，唱完“音乐盒睡觉了”，画面上什么都点不动。再听一轮要家长来开。
- **唐诗默认关着。** 打开以后每首歌唱完念一首，画面上会老实说“这首唱完，念一首诗，就到它”。
- 没有暂停、切歌、进度条。这些只在家长面板里（右上角齿轮，要答一道乘法题）。

摆几首、什么时候可以点、一轮几首、要不要唐诗，都在家长首页上改。建议从默认值开始，顺了再放宽。

它拦不住小孩退出去直接开音乐 app，所以**要配合 iPhone 的“引导式访问”**把手机锁在这个页面里。

## 先看演示

<https://kai622-byte.github.io/yishou/?demo>

不用登录。演示接的是假的播放器，**没有声音**，只看画面和规则。歌只有一分钟左右，家长面板里有“快进”。想在电脑上本地跑：`npm run serve`，然后打开 `http://127.0.0.1:5173/?demo`。

## 用 Apple Music

### 要准备什么

- **一个有 Apple Music 订阅的 Apple 账户。** 不必是小孩用的那台手机自己的账户，登录时用谁的都行。
- **Apple Developer Program 会员**（个人就行，美国是每年 99 美元，其他地区按当地价格）。Apple 规定放 Apple Music 的网页要带一个“开发者令牌”，只有开发者账号签得出来。没有别的办法绕过去。
- 一台装了 [Node.js](https://nodejs.org/)（18 或更新）的电脑，用来签令牌。

### 第一步：在电脑上准备令牌（懂电脑的人做，半年一次）

1. 加入 [Apple Developer Program](https://developer.apple.com/programs/)。
2. 登录 <https://developer.apple.com/account>，进 **Certificates, Identifiers & Profiles**：
   - **Identifiers** → 点 **+** → 选 **Media IDs** → Continue → 填一个描述（比如 `yishou`）和一个标识符（比如 `media.com.你的名字.yishou`）→ 勾上要用的服务（MusicKit）→ Continue → Register。
   - **Keys** → 点 **+** → 起个名字 → 勾上 **Media Services**（要先有上面那个 Media ID，这一项才勾得上；旁边如果有 Configure，点进去选中那个 Media ID）→ Continue → 确认（按钮写的是 Confirm 或 Register）→ **Download**。
   - 下载到的文件叫 `AuthKey_XXXXXXXXXX.p8`，**只能下载这一次**。它是私钥：收好，不要发给任何人，不要放进 git（这个仓库的 `.gitignore` 已经把 `*.p8` 排除了）。文件名里那 10 位就是 Key ID。
3. 找到 **Team ID**（10 位）：登录后点 **Membership details** 就能看到。
4. 下载这个仓库，在里面运行：

   ```
   node tools/apple-token.mjs --key ~/Downloads/AuthKey_XXXXXXXXXX.p8 --team 你的TeamID
   ```

   它在本机签好令牌（不联网），打印出一条链接，形如 `https://kai622-byte.github.io/yishou/#am=eyJ…`。

Apple 自己的说明：[登记 Media ID 和建 Key](https://developer.apple.com/help/account/capabilities/create-a-media-identifier-and-private-key/)、[建私钥](https://developer.apple.com/help/account/keys/create-a-private-key)、[找 Key ID](https://developer.apple.com/help/account/keys/get-a-key-identifier)、[找 Team ID](https://developer.apple.com/help/glossary/team-id)。

### 第二步：在小孩用的 iPhone 上

1. 把那条链接发到这台 iPhone 上，**用 Safari 打开**（从微信之类的 app 里点开的话，页面会提示换到 Safari）。
2. 点“登录 Apple Music”，在弹出来的 Apple 窗口里用**有订阅的那个 Apple 账户**登录。Apple 可能把 6 位验证码发到那个账户的其他设备上。
3. 按提示“添加到主屏幕”，以后只用主屏幕上的那个图标。
4. 选小孩的歌单。这里列的是登录的那个账户**资料库里**的歌单：在那个账户的 Apple Music 里建一个歌单，把歌加进去，并且那台设备的“设置”里“音乐”的“同步资料库”要开着（歌单才会传到云端）。摆给小孩选的是歌单最前面的几首。
5. 设好引导式访问（见下面），其中管自动锁定的那一项选“永不”。

### 用 Apple Music 要知道的事

- **同一个账户同一时间只能一台设备放歌。** 个人订阅就是这样：小孩在听的时候，订阅人自己的手机一放歌，小孩这边就停（页面会说“这个账户正在别的设备上放歌”），反过来也一样。家庭订阅里每个成员用各自的 Apple 账户，互不影响。
- **页面要开着、屏幕要亮着。** 歌是这个页面自己放的，屏幕一锁，唱完当前这首就接不上下一首。页面会尽量让屏幕保持常亮，另外请在引导式访问的设置里把自动锁定关掉。
- **令牌半年到期。** Apple 规定最长 6 个月。到期前 3 周家长首页会提醒。重新运行一次上面的命令，把新链接复制下来，在家长首页最下面点“换令牌”粘贴进去（主屏幕上的图标和 Safari 各存各的，在 Safari 里点开新链接管不到主屏幕上那个）。
- **链接里带着令牌。** 令牌里写明只给这个网址用，半年后自动作废。它不是 Apple 账户的密码，拿到它登录不了任何人的账户，最多是冒用你的开发者身份去查 Apple Music 的曲库。页面打开后会把它从地址栏里拿掉，存在这台手机上。别把链接贴到公开的地方；万一泄露了，到 Apple 后台的 Keys 里把那个 Key 撤销（Revoke），再建一个新的。
- 登录以后，这个页面能读到那个账户的歌单，并用它的订阅放歌。
- **主屏幕上的图标放不出歌的话**，退一步：在 Safari 里打开，到“添加到主屏幕”那一步点最下面的“不装，直接在浏览器里用”。引导式访问照样能锁住 Safari，只是开启的时候要用手指把地址栏和工具栏那两条圈起来禁用。

## 用 Spotify

1. **Spotify 得是 Premium。** 免费版不能遥控播放，建 app 的账号也必须是 Premium。
2. **在 Spotify 后台建一个 app**（只做一次）：用放歌的那个账号登录 <https://developer.spotify.com/dashboard>，点 Create app。App name 和 App description 随便填；Redirect URI 填 `https://kai622-byte.github.io/yishou/`，要一字不差（包括结尾的 `/`）；勾上同意条款，Save。然后复制 Client ID。
3. **在 iPhone 的 Safari 里**打开 <https://kai622-byte.github.io/yishou/>，选 Spotify，粘贴 Client ID，连接，按提示“添加到主屏幕”，再从主屏幕打开，选歌单。
4. 设好引导式访问（见下面）。

第 2 步是英文后台，可以替家人做完，再发一条带 Client ID 的链接，对方打开后只有一个“连接 Spotify”按钮：

```
https://kai622-byte.github.io/yishou/?client_id=这里换成ClientID
```

用自己的账号建 app 的话，自己的账号也得是 Premium，还要在 app 的 User Management 里加上对方的姓名和 Spotify 邮箱（最多 5 人，邮箱要和 Spotify 账号的一字不差）。Client ID 不是密码（登录用的是 PKCE，没有 Client Secret），放在链接里或者写进 `js/config.js` 都可以。

用 Spotify 要知道的事：

- **Spotify 停下来就会睡着。** iPhone 上的 Spotify 在后台暂停一会儿就遥控不到了，只能回到 Spotify 里把它叫醒，而引导式访问不让切 app。所以每次开始前先打开 Spotify 随便放一首歌；家长面板里的“暂停”停久了，也要先退出引导式访问、打开 Spotify 才能继续。
- 账号下不止一台设备开着 Spotify 时，第一次会问用哪一台，以后只用那一台，不会悄悄换到别的设备上放。要换设备：家长首页的“播放设备 → 换”。
- 登录 180 天后要重新连一次。它会改动这个账号的随机播放、循环播放设置，也会往队列里加歌。
- 唐诗建议用普通曲目，不要用播客单集：播客单集能不能放进这种播放列表，没有对着真的 Spotify 试过。
- Spotify 的开发者条款不允许面向儿童的产品。自己家里用是一回事，不要推广给别人用。
- 想先在电脑上试：Redirect URI 再登记一个 `http://127.0.0.1:5173/`，`npm run serve` 后在浏览器里打开它，电脑上的 Spotify 就是播放设备。

## 引导式访问（只设一次）

1. iPhone 的“设置”→“辅助功能”（有的系统版本显示为“无障碍”）→ 拉到最下面的“引导式访问”，打开。
2. 点“密码设置”，设一个小孩不知道的密码。
3. 用 Apple Music 的话：同一页里管自动锁定的那一项（英文是 Display Auto-Lock）选“永不”。
4. 打开“一首一首”，连按三下侧边按钮（有 Home 键的 iPhone 是连按三下 Home 键）。第一次先点左下角的“选项”（新系统里叫“会话设置”）：**“触摸”要开着**，小孩才点得了歌；“侧边按钮”“软件键盘”“动作”关掉。然后点右上角的“开始”。

结束时再连按三下，输入密码。

顺带一提：引导式访问只是把手机锁在一个 app 里，不管 app 里面能点什么。直接锁在 Spotify 或 Apple Music 自己的 app 里，小孩照样能切歌，除非把“触摸”整个关掉。

## 每次交给小孩之前

- Apple Music：打开“一首一首”，点“开始”，听到歌声，连按三下侧边按钮开启引导式访问。
- Spotify：先打开 Spotify 随便放一首歌，再回到“一首一首”点“开始”，然后开启引导式访问。

## 陪着听的时候

最好大人拿着手机，陪着一起听。几句现成的话：

- 开始前说好：“我们听 3 首，听完音乐盒就睡觉。”
- 想换歌的时候：“想换歌，等这首唱完。不想听了，我们可以关掉。”
- 点的歌来了：“你点的《小星星》来了！”说歌就好，不用夸“真有耐心”。
- 哭闹得厉害就停，改天再来。连着两周越用越拧，就先收起来不用。

这个页面能做的只是把“等一下”变得短、看得见、每次都兑现。它不会让小孩变得有耐心，也不记录、不打分。

## 听不到声音？

- 演示模式本来就没有声音。
- Apple Music：声音从这台手机直接出来。看音量、有没有开静音、有没有连着蓝牙耳机或音箱；页面提示“再点一下”就再点一下（iPhone 只在手指点下去的那一刻才让网页出声）。每首只响 30 秒是试听，说明登录的账户没有订阅或者登录失效了。
- Spotify：声音从 Spotify 出来，不是从这个页面。点“开始”后屏幕上方会显示“声音在××上”。

## 登录信息存在哪

- 网页地址是公开的，但别人打开也用不了你的账户：登录信息只存在你自己的手机上。
- 为了把登录带进主屏幕 app，登录信息另存了一份 cookie。cookie 会随着请求发给放这个网页的服务器（现在是 GitHub Pages）；除此之外只发给 Apple 或 Spotify。介意的话，把整个目录放到自己的服务器上用。
- 页面自己不统计、不上报任何东西（页面的安全策略只允许它连 Apple 和 Spotify），也标了不让搜索引擎收录。

## 没有在真机上验证过的部分

规则、排队的顺序、和两家接口对接的格式都有自动测试（`npm test`）。界面在桌面 Chrome 里按手机尺寸走过两遍：演示的全过程，和 Apple Music 从点开链接到一轮听完的全过程（Apple 的播放器用假的顶替）。真的 Apple 播放器（MusicKit）确认能在这个页面的安全策略下加载和配置，排队、换歌、循环、停止这些行为是对着它的源码核对的。Spotify 的连接页这一版只看过它能正常显示。

但写这些的时候手上没有 Apple 开发者令牌，也没有真的 iPhone，下面这些**没有试过**：

- Apple Music 真的放出声音、登录窗口真的弹出来并把结果送回来。
- 从主屏幕的图标里放歌（它和 Safari 是同一个内核，但各存各的）。登录靠 cookie 带过去（iOS 17.2 起才会把 cookie 带进主屏幕 app），带不过去就得在那里面再登录一次，那个弹出窗口行不行也没试过。
- 屏幕常亮在主屏幕 app 里管不管用；引导式访问下屏幕会不会自己锁。
- 锁屏、控制中心和耳机上的“下一首”。Apple Music 这边页面已经把它们换成“按了没用”，但系统认不认没试过；Spotify 这边管不到。
- Spotify 这边：在主屏幕 app 里直接登录、引导式访问时后台的 Spotify 是否一直可遥控、唐诗和点的歌分两次入队的先后。

第一次用的时候请大人自己先完整走一遍。出错时，家长看到的说明下面有一行小字（Apple 给的错误代码），照着它查原因最快。

## 给改代码的人

和 Apple 的播放器（MusicKit on the Web v3）对接时，下面几件事是读它的源码确认的，文档里没有写：

- **一次调用里不能有重复的歌。** `setQueue`、`playNext`、`playLater` 内部按歌的编号建表，同一个编号出现两次会互相覆盖，队列的长度和顺序就都不对了。所以一轮里有重复的歌时，列表被切成几段没有重复的，第一段用 `setQueue`，后面的用 `playLater` 接在队尾（`js/apple.js` 的 `uniqueRuns`）。
- **“可以出声”的资格是点击当下领的。** iPhone 只让手指点击当下碰过的播放器出声。MusicKit 的 `deferPlayback()` 会趁这一下备好一批播放器，之后放歌用的那一个就从里面拿。所以每个可能引出播放的点击，第一件事都是它（`bless`），中间不能先等网络。这一下要是错过了，页面会说“再点一下”，下一次点击直接播放已经排好的队。
- **出错多半不往外抛。** `play()` 遇到的大部分错误 MusicKit 自己吞掉，只弹它自己的对话框。对话框已经关掉了（`suppressErrorDialog`），具体的错误是接在它内部的 `_handlePlaybackError` 上拿到的；这个内部方法哪天没有了，报错会变笼统，别的不受影响。
- **队列放完会自动接别的歌**，除非关掉 `autoplayEnabled`。每次排队前后都关一次。
- 主屏幕 app 和 Safari 的存储是分开的，只有 cookie 会在“添加到主屏幕”时带过去。所以选了哪家、Apple 的令牌和登录都另存了一份 cookie。

## 文件

```
index.html  manifest.webmanifest  css/app.css  icons/
js/engine.js      规则（纯函数）
js/controller.js  把点歌翻译成对播放器的指令
js/apple.js       Apple Music（MusicKit on the Web）
js/spotify.js     Spotify Web API            js/auth.js   Spotify 登录（PKCE）
js/mock.js        演示和测试用的假播放器        js/store.js  本地存储
js/config.js      可以预先填好 Spotify 的 Client ID
js/ui.js  js/main.js  界面
tools/apple-token.mjs  签 Apple 的开发者令牌
test/             npm test
```

没有构建步骤，整个目录原样放到任何静态网站上都能用（GitHub Pages、Cloudflare Pages、Netlify）。换了网址的话：Spotify 的 Redirect URI 换成新地址；Apple 的令牌用 `--site 新地址` 重新签。
