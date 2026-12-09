#!/usr/bin/env node
/**
 * upscale 外部命令调用约定回归（issue #7）。
 *
 * 血泪背景：1.2.9 修好了滤镜链，却把 `buildXxxArgs()` 返回的**整条 argv**
 * 塞给 `execFileAsync('ffmpeg', argv)` —— 实际命令变成 `ffmpeg ffmpeg ...`，
 * 第二个 ffmpeg 被当成输出文件名，flatten 必失败 → 静默降级回不透明放大。
 * 当时的真机测试没抓到，因为测试自己写了 `spawnSync(argv[0], argv.slice(1))`：
 * **测试的调用约定 ≠ 生产代码的调用约定**，错位被完美掩盖。
 *
 * 所以这里锁三件事：
 *  ① argv 契约：build*Args 首元素即可执行名（文档化，别再猜）；
 *  ② runArgv 是唯一入口：假 exec 记录真实传参，断言 cmd / args / timeout 都对；
 *  ③ 静态护栏：lib/index.js 不许再出现 `execFileAsync('ffmpeg', build...` 与
 *     传给 execFile 的 `timeoutMs`（无效键，等于没有超时）。
 * 真机段（ffmpeg 可用时）直接用生产同款 runArgv 跑一遍，缺 ffmpeg 明确 SKIP。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import { execFile, spawnSync } from 'node:child_process'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'
import { buildUpscaleFlattenArgs, buildUpscaleAlphaArgs, runArgv } from '../lib/media-fx.js'

const execFileAsync = promisify(execFile)
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
let pass = 0; let fail = 0
const ok = (name, cond, extra = '') => {
  if (cond) { pass += 1; console.log(`  ✓ ${name}`) } else { fail += 1; console.log(`  ✗ ${name}${extra ? ` — ${extra}` : ''}`) }
}

// ── ① argv 契约 ────────────────────────────────────────────────────────
console.log('① argv 契约：首元素是可执行名')
const flat = buildUpscaleFlattenArgs('in.png', 'flat.png')
const alpha = buildUpscaleAlphaArgs('orig.png', 'up.png', 'out.png')
ok('flatten argv[0] === "ffmpeg"', flat[0] === 'ffmpeg', String(flat[0]))
ok('alpha argv[0] === "ffmpeg"', alpha[0] === 'ffmpeg', String(alpha[0]))
ok('flatten argv 里只有一个 "ffmpeg"（其余元素不是可执行名）',
  flat.filter((x) => x === 'ffmpeg').length === 1)
ok('alpha argv 里只有一个 "ffmpeg"', alpha.filter((x) => x === 'ffmpeg').length === 1)
ok('flatten argv[1] 是选项而不是文件名', String(flat[1]).startsWith('-'), String(flat[1]))

// ── ② runArgv：真实传参形状 ─────────────────────────────────────────────
console.log('② runArgv：拆开传 + timeout 映射')
const calls = []
const fakeExec = async (cmd, args, opts) => { calls.push({ cmd, args, opts }); return { stdout: '', stderr: '' } }

await runArgv(fakeExec, flat, 120000)
const c1 = calls[0] ?? {}
ok('execFile 的 cmd 是 ffmpeg（不是整条 argv）', c1.cmd === 'ffmpeg', String(c1.cmd))
ok('args 首元素是 -hide_banner（没有重复可执行名）', c1.args?.[0] === '-hide_banner', String(c1.args?.[0]))
ok('args 中不出现 ffmpeg 字面量（重复可执行名已消失）', !(c1.args ?? []).includes('ffmpeg'))
ok('args 长度 == argv 长度 - 1', c1.args?.length === flat.length - 1, `${c1.args?.length} vs ${flat.length - 1}`)
ok('opts.timeout 生效（120000）', c1.opts?.timeout === 120000, String(c1.opts?.timeout))
ok('不再传无效键 opts.timeoutMs', c1.opts?.timeoutMs === undefined, String(c1.opts?.timeoutMs))
ok('给了 maxBuffer（长日志不炸）', Number(c1.opts?.maxBuffer) >= 1024 * 1024, String(c1.opts?.maxBuffer))

await runArgv(fakeExec, alpha, 180000)
ok('alpha 调用 cmd 也是 ffmpeg', calls[1]?.cmd === 'ffmpeg')
ok('alpha 调用 timeout 独立生效（180000）', calls[1]?.opts?.timeout === 180000, String(calls[1]?.opts?.timeout))

// 反证：1.2.9 的错法在假 exec 下长什么样 —— 证明本测试确实有牙齿
const wrongCalls = []
await (async (cmd, argv, opts) => { wrongCalls.push({ cmd, argv, opts }) })('ffmpeg', flat, { timeoutMs: 120000 })
ok('★ 反证：错法会让 args[0] 仍是 "ffmpeg"（本测试能识别这种退化）', wrongCalls[0].argv[0] === 'ffmpeg')
ok('★ 反证：错法的 timeoutMs 是无效键（等于没有超时）', wrongCalls[0].opts.timeout === undefined)

// ── ③ 静态护栏：生产代码不许回到错法 ────────────────────────────────────
console.log('③ 静态护栏：lib/index.js 调用点')
const idx = fs.readFileSync(path.join(ROOT, 'lib/index.js'), 'utf8')
ok('不存在 execFileAsync("ffmpeg", build...（重复可执行名）',
  !/execFileAsync\(\s*['"]ffmpeg['"]\s*,\s*build/u.test(idx))
ok('两处 upscale 调用都走 runArgv',
  (idx.match(/runArgv\(execFileAsync,\s*buildUpscale/g) ?? []).length === 2,
  String((idx.match(/runArgv\(execFileAsync,\s*buildUpscale/g) ?? []).length))
ok('index.js 里没有把 timeoutMs 传给 execFile',
  !/execFileAsync\([^)]*timeoutMs/u.test(idx))
const fx = fs.readFileSync(path.join(ROOT, 'lib/media-fx.js'), 'utf8')
ok('media-fx 导出 runArgv', /export function runArgv/u.test(fx))
ok('runArgv 内部按 argv[0] / argv.slice(1) 拆分',
  /argv\[0\]/.test(fx) && /argv\.slice\(1\)/u.test(fx))

// ── ④ 真机：用生产同款 runArgv 跑一遍 ──────────────────────────────────
const hasFfmpeg = spawnSync('ffmpeg', ['-version'], { stdio: 'ignore' }).status === 0
if (!hasFfmpeg) {
  console.log('SKIP  ffmpeg 不可用，真机段跳过')
} else {
  console.log('④ 真机：runArgv 跑 flatten（生产同款调用）')
  const T = new Int32Array(256)
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1); T[n] = c }
  const crc32 = (b) => { let c = -1; for (const x of b) c = T[(c ^ x) & 255] ^ (c >>> 8); return (c ^ -1) >>> 0 }
  const chunk = (t, d) => { const l = Buffer.alloc(4); l.writeUInt32BE(d.length); const tt = Buffer.from(t, 'ascii'); const c = Buffer.alloc(4); c.writeUInt32BE(crc32(Buffer.concat([tt, d]))); return Buffer.concat([l, tt, d, c]) }
  const W = 16; const H = 16
  const ih = Buffer.alloc(13); ih.writeUInt32BE(W, 0); ih.writeUInt32BE(H, 4); ih[8] = 8; ih[9] = 6
  const rows = Buffer.alloc(H * (1 + W * 4))
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const p = y * (1 + W * 4) + 1 + x * 4
    const inner = x >= 4 && x < 12 && y >= 4 && y < 12
    rows[p] = 200; rows[p + 1] = 30; rows[p + 2] = 30; rows[p + 3] = inner ? 255 : 0
  }
  const src = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-argv-')), 't.png')
  fs.writeFileSync(src, Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ih),
    chunk('IDAT', zlib.deflateSync(rows)), chunk('IEND', Buffer.alloc(0)),
  ]))
  const dst = path.join(path.dirname(src), 'flat.png')
  let ran = null
  try {
    await runArgv(execFileAsync, buildUpscaleFlattenArgs(src, dst), 60000)
    ran = 'ok'
  } catch (error) {
    ran = String(error?.message ?? error)
  }
  ok('runArgv + 真 ffmpeg：flatten 成功（错法在这里必失败）', ran === 'ok', String(ran).slice(0, 160))
  ok('产物存在且非空', fs.existsSync(dst) && fs.statSync(dst).size > 100)
  ok('产物尺寸与原图一致', fs.existsSync(dst) && (() => {
    const b = fs.readFileSync(dst)
    return b.readUInt32BE(16) === W && b.readUInt32BE(20) === H
  })())
}

console.log(`\n${pass} 通过 / ${fail} 失败`)
if (fail > 0) process.exit(1)
