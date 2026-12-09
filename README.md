# AI HOT Notifier

Chrome 浏览器扩展，通过 [aihot.news](https://aihot.news/) 的公开 API 获取 AI HOT 新内容并推送桌面通知。扩展运行无需构建步骤或第三方依赖；截图等开发工具需要另行安装依赖。

## 功能

- 定时轮询 AI 资讯，发现新内容弹出桌面通知
- 点击通知或列表条目跳转原文
- 资讯列表带标题 + 摘要，每条资讯按本地时间显示 `MM/DD HH:mm`
- 已读/未读状态持久化，重启不丢失
- 支持自由浏览或打开时定位到第一条未读内容
- 支持一键全部已读，并使用与主题一致的短确认动画
- 支持四套主题（墨夜/暗森/铬墨/石青）
- 支持字体风格切换（系统/宋体/楷体）
- 支持字号调节（小/默认/大/特大/超大）
- 支持特关规则（来源/作者/关键词，多关键词支持中英文逗号分隔，英文不区分大小写）
- 可配置轮询间隔和显示天数

## 安装

### Chrome / Edge

1. 下载或克隆本项目
2. 打开浏览器，地址栏输入 `chrome://extensions`（Edge 为 `edge://extensions`）
3. 开启右上角「开发者模式」
4. 点击「加载已解压的扩展程序」
5. 选择 `aihot-notifier` 文件夹
6. 安装完成，工具栏出现 AI HOT 图标

也可解压本地生成的 `aihot-notifier.zip`，加载其中直接包含 `manifest.json` 的目录。若提示 `Filenames starting with "_" are reserved`，检查加载目录中的临时文件：不要把 `_click-check.mjs` 这类以下划线开头的自建文件留在扩展目录里；加入 `.gitignore` 不会影响 Chrome 的加载检查。

### 更新

重复上述步骤，或在扩展管理页点击刷新按钮。

## 使用

- 点击工具栏图标打开资讯列表
- 点击标题「AI HOT」跳转官网
- 点击刷新按钮立即拉取最新内容
- 自由浏览模式会保存阅读位置，刷新或重新打开时优先恢复原条目位置
- 显示天数默认为 1 天，范围按最近 N × 24 小时计算
- 命中启用规则的特关未读内容置顶，并按规则优先级、时间排序；本次弹窗内读完后仍保持位置，重新打开后已读特关回到普通时间线。停用规则后对应条目不再置顶，也不再显示「特关」标签
- 有未读内容时，点击右上角「全部已读」按钮可批量清除未读状态；切换内容源后同一条目仍保持已读
- 点击设置按钮展开配置面板：
  - **常规**：通知推送、检查频率、定位、内容源、只看特关、显示天数。「只看特关」打开后，主列表、角标都只计入命中启用特关规则的条目，普通新内容不再推送桌面通知，特关通知照常；「全部已读」只标记可见的特关条目，非特关只是隐藏，保持原未读状态
  - **外观**：主题、字体、字号
  - **特关**：来源 / 作者 / 关键词（支持中英文逗号分隔，英文不区分大小写）；规则从上到下代表优先级，可用右侧上移/下移按钮调整；命中多条规则时按最高优先级置顶，规则列表首行展示来源、作者和启停/删除操作，关键词仅在已设置时另起一行。添加与已有规则来源、作者相同的条件时合并到该规则：关键词取并集，不填关键词则放宽为不限关键词；已有不限关键词的规则时不会被收窄；同名规则已停用时重新启用它，不另建重叠规则。保存规则后立即对已缓存内容重新匹配，打标结果不变时只保存规则本身
  - **同步**：浏览器同步（默认开启，通过 `chrome.storage.sync` 自动同步 10 项配置与特关规则，不涉及历史缓存与已读状态）、配置 JSON 导出/导入备份
  - **调试**：拷贝日志

设置面板每次打开时，五个分组默认全部收起。

## 开发与发布

- `node test.js`：运行纯逻辑示例与兼容性测试；其中仍有历史重建模型，当前内容源切换行为以 `test-background.js` 对真实代码的验证为准。
- `node test-notification.js`：使用 mock 的 Chrome API 验证通知和 badge 逻辑。
- `node test-notification-reliability.js`：加载真实后台，验证角标并发、通知部分失败、持久化结果与分页缓存边界。
- `node test-background.js`：直接加载真实 `background.js`，验证消息通道和失败语义。
- `node test-popup-ui.js`：验证弹窗设置、特关和光标等 UI 约束。
- `node test-feed-state.js`：验证全部/精选内容源的共享投影规则。
- `node test-watch-rules.js`：验证特关规则匹配精度与添加规则的合并语义。
- `node test-sync-config.js`：验证配置快照白名单、分片配额保护、回环防护与后台同步/导入联动。
- `node test-popup-reliability.js`：验证异步加载、设置回滚和特关置顶等控制器行为。
- `node test-popup-scroll.js`：加载真实弹窗脚本，验证刷新、重开和特关场景下的阅读位置。
- `node test-refresh-spinner.js`：加载真实的刷新按钮动效代码，验证旋转、减速落定与再次刷新时的交接。
- `node test-e2e.js`：请求 `https://aihot.news/api/v1/items`，验证线上 API 数据假设；其中的简化模拟不替代真实后台回归测试。
- `python3 scripts/generate-logo.py`：重新生成扩展图标 PNG；需要 `Pillow`。
- `node screenshot.mjs`：重新生成 Chrome Web Store 截图和宣传图；首次使用前执行 `npm install --no-save puppeteer`。
- `node scripts/sync-theme-preview.mjs`：将最新 `popup.html` 同步到主题比较预览，避免评审模板与扩展界面漂移。
- `bash pack.sh`：生成可上传 Chrome Web Store 的 `aihot-notifier.zip`；Windows 无 bash 时可用 PowerShell `Compress-Archive` 打包同一文件集合。
- `node scripts/verify-package.mjs`：发布前校验 ZIP，要求文件集合与 `pack.sh` 白名单一致、文本文件归一化换行后与工作区一致、二进制文件逐字节相同、`importScripts` / `<script src>` / 图标引用均已打包、版本与 `manifest.json` 一致、`host_permissions` 未扩大，且路径不含反斜杠或下划线开头的文件名；任一项不满足即以非零状态退出。

仅在明确发布时升级 `manifest.json` 版本号，随后运行测试、打包、运行 `node scripts/verify-package.mjs`、提交并推送源码与发布 ZIP；推送不代表已上传或通过 Chrome Web Store 审核。打包文件白名单以 `pack.sh` 为准，禁止打入调试脚本、测试、依赖或浏览器 profile。

`check-changes.sh` 是语法和基础逻辑的快速检查，不替代上面的通知、后台及弹窗测试。公开隐私政策源文件为根目录 [privacy-policy.html](privacy-policy.html)，`store/privacy-policy.html` 是商店素材副本，修改时同步内容。

## 界面约束

弹窗使用轻量的主题与控件状态模板，避免不同按钮各自定义一套反馈：

- 主题强调反馈使用 `--accent` / `--accent-soft`，失败反馈使用 `--state-fail`。
- 主列表 hover 只使用整行轻压暗反馈；未读和特关未读不使用左侧/右侧颜色条，状态由未读底色、标题颜色、置顶和标签表达。标题字重始终为 500，避免已读切换时字宽变化导致换行位移。
- 日期与时间在条目元信息中统一补零显示为 `MM/DD HH:mm`，沿用元信息的次级文字层级；主列表不显示悬浮日期胶囊。
- 「系统」字体优先使用整行可由同一字体渲染的中文字体：macOS 为苹方，装有 Noto Sans SC / 思源黑体的系统用它们（标题 500 为真正的 Medium），普通 Windows 用微软雅黑 UI（无 Medium，500 显示为常规，标题靠字号和颜色区分）。因此同为「系统」，不同电脑上的观感会略有差异。下拉框、小按钮、输入框和标签使用固定行高，控件高度不随实际字体变化。
- 「特关」与分类标签同为实底小标签，字号通过 `--fs-tag` 跟随字号设置（10–12px）。
- 已读条目的标题、摘要、元信息和标签都向底色后退，元信息与标签对比度保持约 4.5；已读摘要以 `--text-read` 向底色混合 10%，与已读标题保持约 12 的 OKLCH 明度差，对比度约 6.2。hover 时已读行压暗到底色的 72%，未读行只压到 90%，保证悬停的未读行仍亮于已读行。
- 菜单图标使用原生 `title` 悬浮提示，字体和字号由浏览器/操作系统决定，不跟随扩展设置。
- Logo 红点始终为品牌红，列表中有未读条目时呼吸，全部已读后静止。
- 菜单栏高 38px。Logo 本体高 20px，比 16px 工具图标略高，左边缘与列表文字对齐；红点屏幕尺寸固定，调整 Logo 尺寸时同步换算红点半径。
- 刷新按钮为双箭头图标，两段圆弧旋转半圈后形态不变。加载时匀速旋转（`--motion-loading`，0.72s 一圈）；请求结束时从当前转速匀减速，停在最近的半圈位置（至少再转 40°，最长约 0.88s），不变形也不淡出。落定途中再次刷新会从当前角度继续旋转。动效由 `popup.js` 的 Web Animations 驱动。
- 刷新图标旋转期间不重画：图标在独立合成层上，Chrome 只旋转已有像素，转动中重画的像素落定后会偏约 1px。因此加载色先在静止时画好再开始旋转，加载与结果期间颜色一步切换、不渐变；结果反馈只淡出背景，图标保持强调色，失败用 `--state-fail` 背景和状态栏提示表达，图标本身不变红。
- 图标按钮使用语义状态类：`is-loading`、`is-result-accent`、`is-result-danger`、`is-result-ok`、`is-confirmed`。
- 动效时长集中在 CSS token 中：点击反馈 `--motion-tap`、设置面板 `--motion-panel` / `--motion-panel-open`、加载旋转 `--motion-loading`、异步结果 `--motion-result`。

## 通知不弹出排查

- Windows 需要同时允许系统通知和 Chrome 通知发送方：打开「设置」→「系统」→「通知」，确认总开关已开启，并在应用列表中开启「Chrome」通知。
- 扩展内的「通知推送」也需要保持开启。
- 点击弹窗里的刷新按钮只会立即更新列表和角标，不会弹出桌面通知；桌面通知只在后台定时轮询发现新内容时弹出。

## 技术说明

- Manifest V3，Service Worker 后台运行
- 使用 `chrome.alarms` 定时轮询，系统重启后自动恢复
- 数据存储在浏览器本地存储中，主要使用 `chrome.storage.local`
- 权限为 `alarms`、`notifications`、`storage`，API 的 `host_permissions` 仅为 `https://aihot.news/*`。弹窗品牌链接指向 `https://aihot.news/`。
- 自动轮询和手动刷新直接请求 v1 items。首个完整 URL 使用 URL 级 `ETag` / `If-None-Match`，304 时跳过内容处理；当前不请求独立的 legacy fingerprint 端点，代码中的同名 helper/存储 key 是兼容命名。
- 首页 304 仅代表首页未变。距离上次完整拉取满 6 小时（或尚无完整拉取记录）时，自动轮询和手动刷新会省略 `If-None-Match`，重新按分页预算拉取；仅完整分页并成功持久化后推进 `lastItemsPollAt`，304、分页截断或失败不会推迟补拉。
- `apiNormalizationVersion` 单独记录 API 归一化规则版本；旧版本首次启动时在同一次存储写入中清空所有模式的旧 ETag 和 `lastItemsPollAt`，使此前漏掉的条目能够重新拉取。迁移保留既有 history、已读和特关状态，写入失败可重试，worker 重启不重复清理。
- API URL 为 `https://aihot.news/api/v1/items?mode=<selected|all>&window=7d&limit=100&cursor=<nextCursor>`（首页不带 cursor）。响应为 `{ items, page: { hasMore, nextCursor } }`，cursor 作为 opaque 值原样传回。请求固定使用 7 天窗口，不携带 `since`，单次请求含成功或错误响应解码限时 15 秒。条目来源为 `source.name`，原文链接优先使用 HTTPS 的 `links.original`，否则回退到 HTTPS 的 `links.aihot`。
- 展示时间优先使用有效 `publishedAt`，为空或无效时回退 API 的 `discoveredAt`，最后兼容旧 `indexedAt`；全部无效则跳过。服务端收录时间单独存为 `sourceDiscoveredAt`，本地 `discoveredAt` 仍表示扩展首次获取时间，用于已读和提醒判定。请求沿用 API 默认 `by=timeline`，本地列表排序及显示天数按上述展示时间计算，不承诺与官网时间轴相同。
- 非成功响应解析 Problem JSON 的 `code`、`detail`、`requestId`，非 JSON 响应仍保留 HTTP 状态和 `X-Request-Id`。退避通过 `pollBackoffScope`（`'all' | 'auto'`）分级：仅 `429` 或含有效 `Retry-After` 头写入 `'all'`，同时限制自动轮询、手动刷新与切源并透传冷却等待时间；无 `Retry-After` 的 `5xx` 按失败计数从 5 分钟指数退避至 60 分钟并写入 `'auto'`，仅限制后台自动轮询，允许手动刷新与切源主动破冰（兼容旧版本无 `pollBackoffScope` 的锁定记录）；并发失败不得把生效中的 `'all'` 锁降级为 `'auto'` 或缩短冷却时间，成功刷新后重置计数与退避。可选 `all` 后台续拉使用独立重试预算，失败不污染全局 `failCount`。
- 手动刷新最多拉 3 页；第 2+ 页失败时，自动轮询与手动刷新先把前序已成功页合并落盘并更新角标，但严格不提交 ETag 与 `lastItemsPollAt`。切换到全部内容时先拉 1 页，后续通过可恢复的 `allFeedContinuation` 续拉，切源首屏及分页保持原子性，不部分提交；自动全部轮询达到单批页数上限时也保存续拉状态。只有分页未截断且 history 持久化成功，才提交新的 URL 级 ETag / `lastItemsPollAt`。首页 URL 只保存首页 ETag，不借用续页 ETag；首页未返回 ETag 时清除该 URL 的旧值。
- 内容源切换先在弹窗内按目标模式投影已有缓存，再请求网络。后台合并 canonical history 并成功持久化后才提交新的 `feedMode`；失败保留旧 history 和旧模式，过期切换结果不能覆盖后来的选择。
- 精选请求返回的条目标记为 `selected: true`；全部请求仅在响应明确给出 `selected` 时更新该字段。`SUPPORTS_CONSISTENT_SELECTED_SNAPSHOT` 当前为 false，不能仅因某条目未出现在精选响应中就取消其精选标记。
- 扩展保留 canonical history，不因内容源切换清空既有记录。存储固定保留最大可选的 7 天窗口内的数据（同时考虑发布时间与发现时间），UI 和 badge 仅按发布时间过滤最近 `historyDays` 天；切换显示天数不会提前丢失缓存。旧缓存升级时一次性失效 items ETag 和完整拉取水位，让下一次轮询补齐第 6、7 天内容。每次持久化最多保留 2500 条最新内容，并限制标题 500、来源 300、摘要 3000 字符。history、已读、特关提醒和最近条目的合计 JSON 使用 6 MiB UTF-8 预算，遇到 quota 会以更小 history 重试一次。
- 已读/特关状态优先使用稳定 key（`id` / `permalink` / `url`），并兼容旧 URL 数据
- 全局 `readAllBefore` 和单条 `readIds` 共同决定已读状态，切换内容源不重置已读。仍在缓存中的条目保留全部逐条已读 key，缓存外最多保留最近 100 个 key（按首次标记已读的先后计）；history 因 2500 条或存储预算被裁剪时同样只保留这 100 个，较早读过的被裁条目若重新拉回，可能恢复为未读（`readAllBefore` 覆盖的条目不受影响）。后台负责串行持久化；打开条目时先创建标签页，成功后再提交已读/已查看状态。
- 角标使用独立串行队列读取已提交状态，更新失败时重读并重试一次；新内容入库后先更新角标，再发送通知。角标失败不会把已完成的数据保存误报为失败，也不会阻止通知点击打开原文。
- 特关同一规则内的来源、作者和关键词条件同时满足才命中，多个关键词命中任意一个即可。匹配逻辑在 `watch-rules.js`，后台与弹窗共享。来源按冒号前的来源类型匹配：1–2 个字符的英文短词（如 `X`）要求前缀加词边界（命中 `X：…`，不命中 `Xiaomi：…`、`Tripo（官方 X）`），其它来源按子串匹配（`人工智能` 命中 `IT之家·人工智能`）。作者匹配名称、`@handle`，以及无 handle 来源括号中的别名（如 `公众号：昆仑万维（天工）`）；带 handle 的个人账号括号视为任职说明，`网页`、`RSS`、`官方…` 等渠道标注也不参与匹配。关键词中 1–2 个字符的英文/数字短词（如 `AI`）按整词匹配（允许复数 s），更长的词和中文按子串匹配（`GPT` 命中 `ChatGPT`）。
- 保存规则时后台对已缓存 history 重新打标：新命中的已缓存条目只打标、置顶，不发通知；不再命中的条目移除标签和未发出的通知。
- 未查看的特关只在首次命中时通知 1 次，不再安排后续重复提醒；首次通知未发出（例如手动刷新、内容源切换当次静默，或发送失败）时，由后续轮询补发，每轮最多发送 3 条。首次命中时已在显示天数窗口外的条目记为 `suppressedAt`，之后扩大显示天数也不补发。查看、全部已读或停用对应规则会抑制尚未发出的通知；旧版本遗留的 8 小时 / 24 小时提醒计划不再执行。点击任意 AI HOT 通知打开原文时，同时把该条目标记为已读（特关还标记为已查看）。
- 特关成功投递后逐条保存通知进度，新命中通知与待补发通知共享当轮预算；单条发送失败不重发当轮已尝试条目，也不计为资讯 API 失败。quota 降容后的通知与后续写入以实际保留的 history 为准。

## 文件结构

```
aihot-notifier/
├── manifest.json    # 扩展配置
├── background.js    # 后台轮询与通知逻辑
├── feed-state.js    # 后台与弹窗共享的内容源投影
├── watch-rules.js   # 后台与弹窗共享的特关规则归一化、匹配与合并
├── sync-config.js   # 后台与弹窗共享的配置同步快照与分片存储
├── popup-reliability.js # 异步加载、回滚与滚动位置控制器
├── popup-log.js     # 本地弹窗性能日志
├── popup-boot.js    # 弹窗首屏主题/字体预加载
├── popup.html       # 弹出窗口界面
├── popup.js         # 弹出窗口交互逻辑
├── screenshot.mjs   # 商店截图和宣传图生成脚本
├── scripts/         # 开发辅助脚本
├── store/           # Chrome Web Store 文案与截图素材
├── icons/           # 扩展图标 (16/32/48/128px)
├── test*.js         # 可直接用 Node 执行的测试脚本
├── pack.sh          # 扩展打包脚本
└── README.md
```

## 文档入口

当前使用方法与实现约定以本 README 为准；历史设计、实施计划和回归记录见 [文档索引](docs/README.md)。历史文档中的未勾选步骤不代表当前待办，旧接口、主题和尺寸须对照当前代码验证。

