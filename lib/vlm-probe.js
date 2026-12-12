/**
 * VLM 只读探测端点：GET /api/qwen-paint/vlm
 * 只回事实、不下载、不执行权重、不上传。三层：社区原版就绪度 / 本机魔改版警示 / CLIPLoader 不可直载。
 * repo 锁死 hongruijia/Qwen3_VL_8B_Instruct_DPE_v3，绝不指向本地 SigLIP-HD 魔改版。
 */
import fs from 'node:fs'
import path from 'node:path'
// 权威常量来自社区原版（不放 scripts 依赖，避免运行时依赖安装脚本目录）
const VLM_REPO='hongruijia/Qwen3_VL_8B_Instruct_DPE_v3'
const VLM_REPO_PAGE='https://huggingface.co/'+VLM_REPO
const VLM_MODEL_ID='Qwen3_VL_8B_Instruct_DPE_v3'
const VLM_TARGET_DIR='LLM/'+VLM_MODEL_ID

/** 期望文件清单（社区原版权威值，来自 HF tree API；只用于已下载文件的只读校验）。 */
export const VLM_EXPECTED = Object.freeze([
  { path: 'model-00001-of-00004.safetensors', size: 4902275920 },
  { path: 'model-00002-of-00004.safetensors', size: 4915962464 },
  { path: 'model-00003-of-00004.safetensors', size: 4999831016 },
  { path: 'model-00004-of-00004.safetensors', size: 2716269992 },
  { path: 'tokenizer.json', size: 11422654 },
])

const FORBIDDEN = /siglip|swap_info|aligned|pyragate|sakiko/iu

/**
 * 只读探测。
 * @param {{ modelsRoot:string, statSize?:(p)=>number, sha256Of?:(p)=>Promise<string>, verifyHash?:boolean }} deps
 */
export async function probeVlm(deps = {}) {
  const {
    modelsRoot = '',
    statSize = (p) => (fs.existsSync(p) ? fs.statSync(p).size : 0),
    fileExists = (p) => fs.existsSync(p),
  } = deps
  const dir = path.join(modelsRoot, VLM_TARGET_DIR)
  const files = []
  let present = 0; let sizeOk = 0; let hashOk = 0
  for (const e of VLM_EXPECTED) {
    const p = path.join(dir, e.path)
    const actualSize = statSize(p)
    const exists = fileExists(p)
    const sizeMatch = exists && actualSize === e.size
    if (exists) present += 1
    if (sizeMatch) sizeOk += 1
    files.push({
      name: e.path, size: e.size, present: exists, sizeOk: sizeMatch,
    })
  }
  const complete = sizeOk === VLM_EXPECTED.length

  const modified = []
  try {
    if (fs.existsSync(modelsRoot)) {
      for (const name of fs.readdirSync(path.join(modelsRoot, 'LLM'), { withFileTypes: true })) {
        if (FORBIDDEN.test(name.name)) modified.push(name.name)
      }
    }
  } catch {}

  return {
    ok: true,
    repo: VLM_REPO,
    repoPage: VLM_REPO_PAGE,
    modelId: VLM_MODEL_ID,
    targetDir: `models/${VLM_TARGET_DIR}`,
    status: complete ? 'ready' : (present > 0 ? 'partial' : 'missing'),
    files: { total: VLM_EXPECTED.length, present, sizeOk },
    sizeBytes: VLM_EXPECTED.reduce((s, f) => s + f.size, 0),
    files_detail: files,
    modifiedDetected: modified,
    warning: modified.length > 0 ? '本机有魔改版 VLM（SigLIP-HD 等）：本包只管社区原版，勿混用。' : '',
    comfyui: {
      directLoad: false,
      reason: 'transformers 完整目录（4 分片），不是 CLIPLoader 可直吃的单文件 safetensors。',
      hint: '用 transformers / vLLM 加载，或转成 ComfyUI 文本编码器放 models/text_encoders。',
    },
    installHint: complete
      ? '已就绪。加载方式见仓库页。'
      : `缺文件。跑 node scripts/setup.mjs --vlm-download 装（默认不下载）。`,
  }
}

/** routeTable 工厂，供 lib/index.js 一行注册。 */
export function vlmRouteTable(deps = {}) {
  const { respondJson, isLocalRequest, log, modelsRoot, statSize } = deps
  return [{
    path: '/api/qwen-paint/vlm',
    method: 'GET',
    handler: async (req, res) => {
      if (typeof isLocalRequest === 'function' && !isLocalRequest(req)) {
        respondJson(res, { ok: false, reason: 'local requests only' }, 403)
        return
      }
      try {
        const url = new URL(req?.url ?? '/', 'http://localhost')
        const report = await probeVlm({ modelsRoot, statSize })
        respondJson(res, report, 200)
      } catch (error) {
        log?.('warn', 'VLM 探测端点异常：' + (error?.message ?? error))
        respondJson(res, { ok: false, reason: 'VLM 探测暂不可用（详见插件日志）' }, 500)
      }
    },
  }]
}
