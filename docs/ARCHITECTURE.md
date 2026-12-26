# Vexa 0.3.0 开发设计与边界

本轮从经过评审的 UI 原型进入桌面 MVP 开发，原型保留在 `ui-preview/`，正式应用独立使用 Vue 3、Pinia、TypeScript 严格模式、Electron 和 Vite。浅色、深色、跟随系统属于正式功能，并持久化设置。

## 内核选择

- Electron 保持网页界面与工具链一致；Tauri 的系统 WebView 不能直接解决跨平台媒体兼容问题，还会引入 Rust 与原生集成工作。
- 本轮首先实现可替换的 HTML5 Video 适配器，便于验证真实导入、多实例生命周期、布局和用户流程。支持范围以实际 Electron 解码能力为准，绝不将 MP4/MKV 扩展名识别当作编码支持保证。
- libmpv 和 libVLC 的解码能力更广，但 Electron 中原生画面合成、悬浮控件、macOS 硬解与跨架构分发需要独立验证。本轮没有将它们冒充为已完成的兼容性后备。
- H.264/AAC MP4 与 VP8/VP9 WebM 纳入本轮样本；HEVC、AV1、MKV 及其他音轨组合逐项记录验证结果。不能播放时明确显示编码限制，绝不自动上传或转码。

## 进程与安全

- 主进程：窗口、文件选择、安全 IPC、媒体授权协议、偏好设置、系统集成。
- 后台 Worker：SQLite、递归扫描、媒体探测、缩略图队列。FFprobe/FFmpeg 以无 shell、隐藏子进程运行，限制并发、超时和输出大小。
- 渲染进程：Vue 界面、播放器实例和纯布局计算。开启沙箱与上下文隔离，禁用 Node 集成，不暴露任意 IPC 或任意文件读取。
- `vexa://app` 提供打包界面；`vexa-media://media/<id>` 与 `vexa-media://thumb/<id>` 只按数据库中的媒体 ID 解析路径，支持 GET/HEAD/Range。拒绝任意路径、目录穿越、未知 ID、外部导航、新窗口及网络权限；全屏权限仅授予应用自己的主窗口。
- 本地播放页面不依赖在线字体、图片或代码，渲染进程继续阻止外联。可选 X 下载仅在用户主动安装、解析或下载时使用独立后台网络能力。开发服务器仅在开发模式允许回环地址。

## 数据

- `media`：规范路径、文件变化标识、时长、分辨率、编码、索引状态、封面状态、收藏。
- `roots`：导入目录、递归设置、可用状态。
- `media_roots`：媒体与目录多对多关联，处理父子目录重叠导入。
- 使用 sql.js 的真实 SQLite 数据文件，放在 Electron userData 中，由 Worker 独占；导出后通过临时文件原子替换。
- `settings.json` 保存白名单设置；窗口边界独立保存。默认不保存播放进度、媒体墙、观看历史或随机记录。
- 缩略图为可删除缓存，关闭后不生成文件，清除时防止旧任务回写。用户视频始终只读。

## 模块与接口

- `src/shared/contracts.ts`：媒体、设置、任务和窄接口 `DesktopApi`。
- `electron/library.ts` / `library-worker.ts`：扫描、探测、缓存和 SQLite。
- `electron/main.ts` / `preload.ts`：系统边界与 IPC。
- `src/core/layout.ts` 支持 1～32 路、横竖屏、主次/智能/网格和无空槽分区。
- `src/core/random.ts` 根据片长计算随机起播区间，至少保留 10 秒播放时间。
- `src/shared/library-query.ts` 在主进程与 Worker 校验筛选条件、抽样数量和媒体 ID。分页和抽样共用参数化 SQL 条件。默认按名称升序翻页使用 `(name COLLATE NOCASE, id)` 索引，以媒体 ID 确定同名条目的顺序。
- `src/core/virtual-grid.ts` 和 `components/VirtualMediaGrid.vue` 计算可视范围与预留行，按需请求每页 100 条，库页缓存最多 7 页。选择集独立于页缓存。
- `src/core/playback-quality.ts`：实际解码帧计数差值、预热与暂停排除、持续掉帧判定；不伪造 GPU/CPU 指标。
- `src/player/engine.ts`：播放器控制适配层，Vue 不直接管理底层实例命令。
- `src/stores/`：视频库分页、设置、播放墙与会话内随机状态。
- 暂停状态分别记录用户意图和资源/放大限制，解除限制只恢复用户原本想播放的画面；隐私操作写入全体暂停意图。播放 Promise 按实例和媒体 ID 检查过期响应。
- `src/composables/useIdleControls.ts`：全屏播放 2.8 秒无操作后隐藏控件；鼠标、键盘、面板展开和拖动状态共同决定是否保持可见，退出全屏/暂停与卸载时清理定时器。
- `src/components/WallControls.vue` 在播放墙底部提供统一百分比进度、总音量和倍速。拖动进度时预览位置，松开后一次跳转并保留暂停状态。全屏展开时只移动右侧按钮组，保留视频区域大小。

## 随机换片

手选建墙、追加、指定替换和减少画面数不请求随机候选。需要随机视频时，`library:sample` 将当前筛选、所需数量、排除名单和最近 20 条记录发给 Worker。SQLite 扫描符合条件的记录，排除失联、读取失败、已占用和本次会话内已知播放失败的媒体。先按近期是否选中过分组，再在组内随机排序。抽出行号后只读取目标视频的完整记录，每次最多 32 条。渲染进程无需缓存整个媒体库。

播放墙将 32 毫秒内触发的自动换片合并为一次抽样。不同批次串行执行，后续请求会排除前一批已换入的视频。应用结果前再次检查锁定状态、当前占用和播放意图。用户指定替换或移出画面会取消该画面的待处理请求。切换随机来源、修改生效中的筛选、创建新墙或隐私隐藏会取消全部待处理请求。

## 验证与分发

当前工作区增加 `electron/downloads.ts`：会话队列、固定版本组件校验、无 shell 子进程、单并发下载、局部取消及进程树清理。主进程只接受已解析的短期预览 ID 与已存在的画质选项；目录来自系统选择器，最终文件通过独立临时目录校验后以不覆盖已有文件的方式发布。视频标题不参与路径生成；`.vexa-downloads` 不参与递归导入。

`electron/download-network.ts` 使用内存 Session 获取组件与小封面，请求及重定向均按 HTTPS 主机白名单校验，与渲染页面的拒绝外联 Session 分开。下载子进程只启用 Twitter 系列提取器，禁用外部配置/插件/exec/cache/update；系统代理解析为明确地址后传递，手动代理配置经白名单验证。签名媒体 URL 不进入任务快照或用户日志。

`src/components/DownloadsPanel.vue` / `stores/downloads.ts` 提供主题一致的独立下载页和事件驱动状态。任务不持久化；下载与入库状态分开，索引失败不回退下载结果。下载完成不自动播放。X 下载的实际联网验证单独记录于 X_DOWNLOAD_TEST.md；v0.3.0 发布时另以打包后的实际程序复测。

`XLoginPopover.vue` 将可选登录、备用方式和诊断放在局部非模态浮层，说明账号会话的实际权限、加密保存与清除方式；页面只保留紧凑状态入口，顶栏没有应用账号头像。浮层支持点外部、Esc 回焦、小窗口定位及深浅主题。

`SelectMenu.vue` 统一倍速、来源、排序、筛选、换片间隔、下载连接和画质选择。数字选项保持数字类型，键盘通过方向键/Home/End/Enter 选择，Esc 取消；实际焦点留在触发器，兼容设置对话框焦点约束。菜单挂载到当前全屏元素或页面主体，避免视频边界裁切，并按空间自动向上展开。共享的打开状态限制同一时间一个菜单，全屏菜单展开时保持播放控件可见；监听器和状态随组件卸载清理。

`src/shared/contracts.ts` 集中定义 32 路画面上限、16 路资源提醒阈值、数量预设和 0.5×～5× 指定倍速；单画面与统一控制共用同一组倍速。创建、追加和调整数量在修改状态前检查上限，超量不会截断原有画面。高数量提示与实际掉帧提示共用一个非模态状态栏，实测掉帧优先显示；资源模式由用户主动选择，全屏静止时提示随控件隐藏。

`electron/x-auth.ts` 提供用户主动发起的 X 官方登录窗口，使用独立内存 Session、沙箱、隔离上下文、无 preload/Node、拒绝任意弹窗与权限。`x-login-policy.ts` 区分顶层 X/Twitter 导航和可信验证码子框架跳转，允许实际观察到的官方登录资源；该 Session 的 User-Agent 去掉应用标记，保留真实 Chromium 版本。未主动连接时不加载登录页，不访问其他浏览器账号。连接诊断只保留最多 8 条服务名称与请求状态，既不收集 URL/请求正文，也不保存登录凭据。系统浏览器备用入口固定为官方 X 登录页，不自动导入外部浏览器账号。

`x-credentials.ts` 只接收 X 的 auth_token/ct0，凭据通过 safeStorage 异步系统加密保存；临时 Netscape 文件只用于提取器命令，执行后清理，启动时清除崩溃遗留文件。退出时销毁登录窗口并清理该 Session，不因远程页面阻止关闭而挂住应用。

提取器的歧义 No video / No formats 错误保留分类，只对此类错误追加一次 syndication 解析；网络、登录和限流失败不扩大重试。成功的解析通道随后台预览/任务保存，下载使用相同通道。渲染界面只得到登录连接状态，不接收凭据或临时凭据路径。

0.2.1 的体积优化限定在分发层：Vue/Pinia 使用已有界面构建产物，避免生产依赖重复打包；sql.js 只保留 Worker 实际使用的 `sql-wasm.js` 和 `sql-wasm.wasm`；Electron 语言保留简体中文和英语。运行环境、渲染后备、编解码库、FFmpeg/FFprobe 二进制和许可证完整保留。

NSIS 关闭当前尚未使用的差分更新包模式，采用离线整包的 solid 压缩和 BCJ2；没有增加运行时下载。输出按 `release/<版本号>/` 隔离，减少旧版目录占用对新包的影响。`npm run test:package` 检查分发内容、媒体工具哈希，并验证安装器内嵌压缩档案的解压与 CRC。

单元验证布局几何不变量、随机锁定/去重、请求范围解析、设置白名单、真实文件扫描、SQLite 重开与取消行为；桌面验证真实导入、视频读取跳转、主题持久化、隐私恢复、跨布局实例保留。构建与打包在完成后记录结果。Windows 本机验证，macOS Intel/Apple Silicon 在缺少设备时明确标记未验证。

参考：[Electron 安全](https://www.electronjs.org/docs/latest/tutorial/security)、[协议接口](https://www.electronjs.org/docs/latest/api/protocol)、[拖拽文件路径](https://www.electronjs.org/docs/latest/api/web-utils)、[sql.js](https://github.com/sql-js/sql.js)、[Electron Builder](https://www.electron.build/)。
