# 端点工厂与外置注册表设计说明

> 从 `lib/route-factory.js` 与 `lib/tool-registry.js` 头部外置，守住 lib 2 MB 红线。

## route-factory.js（优化接力节点②，2026-11-19）

13 个 `*-endpoints.js` 里逐字重复的五段样板（本机门 → 方法门 → 写守卫 → body 解析 →
try-catch 收口）收敛成一个描述式 `route()`。行为逐字对齐原样板：

- 本机门 403 `'local requests only'`（永远最前）
- 方法门 405 `'<METHOD> only'`（`spec.method` 支持 `'GET'` / `'POST'` / `'GET, HEAD'`；
  历史/配置的只读路由原本收 GET+HEAD 但文案是 `'GET only'`，用 `onlyText` 钉回原样）
- 写守卫 `guardWriteRequest`（`spec.guard=true` 才有，守卫自己响应失败即返回）
- `before` 钩子：依赖门 / 配置门（redraw 未接线 → 500、outputDir 未配置 → 400）。
  原样板里这些检查在 try 之前、body 解析**之前**，顺序不能挪 —— 钩子自己 respond
  后返回 false 即短路（`readJsonBody` 就不会被调用）。
- body 解析 `readJsonBody ?? {}`（`spec.parse=true` 才有）
- catch 收口：细节只进日志 —— warn 级、**单条** msg（`'[route 路径] 原文'`），
  与各端点原样板同级同形（test-history 锁了 `level==='warn'` 且 msg 含错误原文；
  log 的签名是 `(level, msg)` 两参，错误必须拼进 msg 而不是第三个参数）；
  响应固定文案（项目私规：不回吐 `error.message` —— 顺带修齐 reference / ui-edit /
  video-frames 等文件的历史泄漏点），`failText` 可按路由覆盖原文案。

**契约约束**：路径字面量必须留在各端点模块源码里（test-accel-config 的 49 条白名单与
test-product-round 的双向集合锁都按源码文本对账），本工厂不持有任何路径。

签名：

```js
makeRouteFactory(helpers) // helpers: isLocalRequest / guardWriteRequest /
                          //          readJsonBody / respondJson / log
  => route(spec) // spec: path, method?, guard?, parse?, before?, failText?, onlyText?, handler
  => {kind:'exact', path, handler}
```

## tool-registry.js（新增工具与端点的外置注册层）

### 为什么存在

`lib/index.js` 贴着 DSH Store 的 262144 B 单文件上限，0.32.1 发布时只剩 19 B。
再往 index.js 里逐个 `import` + `step('register.xxx', ...)` 必然爆红线。
⇒ 把整批新能力收敛到这一层，index.js 只留一行调用，并同时把顶部那段
「空闲自动关停 ComfyUI」的设计要点注释搬到这里保存（净减字节）。

### 从 index.js 搬来的设计要点（原文保留，别再丢）

⑥ 空闲自动关停 ComfyUI（用户 2026-10-07 要求「不要让 comfyUI 一直跑着，
   只要五分钟不生图 comfyUI 后端自动关闭」）：

- 计时只在插件出过图之后才开始（`lastActivityAt` 初始为 null）——
  这样绝不会误关用户自己打开的、正在本机 ComfyUI 里用的 ComfyUI；
- 到点还要再确认：ComfyUI 在线、且 `/queue` 为空（有任务在跑就续期）；
- 只杀「监听该端口 且 命令行确实像 ComfyUI（含 `comfy…main.py`）」的进程，
  认不出来就跳过并记日志 —— 绝不按端口盲杀。

### 诚实边界

所有新增能力在没有注入真实 I/O 时一律**明确降级**，不假装可用：
ffmpeg 没探测到就说未检测、doctor 没探针就说未检测、历史库打不开就说不可用、
DAG 默认 `dry_run` 只出计划。用户资料里的性能倍率是 unverified，不写进结论。
