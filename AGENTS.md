# 项目 Agent 约定

适用于在本仓库工作的 Codex 与 Claude Code。AGENTS.md 是唯一规则源文件；CLAUDE.md 是指向 AGENTS.md 的相对软链接，修改约定时只维护 AGENTS.md。现役机制详见 [README](README.md)，历史记录见 [文档索引](docs/README.md)。

Windows 检出须设置 Git `core.symlinks=true` 并具备创建软链接权限，避免将链接检出为普通文本文件。

## 沟通语言

与用户交流（包括回答、代码评审、计划和总结）一律使用中文。代码标识符、命令、路径和报错原文保持原样，不翻译。

## 项目概述

Chrome 扩展（Manifest V3），通过 aihot.news API 获取 AI HOT 资讯并推送桌面通知。纯前端，运行时无构建步骤、无第三方依赖；截图工具需 Puppeteer，图标生成需 Pillow。

## 命令

```bash
# 打包为 zip（排除无关文件）
./pack.sh
# Windows/PowerShell 无 bash 时使用 Compress-Archive，保持包内只含 manifest、JS、HTML、icons/
# 打包后校验：文件集合等于 pack.sh 白名单、内容与工作区一致、引用的脚本和图标都在包内
node scripts/verify-package.mjs

# 单元测试（纯逻辑验证，不需要浏览器）
node test.js
node test-notification.js
node test-notification-reliability.js
node test-popup-ui.js
node test-feed-state.js
node test-watch-rules.js
node test-sync-config.js
node test-popup-reliability.js
node test-popup-scroll.js
node test-refresh-spinner.js
node test-background.js

# 端到端测试（直接请求 API 验证数据逻辑）
node test-e2e.js

# 重新生成 Chrome Web Store 截图和宣传图
node screenshot.mjs
```

## 架构

- **background.js** — Service Worker。定时轮询 API、去重、存储 history、发通知、管理 badge 计数。核心函数：`pollForUpdates()`（定时触发）、`manualPoll()`（用户手动刷新）、`resetAndPoll()`（切换 feedMode 时拉取并合并 canonical history）、`updateBadge()`（badge 未读数）。
- **popup.html + popup.js** — 弹窗 UI。读取 storage 渲染资讯列表，管理已读状态和设置面板。通知开关/轮询间隔变更通过 `chrome.runtime.sendMessage` 通知 background；外观类设置仅本地保存和重渲染。设置面板按 `常规 / 外观 / 特关 / 同步 / 调试` 分组，打开设置时默认不展开任何分组。
- **feed-state.js / popup-reliability.js** — 分别提供共享内容源投影，以及弹窗异步加载、回滚、特关会话置顶和滚动恢复控制器。
- **watch-rules.js** — 后台与弹窗共享的特关规则归一化、匹配和添加合并逻辑；修改匹配语义只改这里，并运行 `node test-watch-rules.js`。
- **sync-config.js** — 后台与弹窗共享的配置快照白名单、分片配额保护、`SyncProvider` 抽象与 `chrome-sync` 实现；修改同步语义后运行 `node test-sync-config.js`。
- **manifest.json** — 权限：alarms、notifications、storage。host_permissions 仅为 `https://aihot.news/*`。

## 代码风格与命名约定

使用原生 JavaScript、HTML 和 CSS。保持 2 空格缩进、语句分号、变量和函数使用 `camelCase`。固定配置可使用大写常量，例如 API 基础地址或时间限制。优先保持逻辑直观，必要时拆成小型 helper 函数。

修改 UI 时，将结构和样式留在 `popup.html`，状态管理和事件处理放在 `popup.js`。注意 Manifest V3 限制：`background.js` 是 Service Worker，不是持久后台页。

## 测试指南

修改逻辑前后至少运行 `node test.js`、`node test-notification.js` 和相关 UI/API 测试。涉及通知、角标或已读提交时运行 `node test-notification-reliability.js`；涉及 background 消息、ETag、分页或失败语义时运行 `node test-background.js`；涉及线上 feed 假设时运行 `node test-e2e.js`。新增测试使用 `test-*.js` 命名，并确保可直接用 Node 执行。部分旧测试使用简化模拟，不能替代真实后台/弹窗测试。

## UI 约定

- 设置面板使用原生折叠分组，打开设置时默认不展开任何分组。
- 主列表 hover 只使用整行轻压暗反馈，不使用左侧或右侧 hover 颜色条；未读/特关未读只用未读底色和标题颜色作为状态信号。标题字重恒定 500，不随已读状态切换——字重会改变字宽，在标题 6 行 line-clamp 的换行边界触发重排，导致标题位移。已读靠标题颜色变暗后退区分。
- 分组标题、按钮和标签沿用主题色与低对比度层级，不把说明性文字做成高亮主视觉。
- 「系统」字体栈中文字体（苹方、Noto/思源黑体、微软雅黑 UI）排在 Segoe UI 等纯西文字体之前，让整行由同一字体渲染。Segoe UI 在前时，Windows 上 500 字重会让英文匹配 Semibold、中文落到雅黑 Regular，标题中英粗细不一。装有 Noto/思源黑体的系统会用它们（有 Medium），普通 Windows 落到雅黑 UI（500 显示为 Regular）。
- 五档字号以摘要（`--fs-summary`，`13–17px`）为锚点、元信息压低为 `11–14px`，默认档为 `15 / 14 / 12px`，标签通过 `--fs-tag` 跟随字号设置（`10–12px`）。标题与摘要使用整数像素行高（`round(1.45em, 1px)` / `round(1.6em, 1px)`）和 `text-wrap: pretty`，行数上限分别为 6 行与 15 行；标题→摘要→元信息间距为 5px / 8px，条目上下留白通过 `--item-pad-y` 随字号缩放（左右固定 12px），骨架屏同步。
- 已读摘要颜色为 `--text-read` 向 `--bg` 混合 10%，与已读标题保持约 12 的 OKLCH 明度差（与未读行台阶一致），且不与已读元信息并档。
- 条目元信息按本地时间显示补零 `MM/DD HH:mm`，日期与时间保持同一段次级文字；主列表不再显示日期浮标。菜单原生 `title` 提示由浏览器控制。
- 「特关」与分类标签同为实底；标签字号通过 `--fs-tag` 跟随字号设置。开启「只看特关」时列表全是特关，不渲染「特关」标签（`watch-item` 状态样式保留）。已读行的元信息和标签向 `--bg` 混合后退，不与 `--text-read` 混合（那样只变灰不变暗）。
- 特关规则项首行保持 `来源 / 作者 / 停用 / 删除` 同行：来源完整显示，作者在操作按钮前省略；关键词只在存在时另起一行并横向展开，不为空关键词预留位置。
- 除输入框外，弹窗内其它交互区域不应出现文本插入光标。
- 按压反馈与结果动效分属性：按压缩放独占 `transform`（`:active` transition），结果动效只动颜色、底色和透明度，不在 keyframes 里写 transform，避免确认早于或晚于松手时互相打断。按下 80ms（`--motion-press`）、回弹 120ms（`--motion-release`），均为 ease-out；颜色过渡仍用 `--motion-tap`。刷新按钮同样按压缩放，加载与结果状态下也保留按压过渡（125% 与 150% 缩放下，静止、旋转刹车中和切换内容源时按压均已手动验证无光栅偏移）。
- 降低动态效果（`prefers-reduced-motion: reduce`）规则集中在 `popup.html` 样式表末尾的单个媒体查询块，靠源码顺序覆盖同优先级动效。只关闭位移、缩放、旋转、面板高度和循环闪烁；一次性的颜色/透明度结果反馈（按钮结果色、全部已读淡出、状态栏重复错误高亮、跳转与规则移动高亮）保留。
- 全部已读按钮确认动效：480ms ease-out，主题色只保持约 15%（约 70ms，约等于按下时长）后淡出，前半程即淡去大部分，不放大。点击后与列表乐观变为已读同步开始，不等待后台提交；提交失败时换成失败反馈并回滚条目。动效期间保持可见，结束后检查未读数再决定是否隐藏。

## 关键设计决策

- **已读状态**：`readIds` 保存单条稳定 key（优先 `id`，再 `permalink`，再 `url`，并兼容旧 URL）+ `readAllBefore` 时间戳（批量清除）。两者共同决定是否已读；仍在缓存中的条目保留全部已读 key，缓存外最多保留最近 100 个。
- **存储 vs 显示**：storage 固定保留最大可选的 7 天窗口内的数据，避免缩短显示天数后切回 7 天时丢失缓存；UI 和 badge 按用户设置的 `historyDays` 过滤显示。旧缓存升级用独立 `historyRetentionVersion` 一次性失效 items ETag 与 `lastItemsPollAt`，由下一次轮询补齐数据，不重置 history 或已读。2500 条和 6 MiB 存储上限仍可能截断窗口内的数据。
- **API 轮询缓冲**：自动轮询和手动刷新对完整 v1 items URL 使用 URL 级 `ETag`/`If-None-Match`；304 跳过内容处理，200 成功持久化后保存该 URL 的 ETag。首页只保存首页 ETag，不能用续页 ETag 覆盖或补齐。v1 请求固定使用 7 天窗口，不携带 legacy `since` 参数；手动刷新 items 最多拉 3 页。
- **时间字段**：展示时间优先 `publishedAt`，为空或无效时回退 API `discoveredAt`，最后兼容旧 `indexedAt`；全部无效才跳过。API 收录时间存为 `sourceDiscoveredAt`，本地 `discoveredAt` 保持首次获取时间语义，不得用服务端时间覆盖已读/提醒水位。查询沿用默认 `by=timeline`，列表排序及显示天数按上述展示时间计算。
- **feedMode 切换**：弹窗先投影已有缓存，后台拉取并合并 canonical history，持久化成功后才提交新的 feedMode；失败保留旧 history 和旧模式。旧请求结果不能覆盖新选择，不能因切换清空历史。
- **canonical history 限额**：内容源切换和轮询都合并既有 history，不因切换清空记录；持久化前最多保留 2500 条最新条目，标题/来源/摘要分别限制 500/300/3000 字符。history、readIds、watchNotifyState、lastItems 合计控制在 6 MiB UTF-8 JSON，quota 失败时只重试一次更小 history。
- **内容源默认值**：`normalizeFeedMode()` 默认返回 `all`（全部），未明确设置时显示全部内容。
- **只看特关**：`watchOnly`（默认 false）是叠加在内容源之上的全局过滤：弹窗列表与 badge 只计入命中启用特关规则的条目，普通新内容不发通知，特关通知不受影响。「全部已读」在开关打开时发送 `scope: 'watch'`，后台只把点击前已有的可见特关未读写入 `readIds` 并标记已查看，不推进全局 `readAllBefore`，被过滤的普通条目保持未读。

## API

- 请求直接使用 v1 items；不再依赖 legacy fingerprint 端点。同名 helper 和存储 key 仅为兼容命名。
- `GET https://aihot.news/api/v1/items?mode={selected|all}&window=7d&limit=100&cursor={nextCursor}`：v1 items 端点。响应为 `{ items: [...], page: { hasMore: bool, nextCursor: string|null } }`；以 `page.hasMore` 和 `page.nextCursor` 驱动分页，`cursor` 视为 opaque，原样传回。条目来源使用 `source.name`，链接使用 `links.original`（优先打开）和 `links.aihot`（permalink / HTTPS 回退）。

只有 items 分页未截断且 history 持久化成功后，才提交新的 URL 级 ETag / `lastItemsPollAt`。

- **退避分级**：`pollBackoffScope` 分为 `'all'` 与 `'auto'`。仅 `429` 或含有效 `Retry-After` 头写入 `'all'`（同时限制自动轮询、手动刷新与切源，并透传冷却时间）；无 `Retry-After` 的 `5xx` 写入 `'auto'`（仅限制后台自动轮询；旧数据缺 `pollBackoffScope` 同样允许手动破冰）。并发失败不得将生效中的 `'all'` 锁降级为 `'auto'` 或缩短冷却时间；可选 `all` 后台续拉失败不递增全局 `failCount`。
- **部分分页落盘**：多页拉取在第 2+ 页失败时，自动轮询与手动刷新先把已获前序页合并落盘并更新角标，但严格不提交 ETag 与 `lastItemsPollAt`；`resetAndPoll` 切源保持原子性。

首页 304 不代表后续页未变化。自动轮询和手动刷新在完整拉取满 6 小时或 `lastItemsPollAt` 缺失时必须绕过 ETag 条件请求，并继续正常分页；304 不能推进补拉水位。API 归一化规则变更需通过独立 `apiNormalizationVersion` 一次性失效旧 ETag 和补拉水位，版本标记与失效操作同次写入，不重置 history、已读或特关数据。

`SUPPORTS_CONSISTENT_SELECTED_SNAPSHOT` 当前为 false；API 未保证一致快照前，不得依据响应中缺失某条目取消其精选标记。

## 发布流程

常规代码或文档改动不要自动升级 `manifest.json` 版本号。只有明确准备发布 / 上架新包时，才升级版本号并打包。

发布时按顺序执行：
1. 按发布语义升级 `manifest.json` 中的版本号
2. 打包（`bash pack.sh` 或 PowerShell `Compress-Archive`）
3. 运行 `node scripts/verify-package.mjs`，未通过不得提交 ZIP
4. commit + push 源码与发布 ZIP；上传商店及审核是独立步骤

## 提交与 Pull Request 规范

近期提交多为简短祈使句，部分使用 Conventional Commit 前缀，例如 `perf: eliminate theme FOUC`、`fix polling miss due to insufficient API delay buffer`。提交标题应说明具体行为变化。

PR 需包含变更摘要、已运行的测试命令。涉及界面变化时附截图或更新 `store/` 素材；涉及权限、存储结构或 API 行为变化时需单独说明。

## 安全与配置提示

保持 `host_permissions` 限定为 `https://aihot.news/*`。不要提交 `node_modules/`、非发布生成物、密钥或本地浏览器 profile。明确发布时可提交白名单生成的 ZIP。变更存储 key 时，尽量兼容已有 `chrome.storage.local` 数据。

Chrome 不允许扩展加载目录出现自建的下划线前缀文件（例如 `_click-check.mjs`）；临时产物优先放在项目外，`.gitignore` 不会让 Chrome 忽略文件。打包严格沿用 `pack.sh` 白名单。

## 发布

- GitHub: https://github.com/diguzhi/aihot-notifier
- 隐私政策发布目标: https://diguzhi.github.io/aihot-notifier/privacy-policy.html （发布前确认可访问；推送不等于 Pages 已部署）
- Chrome Web Store 素材在 `store/` 目录
