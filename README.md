# FnDSH 资源与用量

独立业务插件 `@fndsh/dsh-dashboard`。安装并启用后，FnDSH 侧栏出现“资源与用量”，提供主机 CPU、内存、GPU、本地存储汇总，GitHub 今日新增/删除代码行数，以及全部持久会话的模型用量。支持最近 1/7/15/30/90 天与自定义日期；单日按小时、多日按天展示，图表可切换柱状与面积。界面使用 FnDSH 主题 token，跟随宿主的浅色、深色与系统偏好即时切换，支持桌面和窄屏。

## 安装

打开 FnDSH 的“插件 → 安装插件”，填写构建生成的 `output/fndsh-dsh-dashboard-<版本>.tgz` 在主机上的绝对路径，完成安装后启用；此处填写 FnDSH 主机路径。未启用 HMR 的 profile 按界面提示重启后加载。预构建包不在 NAS 编译源码。支持的 Harness 版本由 `package.json` 的 `engines.dsh` 定义，独立于 FnDSH FPK 的版本。

资源来自运行 FnDSH 的主机。GPU 利用率和显存依赖硬件与驱动，缺少指标显示“—”。磁盘默认显示全部本地存储，并可选择单个卷；总量、已用和可用由后端汇总。按块设备真实路径去重，排除容器 overlay、临时/聚合视图、loop 镜像及远程网盘。统计的是本地已挂载文件系统，未挂载硬盘、RAID 底层与缓存层不重复相加；保留文件系统预留空间的口径。容量使用十进制 GB/TB。插件只读采集，不控制进程或系统设置。

第三方插件更换版本时，若宿主没有提供更新入口，先在插件页停用并卸载旧版本，再安装新归档。插件不单独存储会话和用量数据库，卸载不会删除 FnDSH 的持久会话。

GitHub 使用主机现有 `gh` 命令及该用户的授权。插件不保存 GitHub token，也不向浏览器传递授权信息。主机先完成 `gh auth login`；应用运行账号须能使用该授权。未连接、限流、网络错误和部分仓库失败均显示明确状态。

安装器返回退出码 127 且详情为 `spawn pnpm ENOENT`，表示运行 FnDSH 的服务环境找不到包管理器。可在当前 profile 的 `cordis.patch.yml` 为已有的 `plugin-manager` 行配置 `pnpmCommand`，填写已安装且运行账号可执行的 pnpm 入口绝对路径。应确认该入口在服务的 PATH 与随包 Node 下能运行；终端中可用的 Corepack 不一定存在于应用服务的 PATH。此项配置属于宿主安装器，不放入本插件配置。安装时使用打包归档，源码目录供开发使用。

## 配置

修改当前 profile 的 `cordis.patch.yml` 覆盖配置；未启用 HMR 的部署需重启后生效。覆盖项的 config 为完整值；省略字段使用插件内的默认值：

```yaml
- id: fndsh-dashboard
  name: '@fndsh/dsh-dashboard'
  config:
    timezone: system
    refreshSeconds: 3
    resourceCacheSeconds: 2
    usageCacheSeconds: 15
    maxUsageDays: 366
    github:
      enabled: true
      command: gh
      cacheSeconds: 300
      timeoutSeconds: 30
      concurrency: 4
    prices: []
```

`timezone` 为 `system`（主机时区）或 IANA 时区，例如 `Asia/Shanghai`、`UTC`。日期区间包含所选结束日期，时间边界是开始日零点至结束日的下一日零点，处理夏令时的 23/25 小时日。`maxUsageDays` 为单次查询的最大跨度，默认 366 天，可设 1–3660 的整数；它不删除历史记录。拒绝未来、倒置、缺失或超限日期。刷新和缓存单位为秒；GitHub 缓存至少 60 秒，查询并发为 1–10。磁盘、CPU 等由后端缓存，多个浏览器共享采样；GitHub 扫描在后台运行并显示仓库进度。

`prices` 按 provider/model 精确匹配，金额为 USD/百万 Token，四种单价都必须提供：

```yaml
prices:
  - provider: your-provider
    model: your-model
    input: 1
    output: 2
    cacheRead: 0.1
    cacheWrite: 0.5
```

这里的数值仅说明配置格式，不是任何模型的实际报价。未配置对应价格、缺少所需缓存用量或统计不完整时显示“暂不可估算”，不会虚构账单。预估费用按当前配置计算，不是平台账单。

## 统计口径

- **GitHub**：当前授权账号名下的全部仓库，扫描全部当前分支，按仓库内 SHA 去重；按提交者时间归入今日，汇总每次提交的 diff 行数。排除 merge commit，避免重复加上合并 diff；不代表当前文件净变化，也不代表 push 发生时间。已删除分支上且不再可达的提交不在当前扫描范围。仓库失败时展示可读取部分及覆盖进度。
- **Token**：当前 FnDSH 实例的持久化服务可见的全部会话，包括独立子会话。排除分叉继承的事件前缀，最终 usage 替换同次尝试的样本，重试分别计数。使用提供方报告的 Token，不使用上下文长度估算冒充消费量；缺失或不可读记录显示部分统计。
- **辅助调用**：当前宿主只持久化标题生成的请求，没有保存其返回用量。所选区间出现这类记录时面板明确显示部分统计，无法从历史日志还原的 Token 不计作零；本插件不改写宿主请求流程。
- **总 Token**：非缓存输入、缓存读取、缓存写入和输出的总量；优先使用提供方的准确 total。推理 Token 已包含在输出中，不重复相加。缓存命中率是缓存读取占全部输入的比例，分母缺失时显示未知。缺少总量和缓存字段时，仅展示已报告用量下界。
- **RPM/TPM**：区间累计调用/Token 除以区间实际经过的分钟数；包含今日时计算至当前时刻，历史区间使用完整时长，最小分母为一分钟。未落盘的未结算流式片段不属于持久用量，完成结算后更新。

日期选择仅改变 Token、费用、缓存率、模型趋势和活跃会话统计，主机指标保持实时，GitHub 保持今日。认证 API `api/fndsh-dashboard/snapshot` 接受 `days=N`，或成对的 `from=YYYY-MM-DD&to=YYYY-MM-DD`；不能同时提交两种方式。后端返回接受的 `usageRange` 及对应分桶。不同浏览器和快速切换的区间独立聚合，共享按会话 revision 缓存的数字历史，不复用其他区间的结果。

## 开发与验证

```bash
corepack pnpm install --frozen-lockfile
corepack pnpm check
corepack pnpm build
corepack pnpm test
corepack pnpm pack --pack-destination output
```

`vendor/` 中的公共编译配置随仓库交付，开发不依赖相邻管理总仓。后端运行时依赖只有 systeminformation 和 luxon，Cordis 由宿主提供；浏览器 React 使用 FnDSH 共享实例。Client 构建为原生模块加载器所需的惰性 CJS factory，不运行单独的 Web 应用。

在已准备好的 FnDSH payload 上验证归档安装、原生面板、认证 API、主机资源、本地存储求和、原生主题切换、历史用量、日期控件、图表、窄屏布局和启停：

```bash
corepack pnpm verify:host --fndsh /path/to/FnDSH \
  --playwright /path/to/playwright/package.json --chromium /path/to/chrome
```

验证使用隔离 profile 和临时数据，不安装、重启或修改正在使用的 FnDSH。截图保存到 `output/verification/`，桌面/深色/手机预览使用真实主机指标及空会话；随后创建父会话、分叉和含历史请求的独立会话，检查持久化用量、去重与日期筛选。`dashboard-range-test.png` 是明确标记的隔离测试数据，不代表实际消费。验证不调用收费模型。加上 `--wait-github` 可等待本机授权账号完成扫描，并验证仓库筛选。

增加 `--pnpm /absolute/path/to/pnpm.mjs` 会使用受限的服务 PATH，并仅通过宿主的 `pnpmCommand` 配置调用真实 `PluginManager.installBundle` 安装归档；宿主启动不传包管理器覆盖，用于验证 NAS 服务安装路径。
