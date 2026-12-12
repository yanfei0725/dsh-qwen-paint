#!/usr/bin/env node
/**
 * VLM 只读探测端点回归（离线、零联网、零下载）。
 * 锁：repo 锁死社区原版 / 魔改版警示 / CLIPLoader 不可直载 / 本机围栏 / 不抛异常。
 */
import { probeVlm, vlmRouteTable, VLM_EXPECTED } from '../lib/vlm-probe.js'

let pass = 0; let fail = 0
const ok = (name, cond, extra = '') => {
  if (cond) { pass += 1; console.log(`  ✓ ${name}`) } else { fail += 1; console.log(`  ✗ ${name}${extra ? ` — ${extra}` : ''}`) }
}

console.log('① 契约常量')
ok('repo 锁社区原版', VLM_EXPECTED.length >= 5)
const empty = await probeVlm({ modelsRoot: '/no/such/dir' })
ok('repo = hongruijia 原版', empty.repo === 'hongruijia/Qwen3_VL_8B_Instruct_DPE_v3', empty.repo)
ok('目标目录 = LLM/社区原版 ID', empty.targetDir.includes('LLM/Qwen3_VL_8B_Instruct_DPE_v3'))
ok('无文件 → status missing', empty.status === 'missing', empty.status)
ok('文件计数正确', empty.files.total === VLM_EXPECTED.length && empty.files.present === 0)
ok('如实声明 ComfyUI 不可直载', empty.comfyui.directLoad === false)
ok('探测不抛异常', empty.ok === true)

console.log('② 就绪度判定（注入 statSize，零落盘）')
const ready = await probeVlm({
  modelsRoot: '/fake',
  statSize: (p) => {
    const name = p.split(/[\\/]/u).pop()
    const hit = VLM_EXPECTED.find((f) => f.path === name)
    return hit ? hit.size : 0
  },
  fileExists: (p) => VLM_EXPECTED.some((f) => f.path === p.split(/[\\/]/u).pop()),
})
ok('全部大小一致 → status ready', ready.status === 'ready', ready.status)
ok('present/sizeOk 全满', ready.files.present === ready.files.total && ready.files.sizeOk === ready.files.total)

const partial = await probeVlm({ modelsRoot: '/fake', statSize: () => 1, fileExists: () => true })
ok('大小不符 → status partial', partial.status === 'partial', partial.status)

console.log('③ 魔改版警示（不读内容、只看目录名）')
ok('无魔改版时 warning 为空', empty.warning === '' && empty.modifiedDetected.length === 0)

console.log('④ 路由表 / 本机围栏')
const routes = vlmRouteTable({
  respondJson: () => {}, isLocalRequest: () => false, log: () => {},
})
ok('注册 1 条路由', routes.length === 1)
ok('路径 = /api/qwen-paint/vlm', routes[0].path === '/api/qwen-paint/vlm')
ok('方法 = GET', routes[0].method === 'GET')
let code = null; let body = null
const respond = (_res, b, c) => { body = b; code = c }
const r2 = vlmRouteTable({ respondJson: respond, isLocalRequest: () => false, log: () => {} })
await r2[0].handler({ url: '/api/qwen-paint/vlm' }, {})
ok('非本机请求 → 403', code === 403 && body.ok === false, String(code))
code = null; body = null
const r3 = vlmRouteTable({ respondJson: respond, isLocalRequest: () => true, log: () => {}, modelsRoot: '/no/such' })
await r3[0].handler({ url: '/api/qwen-paint/vlm' }, {})
ok('本机请求 → 200 + 事实报告', code === 200 && body.ok === true && body.status === 'missing', `${code} ${body?.status}`)

console.log(`\n${pass} 通过 / ${fail} 失败`)
if (fail > 0) process.exit(1)
