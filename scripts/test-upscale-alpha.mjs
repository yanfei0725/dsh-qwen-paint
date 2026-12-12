#!/usr/bin/env node
/**
 * upscale_image 透明通道保全回归（issue #4 补充观察，纯函数 / 零 ffmpeg / 零网络）。
 * ⚠ 本文件的集成契约段是**源码形态护栏**，不是行为验证；真正的 argv 传参行为
 *   由 test-upscale-exec-argv.mjs 与 test-ffmpeg-real.mjs 真跑锁定。
 *  ① imageHasAlpha：PNG IHDR colorType / WebP VP8X·VP8L flag / 非透明格式
 *  ② 合成纯色底 argv：color 源 + scale2ref + overlay，不写死宽高
 *  ③ 贴回 alpha argv：alphaextract + scale2ref + alphamerge，不乘 RGB（无暗边）
 *  ④ 集成层降级契约：ffmpeg 不可用 → 原图放大；贴回失败 → 保留不透明结果
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { imageHasAlpha, buildUpscaleFlattenArgs, buildUpscaleAlphaArgs } from '../lib/media-fx.js'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
let pass = 0; let fail = 0
const ok = (name, cond, extra = '') => {
  if (cond) { pass += 1; console.log(`  ✓ ${name}`) } else { fail += 1; console.log(`  ✗ ${name}${extra ? ` — ${extra}` : ''}`) }
}
const has = (s, needle) => s.includes(needle)

// ── ① 头部检测 ──────────────────────────────────────────────────────────
console.log('imageHasAlpha：文件头判定')
const png = (ct) => { const b = Buffer.alloc(30); b.write('PNG', 1, 'ascii'); b[25] = ct; return b }
ok('PNG colorType 6 (RGBA) → true', imageHasAlpha(png(6)) === true)
ok('PNG colorType 4 (Gray+Alpha) → true', imageHasAlpha(png(4)) === true)
ok('PNG colorType 2 (RGB) → false', imageHasAlpha(png(2)) === false)
ok('PNG colorType 0 (Gray) → false', imageHasAlpha(png(0)) === false)
// issue #5：调色板 PNG 靠 tRNS 块表达透明，按 chunk 结构找，不用裸 includes 防误判
const crcTable = new Int32Array(256)
for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1); crcTable[n] = c }
const chunk = (t, d) => {
  const l = Buffer.alloc(4); l.writeUInt32BE(d.length)
  const tt = Buffer.from(t, 'ascii'); let c = -1
  for (const x of Buffer.concat([tt, d])) c = crcTable[(c ^ x) & 255] ^ (c >>> 8)
  const crc = Buffer.alloc(4); crc.writeUInt32BE((c ^ -1) >>> 0)
  return Buffer.concat([l, tt, d, crc])
}
const palettePng = (withTrns) => {
  const ih = Buffer.alloc(13); ih[8] = 8; ih[9] = 3
  const parts = [Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ih), chunk('PLTE', Buffer.from([255, 0, 0, 0, 255, 0]))]
  if (withTrns) parts.push(chunk('tRNS', Buffer.from([255, 0])))
  parts.push(chunk('IEND', Buffer.alloc(0)))
  return Buffer.concat(parts)
}
ok('PNG colorType 3 + tRNS 块 → true（issue #5 盲区）', imageHasAlpha(palettePng(true)) === true)
ok('PNG colorType 3 无 tRNS → false', imageHasAlpha(palettePng(false)) === false)
ok('像素数据里裸 tRNS 字节串不误判（按 chunk 结构）', (() => {
  const b = palettePng(false)
  const fake = Buffer.concat([b.subarray(0, b.length - 12), chunk('IDAT', Buffer.from('xx tRNS yy')), b.subarray(b.length - 12)])
  return imageHasAlpha(fake) === false
})())
const webp = (fmt, at, flag) => {
  const b = Buffer.alloc(30); b.write('RIFF', 0, 'ascii'); b.write('WEBP', 8, 'ascii')
  b.write(fmt, 12, 'ascii'); b[at] = flag; return b
}
ok('WebP VP8X alpha flag → true', imageHasAlpha(webp('VP8X', 20, 0x10)) === true)
ok('WebP VP8X 无 alpha flag → false', imageHasAlpha(webp('VP8X', 20, 0x00)) === false)
ok('WebP VP8L alpha flag → true', imageHasAlpha(webp('VP8L', 21, 0x10)) === true)
ok('非 PNG/WebP → false', imageHasAlpha(Buffer.from('GIF89a' + ' '.repeat(40))) === false)
ok('空 / null → false', imageHasAlpha(null) === false && imageHasAlpha(Buffer.alloc(0)) === false)
ok('截断 PNG → false（不越界读取）', imageHasAlpha(Buffer.from([0x89, 0x50, 0x4e, 0x47])) === false)

// ── ② 纯色底合成 argv ───────────────────────────────────────────────────
console.log('buildUpscaleFlattenArgs：合成到纯色底')
const flat = buildUpscaleFlattenArgs('in.png', 'flat.png')
ok('以 ffmpeg 开头且 -y 覆盖', flat[0] === 'ffmpeg' && flat.includes('-y'))
ok('color 源存在，可指定底色', has(flat.join(' '), 'color=c=white:s=16x16'))
ok('自定义底色生效', has(buildUpscaleFlattenArgs('in.png', 'flat.png', 'black').join(' '), 'color=c=black'))
ok('scale=rw:rh 自动对齐尺寸（issue #5：scale2ref=bg 是错的）', has(flat.join(' '), 'scale=rw:rh[b]') && !has(flat.join(' '), 'scale2ref'))
ok('overlay 把前景叠到纯色底', has(flat.join(' '), 'overlay=0:0:format=auto[v]'))
ok('输出 PNG 且目标路径在末尾', flat[flat.length - 1] === 'flat.png' && has(flat.join(' '), '-c:v png'))

// ── ③ 贴回 alpha argv ───────────────────────────────────────────────────
console.log('buildUpscaleAlphaArgs：贴回原 alpha')
const re = buildUpscaleAlphaArgs('orig.png', 'up.png', 'out.png')
const reText = re.join(' ')
ok('两个输入：放大结果 + 原图', has(reText, 'up.png') && has(reText, 'orig.png'))
ok('alphaextract 从原图取 alpha', has(reText, 'alphaextract[a0]'))
ok('scale=rw:rh 按放大结果尺寸缩放 alpha（消 scale2ref 废弃警告）', has(reText, 'scale=rw:rh:flags=neighbor[a1]') && !has(reText, 'scale2ref'))
ok('alphamerge 贴回而非相乘（无 premultiply 暗边）', has(reText, '[v][a]alphamerge[out]'))
ok('没有 colorkey / multiply 之类会改 RGB 的滤镜',
  !has(reText, 'colorkey') && !has(reText, 'multiply') && !has(reText, 'geq'))
ok('输出 PNG 且目标路径在末尾', re[re.length - 1] === 'out.png' && has(reText, '-c:v png'))

// ── ④ 集成层降级契约 ────────────────────────────────────────────────────
console.log('runUpscaleFile：降级契约（源码契约锁）')
const src = fs.readFileSync(path.join(ROOT, 'lib/index.js'), 'utf8')
const start = src.indexOf('async function runUpscaleFile(')
const end = src.indexOf('function makeUpscaleTool(', start)
if (start < 0 || end < 0) throw new Error('runUpscaleFile 定位失败')
const block = src.slice(start, end)
ok('透明检测读的是用户传入的原图', has(block, 'imageHasAlpha(await fsp.readFile(image))'))
ok('合成在 try 内，ffmpeg 缺失不会抛出中断', has(block, "try {\n    if (imageHasAlpha") && has(block, "catch (error) {\n    log('warn', `透明合成不可用"))
ok('降级时 refPath 回退原图、alphaSrc 清空', has(block, 'refPath = image; alphaSrc = null'))
ok('issue #5：合成降级标记 alphaDropped（不再静默报成功）',
  has(block, 'let alphaDropped = false') && has(block, 'alphaDropped = true')
  && has(block, 'alphaDropped: true, warning:') && has(block, 'alpha 会丢失'))
ok('VOSR2 / RealESRGAN 两条分支都改用 refPath 上传',
  (block.split('uploadReference(cfg, refPath, signal)').length - 1) === 2)
ok('贴回 alpha 在 try 内，失败只告警不覆盖', has(block, "try {\n        const tmp = `${p}.dshalpha.png`") && has(block, '贴回 alpha 失败，保留不透明结果'))
ok('临时合成文件在 finally 里清理', has(block, '} finally {\n    if (flatTmp)'))
ok('原 scale 记账与 cost 文案未改', has(block, 'cost: sc <= 2 ?'))

console.log(`结果：${pass} 通过 / ${fail} 失败`)
process.exit(fail > 0 ? 1 : 0)
