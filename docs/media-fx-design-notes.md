# media-fx.js 设计说明（从 lib 外置，功能不变）

## 输出围栏 `resolveFxOutput`

media-fx 只做目录安全 + 扩展名白名单。刻意不复用 `convert_media` 的
`resolveMediaOutputPath`：那个强校验"扩展名必须等于 11 种格式表之一"，
而音频后处理常出 `.m4a` / `.ogg` / `.flac`（不在那张表里），复用会误拒合法调用。
目录围栏口径与它完全一致（拒 `..` / 盘符越界 / 目录本身）。

## 音频后处理 `buildAudioFxArgs`

纯函数构建 ffmpeg argv，不执行、不碰路径围栏之外的东西。
滤镜顺序固定，保证跨调用可复现；每个开关默认关闭，只按显式参数开。

## 中置相消 `buildSplitArgs`

- `mode=vocal_remove`（近似伴奏）：c0=FL−FR, c1=FR−FL。
- `mode=vocal_isolate`（近似人声）：c0=FL−FR, c1=FL−FR。

仅对"人声严格居中"的立体声有效，如实标注非 BS-RoFormer 级。

## 放大保 alpha（issue #4 → #5 修正）

### PNG 透明检测

- IHDR colorType 4/6 直接判透明。
- colorType 3（调色板）靠 `tRNS` 块表达透明，GIMP / PS「存储为 Web 所用格式」会产出这类文件，
  必须一并检测，否则这类素材永远不会进入合成底 → 贴回 alpha 流程（issue #5 盲区）。
- WebP：VP8X / VP8L 的 alpha flag。

### ffmpeg 滤镜链语法（issue #5 真机验证）

- `scale2ref=bg[b][f]` 是错的：`bg` 被当成尺寸参数解析，ffmpeg 报 `Invalid size 'bg'`，
  必失败。且 `scale2ref` 在 ffmpeg 9.x 已废弃。
- 正确写法是 `scale=rw:rh`（rw/rh 是 scale 的参考尺寸变量，不是 scale2ref 专用）。
- 合成底：`[1:v]format=rgba[fg];[0:v][fg]scale=rw:rh[b];[b][fg]overlay=0:0:format=auto[v]`。
- 贴回 alpha：`alphaextract` → `scale=rw:rh:flags=neighbor` → `alphamerge`，
  不乘 RGB，故无 premultiply 暗边。
- 真机实测：当前写法 exit≠0；新写法 exit=0，输出 rgba、白底 alpha=255。

## 抠图带蒙版（issue #6）

`alphamerge` 没有 `inputs` 选项（`inputs=N` 是 overlay / amix 的参数），
且 `-vf` 无法引用第二路输入，必须改 `-filter_complex` + `-map`。

issue 建议的 `[k][m]alphamerge` 虽能跑通，但它用 mask 直接覆盖键控 alpha：
绿底区域在蒙版白色处**不会被抠掉**（真机实测 (绿底,mask白) alpha=255）。
正确语义是「键控 alpha × 蒙版灰度」取交集，只有两者都保留才不透明。
