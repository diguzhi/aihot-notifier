# 配置同步与备份架构设计

日期：2026-12-01
状态：Phase 1 已实现（Phase 2 / 3 待扩展）
目标基线：`main`（`8b56162`，v1.3.0 之后）

## 背景

AI HOT Notifier 当前将所有配置与运行状态保存在 `chrome.storage.local` 中。该方案在单机离线场景下稳定轻量，但存在两个明显痛点：

1. **跨设备不同步**：用户在公司电脑和个人电脑上使用同一 Chrome 账号时，主题、内容源、轮询间隔以及精心维护的特关规则（`watchRules`）无法同步。
2. **卸载重装或换浏览器丢失配置**：一旦手动卸载扩展、重装系统或迁移到 Edge / 其他浏览器，本地配置会全部清空。

同时，项目在 [PRODUCT.md](../../../PRODUCT.md) 和 [AGENTS.md](../../../AGENTS.md) 中明确了“纯前端、无构建步骤、最小权限、本地优先、不向开发者上传用户数据”的核心原则。因此，配置同步能力需要**分阶段渐进演进**：先以零权限变更、零后端成本解决绝大多数跨设备与备份诉求，同时通过清晰的抽象层为后续 Google Drive、GitHub Gist 及可选自建云账号预留无缝扩展位。

## 演进路线图

| 阶段 | 目标版本 | 交付能力 | 解决场景 | 权限与隐私变化 |
| --- | --- | --- | --- | --- |
| **Phase 1（近期）** | `1.4.0` | `SyncProvider` 抽象骨架 + 浏览器同步（`chrome.storage.sync`，**默认开启**）+ 本地 JSON 导出/导入 | 同 Chrome 账号多设备自动同步；手动备份/恢复兜底卸载重装与跨浏览器迁移 | **零新增权限**、`host_permissions` 维持 `https://aihot.news/*`、不改隐私政策 |
| **Phase 2（中期）** | `1.5.0+` | 接入 `google-drive`（`appDataFolder`）与 `github-gist`（Device Flow） | 零后端解决**单机卸载重装自动恢复**及 Chrome / Edge 跨浏览器自动同步 | 通过 `optional_permissions` / `optional_host_permissions` 按需申请；更新隐私政策 |
| **Phase 3（可选远期）** | 按需 | 接入 `cloud-account`（轻量后端，统一 Google / GitHub 账号） | 多端产品、付费体系、服务端推送（邮件/飞书/Webhook）及跨账号绑定 | 新增后端域名与账号合规流程（注销删数、隐私变更披露） |

**核心原则：同一时刻最多只激活一个自动同步 Provider**，彻底避免 `chrome.storage.sync` 与云端网盘双源同时写入导致的互相覆盖。

## 数据边界与统一快照格式

### 1. 三层数据划分

结合 `background.js` 与 `popup.js` 现有存储键，将存储数据严格划分为三层：

- **可同步配置（白名单 10 项，纳入本次设计）**：
  - 常规：`enabled`、`interval`、`feedMode`、`watchOnly`、`historyDays`、`openPositionMode`
  - 外观：`theme`、`fontFamily`、`fontSize`
  - 特关：`watchRules`
- **阅读进度态（一期不同步，预留未来单独评估）**：
  - `readIds`、`readAllBefore`、`readAllBeforeByMode`
  - 原因：阅读状态写入频率高、体量随条目增长，且跨设备合并冲突复杂，容易触发同步限流。
- **设备本地运行态（严禁同步）**：
  - `history`（可从公开 API 重建，最大 2500 条 / 6 MiB）、`apiFingerprintEtags`、`watchNotifyState`、`pendingNotifications`、`notificationUrlMap`、`notificationStateKeyMap`、`lastCheck`、`failCount`、`nextAllowedPollAt`、`lastItemsPollAt`、`allFeedContinuation`、弹窗滚动位置与本地调试日志。

### 2. 平台无关的快照格式（Snapshot Schema）

所有同步 Provider（`chrome-sync`、`google-drive`、`github-gist`、未来的 `cloud-account`）以及**本地 JSON 导出/导入**，全部共用同一份纯 JSON 快照格式：

```json
{
  "schemaVersion": 1,
  "updatedAt": "2026-12-01T02:00:00.000Z",
  "clientVersion": "1.3.0",
  "settings": {
    "enabled": true,
    "interval": 5,
    "feedMode": "all",
    "watchOnly": false,
    "historyDays": 1,
    "openPositionMode": "free",
    "theme": "dark",
    "fontFamily": "system",
    "fontSize": "medium",
    "watchRules": []
  }
}
```

设计约定：
- **严格白名单与归一化**：序列化与反序列化统一经由共享模块 `sync-config.js` 处理，复用 `feed-state.js`（`normalizeFeedMode`、`normalizeHistoryDays`）与 `watch-rules.js`（`normalizeWatchRuleList`）对每个字段做类型、枚举与范围校验，自动丢弃未知或非法字段。
- **向前兼容**：当读取到更高 `schemaVersion` 的快照时，尽力解析已知字段或提示用户升级扩展；缺失的新增字段回退为现役默认值。
- **零迁移切换**：未来用户从 `chrome-sync` 切换到 `google-drive` 或 `cloud-account` 时，直接把当前本地配置生成一份标准快照推入新 Provider 即可，无需维护跨后端迁移脚本。

## 核心架构：`SyncProvider` 抽象与同步引擎

新增共享模块 **`sync-config.js`**（沿用 `feed-state.js` / `watch-rules.js` 的 `globalThis.SyncConfig` + `module.exports` 模式，供 `background.js` 通过 `importScripts`、供 `popup.html` 通过 `<script src>`、供 Node 单测直接 `require` 加载，并纳入 `pack.sh` 白名单）。

### 1. `SyncProvider` 标准接口

每个同步后端实现统一契约，核心引擎不感知底层存储细节：

```js
/**
 * @typedef {Object} SyncProvider
 * @property {string} id            // 'chrome-sync' | 'google-drive' | 'github-gist' | 'cloud-account'
 * @property {string} label         // 展示名称
 * @property {boolean} requiresAuth // 是否需要显式登录授权
 * @property {() => Promise<{ available: boolean, connected: boolean, accountLabel?: string }>} getStatus
 * @property {() => Promise<void>} connect
 * @property {() => Promise<void>} disconnect
 * @property {() => Promise<{ snapshot: Object, revision?: string } | null>} pull
 * @property {(snapshot: Object, expectedRevision?: string) => Promise<{ revision?: string }>} push
 */
```

### 2. 本地同步元信息（仅存 `chrome.storage.local`）

在 `chrome.storage.local` 中维护独立的 `configSyncState` 对象，不污染业务配置键，也不参与同步：

```json
{
  "activeProvider": "chrome-sync",
  "enabled": true,
  "localUpdatedAt": "2026-12-01T02:00:00.000Z",
  "lastSyncAt": "2026-12-01T02:00:02.000Z",
  "lastSyncedHash": "fnv1a-...",
  "lastError": ""
}
```

### 3. 通用同步引擎行为

- **写入防抖**：本地配置变更后合并防抖 **1.5 秒** 再执行 `push`，避免用户连续调节字号、多次上移/下移特关规则时高频触发外部写入限流。
- **回环防护**：通过稳定序列化计算 `settings` 内容哈希（`computeSettingsHash`）。当远端拉取的配置应用到本地 `chrome.storage.local` 时，记录 `lastSyncedHash`；推送前若当前本地哈希与 `lastSyncedHash` 一致，直接跳过，彻底杜绝 `remote → local → remote` 死循环。
- **静默降级**：任何同步拉取或推送失败只记录 `configSyncState.lastError` 并在「同步」设置面板展示，**绝不阻塞**弹窗首屏渲染、定时轮询或本地配置保存。

## Phase 1 详细设计（1.4.0：`chrome-sync` + 本地 JSON 备份）

### 1. 默认开启与迁移策略

- **默认状态**：`configSyncState.enabled` 默认为 `true`，`activeProvider` 默认为 `'chrome-sync'`。未登录 Chrome Sync 或浏览器关闭扩展同步时，`chrome.storage.sync` 会自动退化为本地行为（[Chrome Storage API](https://developer.chrome.com/docs/extensions/reference/api/storage)），不影响正常使用。
- **1.3.0 老用户升级**：首次启动检测到 `chrome.storage.sync` 中无快照、而本地存在非默认配置时，自动生成当前快照推送至 `chrome.storage.sync`。
- **新设备首次安装**：本地尚未修改配置、而 `chrome.storage.sync` 中已有有效快照时，自动拉取并应用到 `chrome.storage.local`。
- **双端离线并发修改**：以 `updatedAt` 较新的快照为准（LWW）；若 `updatedAt` 相同但内容哈希不同，以远端为准避免来回震荡。
- **用户主动关闭浏览器同步**：仅停止读写 `chrome.storage.sync`，保留本地全部配置，不清空云端既有快照（方便用户重新开启时恢复）。

### 2. `chrome.storage.sync` 配额与分片保护

根据 [Chrome Storage API](https://developer.chrome.com/docs/extensions/reference/api/storage) 与 [Chrome Storage Reference](https://developer.chrome.com/docs/extensions/mv2/reference/storage) 限制：`chrome.storage.sync` 总量上限约 **100 KB**，单键上限 **8 KB（8,192 字节）**，写入频率上限为 **120 次/分钟**、**1,800 次/小时**。

- 常规 10 项配置（含数十条特关规则）序列化后通常仅 **1–3 KB**，单键即可放下。
- 为兼容极大量 `watchRules`，采用轻量分片存储：
  - `aihot_cfg_meta_v1`：`{ schemaVersion, updatedAt, clientVersion, hash, chunkCount }`
  - `aihot_cfg_chunk_0` .. `aihot_cfg_chunk_N`：将 `JSON.stringify(settings)` 按编码后单块不超过 **7,800 字节（含 JSON 二次转义与 key 开销，严格低于 8,192 字节）** 切分，留足 key 名称与转义余量。
  - 写入时通过单次原子 `storage.set({ ...chunkMap, [metaKey]: meta })` 同步落盘分片与元数据（清理多余旧 chunk 失败降级为非致命），拉取时校验 `meta.hash` 一致性；读取时先校验 `chunkCount` 与所有 chunk 完整存在，避免半截写入导致配置损坏。
  - 若总体积超过安全上限（64 KB），拒绝覆盖同步区并在设置面板提示“配置体积超出浏览器同步上限，请使用导出备份”，本地配置保持不受影响。

### 3. 远端变更监听与后台联动

在 `background.js` 中注册 `chrome.storage.onChanged` 监听（`areaName === 'sync'`）：

1. 忽略非 `aihot_cfg_meta_v1` 的中间 chunk 写入，待 meta 变化后统一拉取完整快照并校验。
2. 若快照内容哈希与本地当前配置一致，直接跳过。
3. 校验通过后将新配置写入 `chrome.storage.local`，并按差异触发最小副作用：
   - `enabled` 或 `interval` 变化：重建轮询 alarm。
   - `feedMode` 变化：复用现有安全合并拉取逻辑，**绝不清空既有 `history` 与已读状态**。
   - `historyDays`、`watchOnly`、`watchRules` 变化：重算未读角标（`updateBadge()`）；若 `watchRules` 变化，按现有规则重标已缓存条目。
   - 外观项（`theme`、`fontFamily`、`fontSize`、`openPositionMode`）变化：弹窗打开或监听 `storage.local` 变更时自动生效。

### 4. 本地 JSON 导出与导入

- **导出配置**：读取当前 `chrome.storage.local` 的 10 项配置，调用 `buildConfigSnapshot()` 生成带缩进的 JSON 文件并触发浏览器下载，文件名格式为 `aihot-notifier-config-YYYYMMDD.json`。
- **导入配置**：
  - 用户通过文件选择器选中 `.json` 文件，在 `popup.js` 中读取文本并调用 `parseConfigSnapshot()` 校验。
  - 校验失败（非 JSON、缺少有效 `settings`、体积超限）时，直接展示 `--state-fail` 错误提示，**不改动任何本地配置**。
  - 校验通过后，覆盖写入本地 10 项配置，通知 `background.js` 同步刷新 alarm / badge / feedMode，并在「浏览器同步」开启时触发一次推送，同步扩散到其他设备。
  - 注：1.4.0 导入默认采用全量覆盖本地 10 项配置，语义直观；后续如用户反馈需要，可在导入确认时补充“合并特关规则”选项。

### 5. 弹窗 UI 设计（遵循 `AGENTS.md` 界面约定）

在 `popup.html` 设置面板现有 4 个折叠分组（`常规 / 外观 / 特关 / 调试`）中，于「特关」与「调试」之间新增默认收起的 **`同步`** 分组（`data-setting-group="sync"`）：

- **浏览器同步**：开关控件（默认开启）+ 低对比度次级状态文案（例如“已同步 · YYYY/MM/DD HH:mm”或失败原因）；沿用现有主题色层级，不把状态文字做成高亮主视觉。
- **备份与恢复**：同排放置「导出」与「导入」按钮，沿用现有按压缩放（`--motion-press` / `--motion-release`）与结果色反馈（`--accent` / `--state-fail`）。
- 未来 Phase 2 引入云盘同步时，只需将「浏览器同步」开关平滑升级为同步方式选择（`关闭 / 浏览器同步 / Google Drive / GitHub Gist`），分组结构保持不变。

## Phase 2 扩展设计（1.5.0+：Google Drive & GitHub Gist）

当需要彻底解决**单机卸载重装恢复**或 **Chrome ↔ Edge 跨浏览器自动同步** 时，在 `SyncProvider` 上直接追加以下两个零后端 Provider：

### 1. 权限按需申请策略

- `manifest.json` 保持必选 `permissions`（`alarms`、`notifications`、`storage`）与必选 `host_permissions`（`https://aihot.news/*`）不变。
- 新增 `optional_permissions: ["identity"]` 与对应 `optional_host_permissions`，仅在用户点击登录某个云同步方式时通过 `chrome.permissions.request()` 申请（[Chrome Permissions API](https://developer.chrome.com/docs/extensions/reference/api/permissions)），避免老用户升级时因必选权限扩大被浏览器自动停用。

### 2. `google-drive` Provider

- **授权方式**：在 Chrome 中通过 `chrome.identity.getAuthToken()` 获取 OAuth2 Token（[Chrome Identity API](https://developer.chrome.com/docs/extensions/reference/api/identity)）；如需在 Edge / Brave 支持，可回退 `chrome.identity.launchWebAuthFlow()`。
- **存储位置**：使用非敏感 scope `https://www.googleapis.com/auth/drive.appdata`，在用户个人 Google Drive 隐藏目录 [appDataFolder](https://developers.google.com/workspace/drive/api/guides/appdata) 中保存单个 `config-v1.json` 文件；仅本扩展可见，不污染用户网盘，也不向开发者上传任何数据。
- **前提准备**：在 Google Cloud Console 创建 OAuth Client ID，并在 `manifest.json` 中固定 `key` 字段以保证本地开发与商店发布扩展 ID 一致。
- **首次登录冲突处理**：若本地已有非默认配置且云端也存在 `config-v1.json`，不静默覆盖，在设置面板内提供明确二选一（「使用云端配置」/「以当前设备覆盖云端」）。

### 3. `github-gist` Provider

- **授权方式**：采用 [GitHub OAuth Device Flow](https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/authorizing-oauth-apps)（在 GitHub OAuth App 中开启 Device Flow）。该流程仅需 `client_id`、**无需 `client_secret`**，适合开源纯前端扩展，且在 Chrome / Edge / Brave 中行为完全一致；Service Worker 持有 `https://github.com/*` 与 `https://api.github.com/*` 可选主机权限后直接轮询换取 Token。
- **存储位置**：申请 `gist` scope，创建并维护一个带固定描述标记的私有 Gist（文件名 `aihot-notifier-config.json`）。
- **交互优化**：点击登录时一键复制 8 位 `user_code` 并打开 `https://github.com/login/device`，后台自动轮询授权结果。

### 4. Phase 2 隐私与合规同步项

- 更新 `privacy-policy.html` 与 `store/privacy-policy.html`，明确说明：仅在用户主动开启对应云同步时，配置直接与用户自己的 Google Drive 或 GitHub 通信，开发者不中转、不留存。
- 涉及 Google API 时，按 [Chrome Web Store 政策](https://developer.chrome.com/docs/webstore/program-policies/policies) 在隐私政策中补充 Limited Use 合规声明。

## Phase 3 远期扩展设计（可选路线 B：统一云账号后端）

仅当产品明确向多端形态（Web/移动端）、付费订阅或服务端推送（微信/飞书/邮件/Webhook）演进时，才建议启动 Phase 3：

- **接入方式**：在扩展端新增 `cloud-account` Provider，复用同一套 Snapshot Schema 与同步引擎；后端（如 [Cloudflare Workers](https://www.cloudflare.com/plans/) + [Cloudflare D1](https://developers.cloudflare.com/d1/reference/faq/)）负责保管 Google / GitHub `client_secret`、签发应用会话并存储用户配置。
- **上线前必须满足的安全与合规清单**：
  - 接口级限流、单用户配置体积与白名单校验，防止免费额度被刷穿或滥用为对象存储。
  - **禁止仅凭第三方返回邮箱自动合并 Google 与 GitHub 账号**，账号绑定必须在已登录态下显式操作。
  - 提供完整的“注销账号并彻底删除云端数据”能力。
  - 按 [Chrome Web Store 2026 隐私政策更新](https://developer.chrome.com/blog/cws-policy-updates-2026) 与 [User Data FAQ](https://developer.chrome.com/docs/webstore/program-policies/user-data-faq) 完成商店隐私表单重新申报，并在扩展内对既有用户做数据收集变更的显著告知与确认。

## Phase 1 文件改动与测试计划

### 涉及文件
- 新增 `sync-config.js`：快照构建/校验、哈希、分片、`SyncProvider` 接口与 `chrome-sync` 实现。
- 修改 `background.js`：初始化同步引擎、监听 `chrome.storage.onChanged`（`sync` 与 `local`）、应用远端配置并联动 alarm / badge / feedMode。
- 修改 `popup.html` / `popup.js`：加载 `sync-config.js`、新增默认收起的「同步」分组、接入浏览器同步开关与 JSON 导出/导入交互。
- 修改 `pack.sh`：将 `sync-config.js` 加入打包白名单（确保 `node scripts/verify-package.mjs` 通过）。
- 更新 `README.md` 与 `docs/README.md`：补充功能说明与设计文档索引。

### 测试计划
- 新增 `test-sync-config.js`：覆盖快照白名单过滤、非法字段容错、`watchRules` 归一化、分片/合片边界与超限拒绝、内容哈希回环防护、LWW 合并逻辑与 JSON 导入/导出校验。
- 扩展 `test-background.js` 与 `test-popup-ui.js`：验证远端 `sync` 变更触发 alarm / badge / `feedMode` 联动时不清空 `history` 与已读状态，验证「同步」分组默认收起与失败反馈状态。
- 回归运行：`node test.js`、`node test-background.js`、`node test-popup-ui.js`、`node test-popup-reliability.js`、`node test-watch-rules.js`、`node test-notification-reliability.js` 与 `node scripts/verify-package.mjs`。
