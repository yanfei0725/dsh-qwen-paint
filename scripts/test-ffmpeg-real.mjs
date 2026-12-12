#!/usr/bin/env node
/**
 * ffmpeg 滤镜链真机回归（issue #5 / #6）：不再只验 argv 长相，真跑 ffmpeg。
 *  ① flatten：透明 PNG → 合成白底，exit=0 且产物 rgba（issue #5 的 scale2ref=bg 必失败）
 *  ② 贴回 alpha：产物仍 rgba，不带欺诈性不透明结果
 *  ③ cutout 带 mask：exit=0、产物 rgba、尺寸不变（issue #6 的 alphamerge=inputs=2 必失败）
 *  ④ 无 mask 的 cutout 分支保持不变
 * ffmpeg / ffprobe 不可用时打印 SKIP，不误报失败。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import { spawnSync } from 'node:child_process'
import { buildUpscaleFlattenArgs, buildUpscaleAlphaArgs, buildCutoutArgs, runArgv } from '../lib/media-fx.js'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const which = (name) => {
  const r = spawnSync(process.platform === 'win32' ? 'where' : 'which', [name], { encoding: 'utf8' })
  return r.status === 0 && r.stdout.trim().length > 0
}
if (!which('ffmpeg') || !which('ffprobe')) {
  console.log('SKIP  ffmpeg/ffprobe 不可用，真机链跳过')
  process.exit(0)
}

let pass = 0; let fail = 0
const ok = (name, cond, extra = '') => {
  if (cond) { pass += 1; console.log(`  ✓ ${name}`) } else { fail += 1; console.log(`  ✗ ${name}${extra ? ` — ${extra}` : ''}`) }
}
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-ffreal-'))
// ★ 走生产同款 runArgv：不再在测试里复刻 argv 拆分（issue #7 的翻车根因）
const execAsync = promisify(execFile)
const run = async (argv) => {
  try { await runArgv(execAsync, argv, 120000); return { status: 0, stderr: '' } }
  catch (e) { return { status: e?.code ?? -1, stderr: String(e?.stderr ?? e?.message ?? e) } }
}
const pixfmt = (f) => spawnSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=pix_fmt', '-of', 'default=nw=1:nk=1', f], { encoding: 'utf8' }).stdout.trim()
const dims = (f) => spawnSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=width,height', '-of', 'csv=p=0:s=x', f], { encoding: 'utf8' }).stdout.trim()

// 手写 RGBA PNG：中心不透明、四角透明
const T = new Int32Array(256)
for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1); T[n] = c }
const crc32 = (b) => { let c = -1; for (const x of b) c = T[(c ^ x) & 255] ^ (c >>> 8); return (c ^ -1) >>> 0 }
const chunk = (t, d) => { const l = Buffer.alloc(4); l.writeUInt32BE(d.length); const tt = Buffer.from(t, 'ascii'); const c = Buffer.alloc(4); c.writeUInt32BE(crc32(Buffer.concat([tt, d]))); return Buffer.concat([l, tt, d, c]) }
function pngRGBA(w, h, pix) {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])
  const ih = Buffer.alloc(13); ih.writeUInt32BE(w, 0); ih.writeUInt32BE(h, 4); ih[8] = 8; ih[9] = 6
  const rows = Buffer.alloc(h * (1 + w * 4))
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const p = y * (1 + w * 4) + 1 + x * 4; const [r, g, b, a] = pix(x, y); rows[p] = r; rows[p + 1] = g; rows[p + 2] = b; rows[p + 3] = a }
  return Buffer.concat([sig, chunk('IHDR', ih), chunk('IDAT', zlib.deflateSync(rows)), chunk('IEND', Buffer.alloc(0))])
}

const W = 64; const H = 48
const trans = path.join(TMP, 'trans.png')
fs.writeFileSync(trans, pngRGBA(W, H, (x, y) => (x >= 16 && x < 48 && y >= 12 && y < 36) ? [220, 40, 40, 255] : [220, 40, 40, 0]))
const mask = path.join(TMP, 'mask.png')
fs.writeFileSync(mask, pngRGBA(W, H, (x, y) => x < 32 ? [255, 255, 255, 255] : [0, 0, 0, 255]))

console.log('① flatten 合成底（真跑 ffmpeg）')
const flat = path.join(TMP, 'flat.png')
const rFlat = await run(buildUpscaleFlattenArgs(trans, flat))
ok('flatten exit=0', rFlat.status === 0, rFlat.stderr.slice(-200))
ok('flatten 产物存在且非空', fs.existsSync(flat) && fs.statSync(flat).size > 100)
ok('flatten 产物 rgba（不透明白底）', pixfmt(flat) === 'rgba', pixfmt(flat))
ok('flatten 尺寸与原图一致', dims(flat) === `${W}x${H}`, dims(flat))
ok('flatten 滤镜链不含废弃 scale2ref', !buildUpscaleFlattenArgs(trans, flat).join(' ').includes('scale2ref'))

console.log('② 贴回 alpha（真跑 ffmpeg）')
const re = path.join(TMP, 'reattach.png')
const rRe = await run(buildUpscaleAlphaArgs(trans, flat, re))
ok('贴回 alpha exit=0', rRe.status === 0, rRe.stderr.slice(-200))
ok('贴回产物 rgba', pixfmt(re) === 'rgba', pixfmt(re))
ok('贴回尺寸一致', dims(re) === `${W}x${H}`, dims(re))
ok('贴回滤镜链不含废弃 scale2ref', !buildUpscaleAlphaArgs(trans, flat, re).join(' ').includes('scale2ref'))

console.log('③ cutout 带 mask（真跑 ffmpeg，issue #6）')
const cut = path.join(TMP, 'cut.png')
const rCut = await run(buildCutoutArgs(trans, cut, { mask, key_color: 'red', similarity: 0.2, blend: 0.05, codec: 'png' }))
ok('cutout 带 mask exit=0', rCut.status === 0, rCut.stderr.slice(-200))
ok('cutout 产物存在且非空', fs.existsSync(cut) && fs.statSync(cut).size > 100)
ok('cutout 产物 rgba', pixfmt(cut) === 'rgba', pixfmt(cut))
ok('cutout 用 -filter_complex 而非 -vf（第二路输入）',
  buildCutoutArgs(trans, cut, { mask }).includes('-filter_complex') && !buildCutoutArgs(trans, cut, { mask }).includes('-vf'))
ok('cutout 不再有 alphamerge=inputs', !buildCutoutArgs(trans, cut, { mask }).join(' ').includes('inputs='))

console.log('④ cutout 无 mask 分支不变')
const cutNo = path.join(TMP, 'cut-no.png')
const rNo = await run(buildCutoutArgs(trans, cutNo, { key_color: 'red', codec: 'png' }))
ok('无 mask exit=0', rNo.status === 0, rNo.stderr.slice(-200))
ok('无 mask 用 -vf 单路链', buildCutoutArgs(trans, cutNo).includes('-vf') && !buildCutoutArgs(trans, cutNo).includes('-filter_complex'))

try { fs.rmSync(TMP, { recursive: true, force: true }) } catch {}
console.log(`结果：${pass} 通过 / ${fail} 失败`)
process.exit(fail > 0 ? 1 : 0)
