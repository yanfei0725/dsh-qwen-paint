/**
 * VLM（Qwen3-VL-8B-Instruct DPE v3 · 社区原版）可选下载器
 *
 * ## 数据源（唯一真相）
 *   huggingface.co/hongruijia/Qwen3_VL_8B_Instruct_DPE_v3
 *   —— 社区作者 hongruijia 的 DPE v3 原版，README 明写 "enhanced version of
 *      Qwen3-VL-8B-Instruct ... after three complete iterations"。
 *
 * ## ⚠⚠ 绝不混淆的魔改版
 *   本机另有一份 `Qwen3_VL_8B_DPE_v3-SigLIP-HD`（换 SigLIP-HD merger、带 SWAP_INFO.json，
 *   第 4 分片被改过），那是本地魔改版，**本模块永远不指向它、不下载它、不引用它的哈希**。
 *   repo 常量写死为社区原版；任何来源只要路径/哈希对不上社区原版清单，一律拒收。
 *
 * ## 铁律
 *  1. 默认不下载：`--vlm-download` 显式开启才动；`--check` 一律不联网不下载。
 *  2. 清单运行时从 HF tree API 拉，size/sha256 以服务器返回值为准，不写死文件名。
 *  3. 只进不出：只有 GET 清单 + GET 文件，绝不读取/打包/上传本机任何模型文件。
 *  4. 断点续传 + 多源轮询 + 服务器权威 size+sha256 双校验，不合格删除。
 *  5. 只下模型文件（safetensors + tokenizer/config 等小文件），不执行任何权重。
 *
 * ## 格式真相（如实告知，不伪造能力）
 *   这份是 **transformers 完整权重目录**（4 个 safetensors 分片 + tokenizer/config），
 *   不是 ComfyUI CLIPLoader 能直接吃的单文件 safetensors。下载后需自行用
 *   transformers/vLLM 加载，或转成 ComfyUI 可用的文本编码器；插件不假装能直接推理。
 */

export const VLM_REPO = 'hongruijia/Qwen3_VL_8B_Instruct_DPE_v3'
export const VLM_REPO_PAGE = `https://huggingface.co/${VLM_REPO}`
export const VLM_MODEL_ID = 'Qwen3_VL_8B_Instruct_DPE_v3'

/** 候选源，顺序即轮询顺序。huggingface 官方 API 在部分代理下 502，故 hf-mirror 优先。 */
export const VLM_SOURCES = [
  {
    id: 'hf-mirror',
    label: 'hf-mirror（镜像站）',
    apiUrl: (repo) => `https://hf-mirror.com/api/models/${repo}/tree/main?recursive=true`,
    fileUrl: (repo, p) => `https://hf-mirror.com/${repo}/resolve/main/${p}`,
  },
  {
    id: 'huggingface',
    label: 'HuggingFace（原站）',
    apiUrl: (repo) => `https://huggingface.co/api/models/${repo}/tree/main?recursive=true`,
    fileUrl: (repo, p) => `https://huggingface.co/${repo}/resolve/main/${p}`,
  },
]

/** 拒绝魔改版：任何路径含这些标记的一律不碰。 */
const FORBIDDEN = /siglip|swap_info|aligned|pyragate|sakiko/iu

const num = (v) => {
  const n = Number(v)
  return Number.isFinite(n) && n > 0 ? Math.trunc(n) : 0
}

/**
 * 解析 HF tree API。与 video-model-catalog 同口径：
 * lfs.oid_sha256 才是 LFS 文件真实 SHA256；普通 blob 的 oid 是 git 对象哈希，不能当文件哈希。
 */
export function parseVlmTree(text) {
  const arr = JSON.parse(text)
  if (!Array.isArray(arr)) throw new Error('不是 HF tree 数组')
  return arr
    .filter((f) => f && (f.type === 'file' || f.type === 'blob'))
    .map((f) => {
      const path = String(f.path ?? '')
      return {
        path,
        size: num(f.size ?? f.lfs?.size),
        sha256: /^[a-f0-9]{64}$/iu.test(String(f.lfs?.oid_sha256 ?? ''))
          ? String(f.lfs.oid_sha256).toLowerCase() : '',
      }
    })
    // 魔改版标记 + 非权重垃圾一律排除；只留模型运行必需文件
    .filter((f) => f.path !== '' && f.size > 0 && !FORBIDDEN.test(f.path))
}

/** 必需文件 = 4 个 safetensors 分片 + index + tokenizer/config 等。按路径白名单从真实清单里筛。 */
const KEEP = /\.(safetensors|json|jinja|txt|md|gitattributes)$/iu
export function vlmFiles(files) {
  return files
    .filter((f) => KEEP.test(f.path) && !f.path.includes('/'))
    .sort((a, b) => a.path.localeCompare(b.path))
}

/** 拉社区原版清单；拉不到就如实返回空，绝不拿本地记忆的文件名兜底。 */
export async function fetchVlmCatalog({ fetchText, repo = VLM_REPO, sources = VLM_SOURCES, log = () => {} }) {
  const errors = []
  for (const s of sources) {
    try {
      const text = await fetchText(s.apiUrl(repo))
      const all = parseVlmTree(text)
      const files = vlmFiles(all)
      if (files.length === 0) throw new Error('清单里没有可用文件')
      log(`  VLM 清单来源：${s.label}（${files.length} 个文件）`)
      return { files, via: s.id, errors }
    } catch (error) {
      errors.push(`${s.label}：${error?.message ?? error}`)
      log(`  ↻ ${s.label} 清单拉取失败，换下一个源`)
    }
  }
  return { files: [], via: null, errors }
}

/** 目标子目录：ComfyUI models/LLM/<模型 ID>/，扁平存放 transformers 目录结构。 */
export const VLM_TARGET_DIR = `LLM/${VLM_MODEL_ID}`

export function vlmUrls(filePath, { repo = VLM_REPO, sources = VLM_SOURCES } = {}) {
  return sources.map((s) => ({ id: s.id, label: s.label, url: s.fileUrl(repo, filePath) }))
}

/** 只认服务器权威值；没有 sha256 的小文件只比大小，并如实标记未做哈希校验。 */
export function verifyVlm({ actualSize, actualSha256, expected }) {
  if (!Number.isFinite(actualSize) || actualSize !== expected.size) {
    return { ok: false, why: `大小不符：实际 ${actualSize}，清单权威值 ${expected.size}` }
  }
  if (expected.sha256 && actualSha256 && actualSha256.toLowerCase() !== expected.sha256) {
    return { ok: false, why: 'SHA256 与官方清单不一致' }
  }
  return { ok: true, hashChecked: Boolean(expected.sha256 && actualSha256) }
}

/**
 * 「②f VLM（可选）」：默认不装，显式 --vlm-download 才下。
 * 全部依赖注入，离线可测；不抛异常阻断主安装流程。
 */
export async function runVlmStep(deps) {
  const {
    checkOnly = false,
    want = null,             // 'yes' | 'no' | null
    isTTY = false,
    ask = async () => '',
    log = () => {},
    fetchText,
    download,                // async (url, dest) => { ok }
    statSize = () => 0,
    sha256Of = async () => '',
    resolveDest = () => null, // (fileName) => absolute dest
    removeFile = () => {},
    existsLocal = () => false,
  } = deps

  if (checkOnly) {
    log(`  VLM 是**可选项**；--check 不联网、不下载。要装请加 --vlm-download。`)
    return { installed: [], skipped: true, reason: 'check-only' }
  }

  let decision = want
  if (decision === null) {
    if (!isTTY) {
      log('  VLM 默认不装（非交互）。需要时加 --vlm-download 单独跑。')
      return { installed: [], skipped: true, reason: 'non-interactive-default-no' }
    }
    const a = String(await ask('  要不要现在装 VLM（Qwen3-VL-8B DPE v3 社区原版，约 17 GB）？(y/N) ')).trim().toLowerCase()
    decision = a === 'y' || a === 'yes' ? 'yes' : 'no'
  }
  if (decision !== 'yes') {
    log('  跳过 VLM（文生图 / 视频 / 语音不受影响；以后可随时补装）。')
    return { installed: [], skipped: true, reason: 'user-declined' }
  }

  log(`\n  来源：${VLM_REPO_PAGE}`)
  log('  ⚠ 这是 transformers 完整权重目录（4 分片），不是 ComfyUI CLIPLoader 直接吃的单文件。')
  log('    只下载与校验，不执行权重；加载需自备 transformers / vLLM 或转换。')

  const catalog = await fetchVlmCatalog({ fetchText, log })
  if (catalog.files.length === 0) {
    log('  ✗ 官方清单没拉到，**不猜文件名、不假装能下**。原因：')
    for (const e of catalog.errors) log(`      · ${e}`)
    log(`    可自行从 ${VLM_REPO_PAGE} 下载后放进 models/${VLM_TARGET_DIR}/。`)
    return { installed: [], skipped: true, reason: 'catalog-unavailable' }
  }

  const missing = catalog.files.filter((f) => !existsLocal(f))
  if (missing.length === 0) {
    log(`  ✓ ${catalog.files.length} 个文件本机已齐，无需下载。`)
    return { installed: [], skipped: true, reason: 'already-present' }
  }

  const total = missing.reduce((s, f) => s + f.size, 0)
  log(`\n  需下载 ${missing.length} 个文件，共约 ${(total / 1024 ** 3).toFixed(2)} GB（大小/哈希均来自官方清单）：`)
  missing.forEach((f, i) => {
    log(`    ${String(i + 1).padStart(2)}) ${(f.size / 1024 ** 3).toFixed(2).padStart(6)} GB  ${f.path}`)
  })

  const installed = []
  let failed = 0
  for (const f of missing) {
    const dest = resolveDest(f.path)
    if (!dest) {
      log(`  ✗ ${f.path} 目标目录无法解析，跳过（避免放错地方）。`)
      failed += 1
      continue
    }
    let done = false
    for (const src of vlmUrls(f.path)) {
      log(`  ↓ ${f.path} ← ${src.label}`)
      let got
      try { got = await download(src.url, dest) } catch (error) {
        log(`    ✗ ${src.label} 失败：${error?.message ?? error}`)
        continue
      }
      if (!got?.ok) { log(`    ✗ ${src.label} 失败（续传后仍不完整），换源。`); continue }
      const verdict = verifyVlm({
        actualSize: statSize(dest), actualSha256: await sha256Of(dest), expected: f,
      })
      if (!verdict.ok) {
        log(`    ✗ 校验不过（${verdict.why}），删除，绝不使用。`)
        removeFile(dest)
        continue
      }
      log(`    ✓ 校验通过${verdict.hashChecked ? '（SHA256 与官方清单一致）' : '（仅比大小：清单未给哈希）'}`)
      installed.push(f)
      done = true
      break
    }
    if (!done) failed += 1
  }
  return {
    installed, skipped: installed.length === 0,
    reason: failed === 0 ? 'installed' : 'partial-or-failed',
    failed,
  }
}
