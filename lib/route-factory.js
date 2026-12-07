/** 端点公共工厂；设计说明见 docs/route-registry-design-notes.md */
export function makeRouteFactory(helpers) {
  const { isLocalRequest, guardWriteRequest, readJsonBody, respondJson, log } = helpers
  return function route(spec) {
    const { path, method = 'GET', guard = false, parse = false, before, failText, onlyText, handler } = spec
    const methods = String(method).split(',').map((s) => s.trim()).filter(Boolean)
    const wrapped = async (req, res) => {
      if (!isLocalRequest(req)) { respondJson(res, { ok: false, reason: 'local requests only' }, 403); return }
      const m = String(req.method ?? '').toUpperCase()
      if (!methods.includes(m)) {
        respondJson(res, { ok: false, reason: onlyText ?? (methods.join(' / ') + ' only') }, 405)
        return
      }
      if (guard && !guardWriteRequest(req, res)) return
      try {
        if (before && (await before({ req, res })) === false) return
        const url = new URL(req.url ?? '/', 'http://127.0.0.1')
        const body = parse ? ((await readJsonBody(req)) ?? {}) : undefined
        await handler({ req, res, url, body })
      } catch (error) {
        log?.('warn', `[route ${path}] ${String(error?.message ?? error)}`)
        respondJson(res, { ok: false, reason: failText ?? '处理失败（详见插件日志）' }, 500)
      }
    }
    return { kind: 'exact', path, handler: wrapped }
  }
}
