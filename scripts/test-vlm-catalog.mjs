#!/usr/bin/env node
/**
 * VLM 社区原版下载器回归（离线、零联网、零落盘、零下载）。
 *
 * 核心护栏：
 *  ① repo 常量锁死社区原版，魔改版（siglip/swap_info/aligned/pyragate/sakiko）永不进入清单；
 *  ② 清单来自运行时 HF tree API，size/sha256 以服务器为准，不写死文件名；
 *  ③ 默认不下载 / --check 不联网；非交互不替用户决定；显式 yes 才下；
 *  ④ 服务器权威 size+sha256 双校验，不合格删除；多源轮询；断点续传由注入的 download 完成；
 *  ⑤ 只进不出：本模块没有任何上传/POST 路径（静态扫描）。
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  VLM_REPO, VLM_REPO_PAGE, VLM_TARGET_DIR, VLM_SOURCES,
  parseVlmTree, vlmFiles, fetchVlmCatalog, vlmUrls, verifyVlm, runVlmStep,
} from './vlm-catalog.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
let pass = 0; let fail = 0
const ok = (name, cond, extra = '') => {
  if (cond) { pass += 1; console.log(`  ✓ ${name}`) } else { fail += 1; console.log(`  ✗ ${name}${extra ? ` — ${extra}` : ''}`) }
}

// ① repo 常量锁死社区原版
console.log('① repo 锁死社区原版')
ok('repo === hongruijia/Qwen3_VL_8B_Instruct_DPE_v3', VLM_REPO === 'hongruijia/Qwen3_VL_8B_Instruct_DPE_v3', VLM_REPO)
ok('页面指向社区原版仓库', VLM_REPO_PAGE.includes(VLM_REPO))
ok('目标目录含社区原版模型 ID', VLM_TARGET_DIR.includes('Qwen3_VL_8B_Instruct_DPE_v3'))
ok('目标目录在 ComfyUI models/LLM 下', VLM_TARGET_DIR.startsWith('LLM/'))
ok('源至少一个 hf-mirror + huggingface', VLM_SOURCES.some((s) => s.id === 'hf-mirror') && VLM_SOURCES.some((s) => s.id === 'huggingface'))
ok('源 URL 只指向社区原版 repo', VLM_SOURCES.every((s) => s.fileUrl(VLM_REPO, 'config.json').includes(VLM_REPO)))

// ② 清单解析：服务器权威 + 魔改版拒收
console.log('② 清单解析与魔改版拒收')
const SHA = '91f0faa54a1d63f9a289ff7567812527916ebe2f0bfef7fbb8910e595312adf2'
const TREE = JSON.stringify([
  { type: 'file', path: 'model-00004-of-00004.safetensors', size: 2716269992, lfs: { oid_sha256: SHA } },
  { type: 'file', path: 'config.json', size: 1521 },
  { type: 'file', path: 'README.md', size: 2627 },
  { type: 'file', path: 'Qwen3_VL_8B_DPE_v3-SigLIP-HD/model-00004.safetensors', size: 2716270024, lfs: { oid_sha256: 'a'.repeat(64) } },
  { type: 'file', path: 'SWAP_INFO.json', size: 50953 },
  { type: 'file', path: 'PyraGate-VLM-Project-Sakiko/config.json', size: 999 },
])
const parsed = parseVlmTree(TREE)
ok('解析出 3 个合法文件', parsed.length === 3, String(parsed.length))
ok('safetensors 的 sha256 取自 lfs.oid_sha256', parsed[0].sha256 === SHA)
ok('普通文件 sha256 为空（不把 git blob oid 当文件哈希）', parsed[1].sha256 === '')
ok('★ 魔改版 SigLIP-HD 被拒收', !parsed.some((f) => f.path.includes('SigLIP')))
ok('★ SWAP_INFO.json 被拒收', !parsed.some((f) => f.path.includes('SWAP_INFO')))
ok('★ 魔改版 Sakiko 被拒收', !parsed.some((f) => f.path.includes('Sakiko')))
const files = vlmFiles(parsed)
ok('vlmFiles 只留顶层文件', files.every((f) => !f.path.includes('/')))
ok('vlmFiles 按路径排序', files.map((f) => f.path).join(',') === [...files].map((f) => f.path).sort((a, b) => a.localeCompare(b)).join(','), files.map((f) => f.path).join(','))
ok('非数组 JSON 抛错', (() => { try { parseVlmTree('{"x":1}'); return false } catch { return true } })())

// ③ 多源清单拉取
console.log('③ 多源清单拉取')
const fetched = await fetchVlmCatalog({ fetchText: async (u) => {
  if (u.includes('hf-mirror')) throw new Error('模拟镜像 502')
  return TREE
}, log: () => {} })
ok('第一源失败后换第二源成功', fetched.via === 'huggingface', String(fetched.via))
ok('换源时记录了失败原因', fetched.errors.length === 1 && fetched.errors[0].includes('502'))
const allFail = await fetchVlmCatalog({ fetchText: async () => { throw new Error('全部失败') }, log: () => {} })
ok('全失败返回空清单（不兜底造假）', allFail.files.length === 0 && allFail.via === null)
ok('下载 URL 指向 repo 与文件路径', vlmUrls('config.json')[0].url.endsWith(`/${VLM_REPO}/resolve/main/config.json`))

// ④ 权威校验
console.log('④ 服务器权威 size+sha256 校验')
const exp = { size: 2716269992, sha256: SHA }
ok('大小+哈希都对 → ok', verifyVlm({ actualSize: exp.size, actualSha256: SHA, expected: exp }).ok === true)
ok('哈希一致标记已校验', verifyVlm({ actualSize: exp.size, actualSha256: SHA, expected: exp }).hashChecked === true)
ok('大小不符 → 失败', verifyVlm({ actualSize: 1, actualSha256: SHA, expected: exp }).ok === false)
ok('哈希不符 → 失败', verifyVlm({ actualSize: exp.size, actualSha256: 'b'.repeat(64), expected: exp }).ok === false)
const noHash = { size: 1521, sha256: '' }
ok('清单无哈希时只比大小，如实标记未校验', (() => {
  const v = verifyVlm({ actualSize: 1521, actualSha256: 'x', expected: noHash })
  return v.ok === true && v.hashChecked === false
})())

// ⑤ 交互契约：默认不装 / check 不联网 / 显式 yes 才下
console.log('⑤ opt-in 交互契约')
const base = {
  fetchText: async () => TREE,
  download: async () => ({ ok: true }),
  statSize: () => 2716269992,
  sha256Of: async () => SHA,
  resolveDest: (p) => path.join(ROOT, 'tmp-vlm-test', path.basename(p)),
  removeFile: () => {},
  existsLocal: () => false,
  log: () => {},
}
const check = await runVlmStep({ ...base, checkOnly: true, want: 'yes' })
ok('--check 即使 want=yes 也跳过', check.skipped === true && check.reason === 'check-only')
const nonTty = await runVlmStep({ ...base, want: null, isTTY: false })
ok('非交互默认不装', nonTty.skipped === true && nonTty.reason === 'non-interactive-default-no')
const declined = await runVlmStep({ ...base, want: 'no', isTTY: true, ask: async () => 'y' })
ok('明确 no 时不下载（ask 不被调用）', declined.skipped === true && declined.reason === 'user-declined')
const already = await runVlmStep({ ...base, want: 'yes', existsLocal: () => true })
ok('本机已齐时不重复下载', already.skipped === true && already.reason === 'already-present')
const catFail = await runVlmStep({ ...base, want: 'yes', fetchText: async () => { throw new Error('x') } })
ok('清单拉不到时如实失败、不猜文件名', catFail.skipped === true && catFail.reason === 'catalog-unavailable')

// 显式 yes + 一个源失败换源 + 一个文件校验失败删除
const logs = []
const removed = []
const res = await runVlmStep({
  ...base,
  want: 'yes',
  log: (s) => logs.push(s),
  fetchText: async (u) => TREE,
  download: async (url) => {
    if (url.includes('hf-mirror')) throw new Error('模拟镜像失败')
    return { ok: true }
  },
  existsLocal: (f) => f.path === 'README.md', // 只下 2 个
  statSize: (p) => p.includes('config') ? 1 : 2716269992, // config 大小不符
  sha256Of: async () => SHA,
  removeFile: (p) => removed.push(p),
})
ok('★ 换源成功下载了 safetensors', res.installed.some((f) => f.path.includes('safetensors')), JSON.stringify(res.installed.map((f) => f.path)))
ok('★ 校验不过的文件被删除（拒绝将就）', removed.length >= 1 && removed.some((p) => p.includes('config')), JSON.stringify(removed))
ok('部分失败如实标记', res.reason === 'partial-or-failed', res.reason)
ok('换源有日志', logs.some((s) => s.includes('hf-mirror') && s.includes('失败')))

// ⑥ 只进不出：静态扫模块源码无上传/POST/PUT
console.log('⑥ 只进不出静态护栏')
const src = fs.readFileSync(path.join(ROOT, 'scripts/vlm-catalog.mjs'), 'utf8')
ok('无 fetch POST', !/method\s*:\s*['"]POST['"]/iu.test(src))
ok('无 PUT / multipart', !/multipart|method\s*:\s*['"]PUT['"]/iu.test(src))
ok('无上传本机模型路径的逻辑', !/upload|FormData|createReadStream/iu.test(src))

console.log(`\n${pass} 通过 / ${fail} 失败`)
if (fail > 0) process.exit(1)
