#!/usr/bin/env node
/**
 * ComfyUI COMBO 输入四代格式兼容回归（issue #4，纯函数 / 零网络 / 零 GPU）。
 *  ① comboOptionsFromSpec：四代格式 + 畸形输入一律 []（不编造候选）
 *  ② nodeFileList：required / optional 两路都走同一提取口径
 *  ③ weightFilesFromObjectInfo：四代格式 + 非字符串成员剔除（白名单边界不变）
 *  ④ 真实 issue 形状：0.46.0 的 UpscaleModelLoader / UpscaleModelLoaderVOSR2
 */
import { comboOptionsFromSpec, nodeFileList } from '../lib/config.js'
import { weightFilesFromObjectInfo } from '../lib/comfy-catalog.js'

let pass = 0; let fail = 0
const ok = (name, cond, extra = '') => {
  if (cond) { pass += 1; console.log(`  ✓ ${name}`) } else { fail += 1; console.log(`  ✗ ${name}${extra ? ` — ${extra}` : ''}`) }
}
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b)

// ── ① 四代格式 ──────────────────────────────────────────────────────────
console.log('comboOptionsFromSpec：四代 COMBO 格式')
const GEN1 = [['a.pth', 'b.pth'], {}]                          // 最老：spec[0] 就是候选数组
const GEN2 = ['COMBO', ['a.pth', 'b.pth']]                     // 中间：spec[1] 是候选数组
const GEN3 = ['COMBO', { multiselect: false, options: ['a.pth', 'b.pth'] }] // 0.46+
const GEN4 = [{ options: ['a.pth', 'b.pth'] }, {}]             // 少数节点：options 挂 spec[0]

ok('① 最老 [list, {}] → spec[0]', eq(comboOptionsFromSpec(GEN1), ['a.pth', 'b.pth']))
ok('② 中间 ["COMBO", list] → spec[1]（issue 建议方案会漏掉这一代）',
  eq(comboOptionsFromSpec(GEN2), ['a.pth', 'b.pth']))
ok('③ 0.46+ ["COMBO", {options}] → spec[1].options',
  eq(comboOptionsFromSpec(GEN3), ['a.pth', 'b.pth']))
ok('④ 少数节点 options 挂 spec[0] 也能取到',
  eq(comboOptionsFromSpec(GEN4), ['a.pth', 'b.pth']))

console.log('comboOptionsFromSpec：畸形输入不编造候选')
for (const [label, bad] of [
  ['null', null], ['undefined', undefined], ['字符串', 'COMBO'], ['数字', 42],
  ['对象', { options: ['x.pth'] }], ['空数组', []], ['单元素 ["COMBO"]', ['COMBO']],
  ['options 非数组', ['COMBO', { options: 'x.pth' }]],
  ['第二位是 null', ['COMBO', null]],
]) ok(`${label} → []`, eq(comboOptionsFromSpec(bad), []))

// ── ② nodeFileList required / optional ──────────────────────────────────
console.log('nodeFileList：required / optional 两路同口径')
for (const [gen, spec] of [['①', GEN1], ['②', GEN2], ['③', GEN3], ['④', GEN4]]) {
  ok(`required · 第${gen}代`, eq(nodeFileList({ input: { required: { model_name: spec } } }, 'model_name'), ['a.pth', 'b.pth']))
  ok(`optional · 第${gen}代`, eq(nodeFileList({ input: { optional: { model_name: spec } } }, 'model_name'), ['a.pth', 'b.pth']))
}
ok('required 优先于 optional（两者都有时取 required）', eq(nodeFileList({
  input: { required: { model_name: GEN3 }, optional: { model_name: GEN1 } },
}, 'model_name'), ['a.pth', 'b.pth']))
ok('字段缺失 → []', eq(nodeFileList({ input: { required: {} } }, 'model_name'), []))
ok('schema 缺失 → []（不抛错）', eq(nodeFileList(null, 'model_name'), []))

// ── ③ 真实 issue 全链形状 ───────────────────────────────────────────────
console.log('真实 issue 形状：0.46.0 的 UpscaleModelLoader')
const ISSUE046 = {
  UpscaleModelLoader: {
    input: {
      required: {
        model_name: ['COMBO', {
          multiselect: false,
          options: ['RealESRGAN_x4plus_anime_6B.pth'],
        }],
      },
    },
  },
}
ok('0.46.0 UpscaleModelLoader 能提出 RealESRGAN 模型名',
  eq(nodeFileList(ISSUE046.UpscaleModelLoader, 'model_name'), ['RealESRGAN_x4plus_anime_6B.pth']))
ok('旧版形状仍逐字不变（升级不破坏老 ComfyUI）', eq(nodeFileList({
  input: { required: { model_name: [['RealESRGAN_x4plus.pth'], {}] } },
}, 'model_name'), ['RealESRGAN_x4plus.pth']))
ok('中间形状也不会静默失明', eq(nodeFileList({
  input: { required: { model_name: ['COMBO', ['RealESRGAN_x4plus.pth']] } },
}, 'model_name'), ['RealESRGAN_x4plus.pth']))

// ── ④ weightFilesFromObjectInfo 四代格式 ────────────────────────────────
console.log('weightFilesFromObjectInfo：同一口径 + 非字符串剔除')
const wfSpec = (spec) => weightFilesFromObjectInfo({ UNETLoader: { input: { required: { unet_name: spec } } } })
for (const [gen, spec] of [['①', GEN1], ['②', GEN2], ['③', GEN3], ['④', GEN4]]) {
  ok(`unet 候选 · 第${gen}代`, eq(wfSpec(spec).unet, ['a.pth', 'b.pth']))
}
ok('非字符串成员被剔除（白名单安全边界不变）',
  eq(wfSpec(['COMBO', { options: ['ok.safetensors', 42, null] }]).unet, ['ok.safetensors']))
ok('中间格式同样剔除非字符串', eq(wfSpec(['COMBO', ['ok.safetensors', 42]]).unet, ['ok.safetensors']))
ok('畸形形状 → 空数组，不抛错', eq(wfSpec(['COMBO']).unet, []) && eq(wfSpec(null).unet, []))
ok('非对象 info → null（触发回退，不放宽白名单）',
  weightFilesFromObjectInfo(null) === null && weightFilesFromObjectInfo([]) === null)

console.log(`结果：${pass} 通过 / ${fail} 失败`)
process.exit(fail > 0 ? 1 : 0)
