# FnDSH 资源与用量

独立业务插件 `@fndsh/dsh-dashboard`。安装并启用后，FnDSH 侧栏出现“资源与用量”，提供主机 CPU、内存、GPU、本地存储汇总，GitHub 按仓库的新增/删除代码行数，以及全部持久会话的模型用量。GitHub 与 Token 在桌面上等宽等高并排，Token 的模型明细、汇总指标和用量趋势位于同一栏；窄屏纵向排列。两栏各自支持最近 1/7/15/30/90 天与自定义日期；单日按小时、多日按天展示，图表可切换柱状与面积。界面使用 FnDSH 主题 token，跟随宿主的浅色、深色与系统偏好即时切换。

## 安装

打开 FnDSH 的“插件 → 安装插件”，填写构建生成的 `output/fndsh-dsh-dashboard-<版本>.tgz` 在主机上的绝对路径，完成安装后启用；此处填写 FnDSH 主机路径。未启用 HMR 的 profile 按界面提示重启后加载。预构建包不在 NAS 编译源码。插件的 DSH 依赖按 `*` 声明并由隔离宿主验证接口兼容，不额外声明 `engines.dsh` 版本门槛；FnDSH FPK 版本与插件版本分别管理。

资源来自运行 FnDSH 的主机。GPU 利用率和显存依赖硬件与驱动，缺少指标显示“—”。磁盘默认显示全部本地存储，并可选择单个卷；总量、已用和可用由后端汇总。按块设备真实路径去重，排除容器 overlay、临时/聚合视图、loop 镜像及远程网盘。统计的是本地已挂载文件系统，未挂载硬盘、RAID 底层与缓存层不重复相加；保留文件系统预留空间的口径。容量使用十进制 GB/TB。插件只读采集，不控制进程或系统设置。

NVIDIA 指标使用 `nvidia-smi` 补充读取，按 PCI 地址匹配设备；空闲时的 0% 与 0 显存会正常显示。命令不存在、无驱动、权限不足或超时，不影响 CPU、内存与磁盘读取；保留已有可用指标，无法取得的字段仍显示“—”，不冒充零。其他显卡继续使用采集库实际提供的指标。

第三方插件更换版本时，若宿主没有提供更新入口，先在插件页停用并卸载旧版本，再安装新归档。插件只保存可重建的数字缓存，不保存会话正文；卸载不会删除 FnDSH 的持久会话。

GitHub 使用主机现有 `gh` 命令及该用户的授权。插件不保存 GitHub token，也不向浏览器传递授权信息。主机先完成 `gh auth login`；应用运行账号须能使用该授权。未连接、限流、网络错误和部分仓库失败均显示明确状态。

安装器返回退出码 127 且详情为 `spawn pnpm ENOENT`，表示运行 FnDSH 的服务环境找不到包管理器。可在当前 profile 的 `cordis.patch.yml` 为已有的 `plugin-manager` 行配置 `pnpmCommand`，填写已安装且运行账号可执行的 pnpm 入口绝对路径。应确认该入口在服务的 PATH 与随包 Node 下能运行；终端中可用的 Corepack 不一定存在于应用服务的 PATH。此项配置属于宿主安装器，不放入本插件配置。安装时使用打包归档，源码目录供开发使用。

## 升级与版本检查

推荐使用构建好的 `.tgz` 安装。`link:` 源码安装会让网页代码随着本地构建变化，而运行中的 Node 后台仍可能持有旧模块；只刷新浏览器无法更新后台。插件停止后再安装新归档，按 FnDSH 提示重新启用；如果提示需要重启，请重启 FnDSH 后刷新页面。已有统计来自宿主持久会话，不需要删除账号或会话数据。

浏览器与 Host 在构建时使用同一个由源码、依赖锁和 `package.json` 生成的构建标识。页面请求携带 `client_build`，Host 遇到不同构建返回 `409 / DASHBOARD_BUILD_MISMATCH`；后台还没有版本信息时，页面明确提示重新加载后台，不会把升级错配笼统显示为“数据格式无效”。同一构建中的异常数据会指出具体字段；读取失败时保留此前有效数据，不把尚未读取的用量或硬件说成零用量、未检测设备。

原图完整保存在源码的 `icon.png`；实际 `icon.webp` 去掉两侧透明空白，保留图形和透明度，形成方形图标，以增大列表中的有效图形并符合 FnDSH 图标不超过 256 KiB 的限制。侧栏尺寸跟随宿主（展开 16px、收起 18px），标题为 52px。插件列表读取包内图标，浏览器模块内嵌同一文件；均不依赖提供图片时的原目录，删除原目录不影响构建、安装和使用。

## 配置

修改当前 profile 的 `cordis.patch.yml` 覆盖配置；未启用 HMR 的部署需重启后生效。覆盖项的 config 为完整值；省略字段使用插件内的默认值：

```yaml
- id: fndsh-dashboard
  name: '@fndsh/dsh-dashboard'
  config:
    refreshSeconds: 3
    resourceCacheSeconds: 2
    usageCacheSeconds: 15
    resourceTimeoutSeconds: 10
    usageReadTimeoutSeconds: 120
    maxCachedUsageRecords: 200000
    # cacheDirectory: /absolute/path/to/private/dashboard-cache
    maxUsageDays: 366
    gpu:
      nvidiaCommand: nvidia-smi
      timeoutSeconds: 3
    github:
      enabled: true
      command: gh
      cacheSeconds: 300
      timeoutSeconds: 30
      concurrency: 4
      maxDays: 366
      maxCachedCommits: 50000
      maxBranches: 20
      maxPages: 20
      scanDeadlineSeconds: 120
    prices: []
```

插件统一采用 `Asia/Shanghai`（东八区），服务器和浏览器时区不改变统计日期。`timezone` 不再作为独立配置；日期区间包含所选结束日期，边界为东八区开始日零点至结束日下一日零点。`maxUsageDays` 为单次查询的最大跨度，默认 366 天，可设 1–3660 的整数；它不删除历史记录。`github.maxDays` 单独限制 GitHub 查询跨度，默认同为 366 天、可设 1–3660；两个日期控件互不影响。拒绝未来、倒置、缺失或超限日期。刷新和缓存单位为秒；GitHub 缓存至少 60 秒，查询并发为 1–10。`resourceTimeoutSeconds` 限制一次主机采样（默认 10 秒）；`usageReadTimeoutSeconds` 限制一轮会话读取（默认 120 秒），超时只保留上次成功统计并标记，不会让快照请求一直挂起。`maxCachedUsageRecords` 限制持久数字缓存中的调用条数（默认 200000，可设 1000–2000000），超过后仅保留最近记录并在面板明确标记截断。`github.maxBranches`（默认 20）、`github.maxPages`（默认 20）与 `github.scanDeadlineSeconds`（默认 120）限制单次扫描的分支、分页与总时限，达到上限时返回部分统计而不是无限请求。磁盘、CPU 等由后端缓存，多个浏览器共享采样；GitHub 扫描在后台运行并显示仓库进度。

`gpu.nvidiaCommand` 是主机 `nvidia-smi` 的命令名或可执行文件绝对路径；默认 `nvidia-smi`。`gpu.timeoutSeconds` 是单次补采超时，默认 3 秒，最小 0.1 秒。在服务 PATH 未包含驱动命令时可配置绝对路径，例如 `/usr/bin/nvidia-smi`，按宿主提示重启后生效，无需重新构建插件。

页面切换会复用当前插件生命周期内按构建标识、日期和仓库保存的快照，隐藏页暂停轮询。后台先返回已保存的统计并标注查询时间，在后台更新；资源采样与 Token 扫描不阻塞快照响应，二者都有独立超时，卡住时保留上次成功结果并标记。首次无记录时显示读取中，不把等待查询表示为零。

`cacheDirectory` 默认是 `$DSH_HOME/plugins/dashboard/cache`（没有 `DSH_HOME` 时使用 `~/.dsh/plugins/dashboard/cache`），其下按 profile 目录摘要隔离，目录 `0700`、文件 `0600`。`github.json` 保存账号标识、仓库/SHA 的数字统计和最近日期快照；重启后先核对当前 GitHub 账号，再恢复匹配缓存，不保存 GitHub token。`github.maxCachedCommits` 控制最多保存的提交详情数，默认 50000，可配置 1–1000000；同一仓库/SHA 的详情在不同日期区间间复用，分支列表和提交成员仍定期核对。合并记录只在会话重读或每隔数秒落盘一次，避免每次轮询重写整个文件；超过 `maxCachedUsageRecords` 后按时间丢弃最旧记录并保持 `truncated` 标记，不会静默当作完整统计。

`usage.json` 只保存数字用量、统计时间、每会话连续读取游标和必要的数字 fold 状态（请求渠道、重试代次、继承边界与缺失用量标记），不保存正文、请求参数或流式内容。启动先提供已保存数字，再列举持久会话：已有游标只补读停用期间的追加事件，新会话从头读取；宿主提供事件数时跳过未追加会话，否则从游标前一条重叠核验，不依赖跨进程失效的 revision。现有 version 2 数字缓存没有游标，首次接入时重建可读会话的游标并按调用键合并，缺失日志保留原有数字并标记部分统计。监听在缓存加载前注册，live 与补读共用连续序号 fold，最终输出会替换相应临时样本；重试、继承历史、压缩摘要与缓存 Token 的去重口径保持一致。面板刷新不重新列举或全盘扫描会话，只重试已知读取失败/序号缺口；已不可恢复的缺口持续标记部分统计，不会被其他 live 事件或刷新清除。CyberStrikeAI、记忆插件等外部数字 JSONL 账本复用未变化文件，追加时只解析新内容，轮转或截断后重读；半行会在补齐后重新解析，完整坏行计入“账本不可读”而不是把文件误判为会话失败。读取失败保留可用统计并标记，缓存不作为账单或官方额度授权。

`prices` 按 provider/model 精确匹配并优先覆盖内置价格，适合代理商报价、特殊档位或未收录模型。金额为 USD/百万 Token，四种单价都必须提供：

```yaml
prices:
  - provider: your-provider
    model: your-model
    input: 1
    output: 2
    cacheRead: 0.1
    cacheWrite: 0.5
```

这里的数值仅说明配置格式，不是任何模型的实际报价。未配置时自动按已核对的官方参考价匹配模型 ID，包括已知 ID 的日期后缀；不会根据不认识的模型名猜测价格。OpenCode Go 路由（`opencode-go`、`opencode-go-account` 及其账号后缀）按 OpenCode Go 官方模型目录的标准（峰时/列表）价格计量额度，不套用谷时折扣，也不套用 DeepSeek 直接 API 的中国法定节假日例外，也不向其他提供方借用同名模型的 OpenCode Go 价格。当前内置 GPT-6 Astra/6.1 Sol/6 Sol/6 Luna/5.6 Sol/Terra/Luna、5.3/5.2 Codex、部分 Claude Fable/Opus/Sonnet/Haiku、Gemini 2.5 Pro/Flash、DeepSeek Flash/V4 Pro 与 OpenCode Go 目录中的聊天模型。展开每个模型的费用可查看单价、核对日期与官方来源。支持任意提供方路由名称，但不代表代理商实收。

价格核对于 2026-10-23（OpenCode Go 目录为 2026-12-16），随插件交付，不在每次刷新时联网抓价。历史日期也按当前内置/配置价格重算，不代表历史账单。来源：[OpenAI](https://developers.openai.com/api/docs/pricing)、[Codex 积分](https://learn.chatgpt.com/docs/pricing)、[Claude](https://platform.claude.com/docs/en/about-claude/pricing)、[Gemini](https://ai.google.dev/gemini-api/docs/pricing)、[DeepSeek](https://api-docs.deepseek.com/quick_start/pricing/)、[OpenCode](https://opencode.ai/docs/console/models)。逐项来源和倍率保存在 `src/host/price-catalog.ts`，界面使用同一后端数据。

美元卡片是 **API 等价费用估算**，以 Standard/文本付费层作参考。OpenAI、Gemini 及适用的 Claude 模型按每次请求的全部输入应用长上下文倍率，不对整个区间输入总量加价。缓存有效期未记录、缓存输入无法拆分或 DeepSeek 峰谷价有差异时显示估算区间。Gemini 按小时的缓存存储、音频/图像生成差价、服务端工具、速度档位、区域、免费额度及合同折扣不能由现有 Token 记录完整还原。

已知价格且用量可还原的部分会保留小计，显示“已估算 N/M 次已报告调用”。未知模型、不可读会话及缺用量的辅助调用不会按零计价，也不清空其他模型的已知费用；完全无法估算时显示“暂不可估算”。总量能证明缺失缓存为零时可估算价格，但不据此伪造缓存命中率。

GPT 模型详情另列 **Codex Standard 等价积分**及官方费率，缓存写入按普通输入计，无独立写入费。积分与 USD 分开，不将积分折算为订阅美元扣费；包含额度、购买积分单价与实际消耗取决于套餐、协议和速度档位。自定义价格仅提供美元参考，不附带 Codex 积分估算。

## 统计口径

- **GitHub**：当前授权账号名下的全部仓库，扫描全部当前分支，按仓库内 SHA 去重；按提交者时间归入所选日期区间，汇总每次提交的 diff 行数。排除 merge commit，避免重复加上合并 diff；不代表当前文件净变化，也不代表 push 发生时间。已删除分支上且不再可达的提交不在当前扫描范围。仓库失败时展示可读取部分及覆盖进度。仓库明细默认列出全部仓库，包括无提交和失败库，在固定高度区域中滚动浏览；逐项列出新增、删除、净增、提交数。后端按区间内最近提交时间排序，时间相同时按提交数、名称稳定排序；扫描刷新后自动调整顺序。点击仓库或使用下拉框查看单仓汇总和趋势，切换仓库复用区间缓存。失败库显示未知，不能冒充零。
- **Token**：当前 FnDSH 实例的持久化服务可见的全部会话，包括独立子会话。排除分叉继承的事件前缀，最终 usage 替换同次尝试的样本，重试分别计数。使用提供方报告的 Token，不使用上下文长度估算冒充消费量；缺失或不可读记录显示部分统计。
- **辅助调用**：宿主以 `*-llm-request` 事件登记标题生成、联网搜索等辅助模型请求，这些记录本身不带返回用量；插件按事件后缀自动识别，出现时明确显示部分统计，无法从历史日志还原的 Token 不计作零。宿主压缩会话时产生的 `compaction/summary` 事件带有独立模型用量，按一次独立调用计入。本插件不改写宿主请求流程。
- **总 Token**：非缓存输入、缓存读取、缓存写入和输出的总量；优先使用提供方的准确 total。推理 Token 已包含在输出中，不重复相加。缓存命中率是缓存读取占全部输入的比例，分母缺失时显示未知。缺少总量和缓存字段时，仅展示已报告用量下界。
- **RPM/TPM**：区间累计调用/Token 除以区间实际经过的分钟数；包含今日时计算至当前时刻，历史区间使用完整时长，最小分母为一分钟。未落盘的未结算流式片段不属于持久用量，完成结算后更新。

主机指标保持实时。认证 API `api/fndsh-dashboard/snapshot` 接受 Token 参数 `days=N` 或 `from=YYYY-MM-DD&to=YYYY-MM-DD`；GitHub 参数为 `git_days=N` 或 `git_from=YYYY-MM-DD&git_to=YYYY-MM-DD`，以及可选 `repository=owner/name`。每组日期不能混用预设与自定义方式。后端返回 `usageRange`、`gitRange` 及对应分桶；`github.repositoryStats` 提供全部仓库明细，不因单仓选择而改变。

不同浏览器和快速切换的区间独立聚合，共享按会话持久游标增量维护的数字历史，不复用其他区间的结果。GitHub 最多保留四个最近区间；账号扫描排队运行，单次扫描按配置限制并发；驱逐区间和卸载均取消所属进程。大跨度、分支多或 API 限额不足时可能较慢或返回部分结果；超过配置的分支、分页或总时限后停止本次扫描并显示部分统计，界面显示进度和失败状态。

## 开发与验证

```bash
corepack pnpm install --frozen-lockfile
corepack pnpm check
corepack pnpm build
corepack pnpm test
corepack pnpm pack --pack-destination output
```

`vendor/` 中的公共编译配置随仓库交付，开发不依赖相邻管理总仓。后端运行时依赖只有 systeminformation，Cordis 由宿主提供；日期边界使用 `Intl.DateTimeFormat` 与 `@fndsh/time` 的东八区口径实现，不再需要 luxon。浏览器 React 使用 FnDSH 共享实例。Client 构建为原生模块加载器所需的惰性 CJS factory，不运行单独的 Web 应用；构建会先清空 `lib/`，tsc 的客户端编译产物只用于类型检查并在打包前删除，发布包中只保留 esbuild 生成的 `lib/client.js`。

在已准备好的 FnDSH payload 上验证归档安装、原生面板、认证 API、主机资源、本地存储求和、原生主题切换、历史用量、日期控件、图表、窄屏布局和启停：

```bash
corepack pnpm verify:host --fndsh /path/to/FnDSH \
  --playwright /path/to/playwright/package.json --chromium /path/to/chrome \
  --archive /absolute/path/to/fndsh-dsh-dashboard-VERSION.tgz
```

验证使用隔离 profile 和临时数据，不安装、重启或修改正在使用的 FnDSH。截图保存到 `output/verification/`，桌面/深色/手机预览使用真实主机指标、确定性 GitHub 协议测试数据与空会话，页面明确标记测试数据；随后创建父会话、分叉和含历史请求的独立会话，检查持久化用量、去重、两个面板的日期筛选、仓库明细和失败筛选，以及无需配置的官方价格/积分详情。`dashboard-range-test.png` 是明确标记的隔离测试数据，不代表实际消费。验证不调用收费模型。加上 `--wait-github` 可等待本机授权账号完成扫描，该只读扫描与浏览器测试数据分开，校验真实账号逐仓明细的覆盖及总数。

增加 `--pnpm /absolute/path/to/pnpm.mjs` 会使用受限的服务 PATH，预装归档后再通过宿主的 `pnpmCommand` 配置调用真实 `PluginManager.installBundle` 重新安装；宿主启动不传包管理器覆盖，用于验证 NAS 服务安装路径。

增加 `--upgrade-from /absolute/path/to/fndsh-dsh-dashboard-<旧版本>.tgz` 会先安装旧归档，在临时 profile 内仅替换网页代码以复现旧后台/新页面，再通过插件管理器安装最终归档验证恢复。profile 位于插件源码目录之外，避免 Node 的包自引用干扰实际归档加载；替换文件以原子重命名完成，不更改 pnpm 存储中的共享文件。原图标目录不参与测试：安装后的图标和页面内嵌图像均与包内 `icon.webp` 比较 SHA-256，并检查宿主体积限制。

CyberStrikeAI、记忆插件等使用 FnDSH 模型时产生的数字账本也纳入用量统计。默认读取 `$DSH_HOME/plugins/cyberstrike/usage`，可在 dashboard 配置的 `auxiliaryUsageDirectories` 指定最多 16 个绝对路径（空数组关闭）；接入记忆插件时填入其数据目录下的 `usage`。账本行的时间优先取 `time`，缺失时回退 `startedAt`；`usage` 为空按“未报告”计入而不是让整行失败。仅读取数字用量，不读取原始聊天；相同调用 ID 去重，缓存输入按独立桶相加，缺少报告仍标记为不完整。

顶部中央时钟每秒更新，并按后台时间校准；初次打开、页面恢复及每 5 分钟重新校时，不触发每秒资源采样。`GET api/fndsh-time` 通过宿主已认证连接返回服务器 epoch 毫秒、`Asia/Shanghai` 和 UTC+8 偏移，响应不缓存；接口独立于资源/GitHub/用量收集。公共函数与协议见 `@fndsh/time`，随独立构建生成 `lib/shared/time.js`，运行时无相邻源码依赖。

模型用量按 `provider/model` 区分渠道，图例、悬浮提示和模型列表都会显示提供方；宿主公布的提供方显示名（例如各 OpenCode 账号的 `OpenCode Go · <账号>`）优先于内部路由 ID，因此多个账号的用量可按账号区分。`deepseek-v4.1-flash` / `deepseek-v4.1-pro` 复用对应提供方的官方参考价，自定义路由不再显示“暂不可估”。

用量记录按调用持久保留：会话日志删除后，已消耗的 Token 仍保留在用量缓存中并继续计入历史区间；失去文件的辅助账本也不会回退总量。缓存仍受 `maxCachedUsageRecords` 上限约束。

历史补录：在缓存目录放置 `usage-restore.json`（与 `usage.json` 相同的数字格式），插件启动时会合并其中的记录；文件可保留，按 `session/key` 幂等去重。

GitHub 采集改为共享日归档：首次按最近 90 天（或更小的 `maxDays`）扫描一次，所有区间只读归档；刷新时用 `user/repos.pushed_at` 跳过未推送仓库，变化的仓库重读归档窗口并替换对应日行。归档按天持久化，区间切换不再发 GitHub 请求；force-push 会通过最近一次仓库重扫修正窗口内数据，窗口外保留快照。
