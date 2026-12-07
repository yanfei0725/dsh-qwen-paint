# COMBO 输入四代格式兼容（issue #4）

> 设计说明外置，保持 `lib/*.js` 合计 ≤ 2,097,152 B（raw UTF-8）红线。

## 案发经过

用户报告：ComfyUI 0.46.0 上放了 `RealESRGAN_x4plus_anime_6B.pth`，ComfyUI 自己在
`GET /models/upscale_models` 里能列出它，但插件的 `upscale_image` 报「没找到 RealESRGAN 放大模型」。

根因：`lib/config.js` 的 `nodeFileList()` 用 `Array.isArray(spec[0])` 判定候选列表。
0.46.0 把 COMBO 输入从「spec[0] 是数组」改成了「spec[1].options 是数组」，
判定恒假 → 永远返回 `[]`。

## 四代格式（全部要认）

```js
// ① 最老：spec[0] 就是候选数组
[['a.pth', 'b.pth'], {}]

// ② 中间：spec[0] 是类型名 "COMBO"，spec[1] 才是候选数组
['COMBO', ['a.pth', 'b.pth']]

// ③ ComfyUI 0.46.0+：spec[1] 变成对象，候选挪进 options
['COMBO', { multiselect: false, options: ['a.pth', 'b.pth'] }]

// ④ 少数节点把 options 挂在 spec[0] 对象上
[{ options: ['a.pth', 'b.pth'] }, {}]
```

issue 建议的补丁只写了 `spec[1]?.options ?? spec[0]?.options`，**吃不下第②代中间格式**
（`spec[1]` 是数组、没有 `.options`；`spec[0]` 是字符串、也没有 `.options`）。
所以本实现多加一条 `Array.isArray(spec[1])` 分支，四代全收。

## 判定顺序与边界

1. `!Array.isArray(spec)` → `[]`
2. `Array.isArray(spec[0])` → `spec[0]`（第①代）
3. `Array.isArray(spec[1])` → `spec[1]`（第②代）
4. `spec[1]?.options ?? spec[0]?.options`，是数组才返回（第③④代）
5. 任何畸形 / 缺件一律 `[]`，**不编造候选**

`nodeFileList()` 只负责「提取候选数组」，不清洗成员；
`weightFilesFromObjectInfo()` 沿用既有 `typeof x === 'string'` 过滤，
白名单安全边界逐字不变（候选空 = 拒绝该次选择，不放宽）。

## 统一口径的三处调用

| 位置 | 用途 | 失明后果 |
|---|---|---|
| `config.js#nodeFileList` | 超分模型清单、UNET/GGUF/LoRA/ControlNet/VoSR2 自动挑选、`/upscale/manual/capabilities` | 超分显性报错；主链因 DEFAULTS 兜底只是静默失去自动挑选 |
| `config.js#listComfyModels` | 列出模型端点 | 各类模型列表返回空 |
| `comfy-catalog.js#weightFilesFromObjectInfo` | status 权重校验复用全量 object_info | 静默失去候选，非字符串过滤边界保持 |

三处同一口径，避免「修了超分、status 仍然失明」的半吊子修复。

## 回归

`scripts/test-combo-options.mjs`：35 项，覆盖四代格式 × required/optional ×
真实 issue 形状（0.46.0 的 `UpscaleModelLoader`）× 畸形输入 × 非字符串过滤，
已登记进 `scripts/test-all.mjs` 全量清单。
