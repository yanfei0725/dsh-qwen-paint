# config-endpoints 设计说明

### 原 lib/config-endpoints.js L1-22

```js
/**
 * lib/config-endpoints.js —— 运维/配置类端点：档位清单、恢复默认、缓存摘要。
 *
 *   GET  /api/qwen-paint/config/options       当前档位 + 所有可选档位（含代价）
 *   POST /api/qwen-paint/preferences/reset    G34 一键恢复默认（清偏好覆盖项）
 *   GET  /api/qwen-paint/cache-report?prompt_id=   B9 上一轮的缓存命中与耗时
 *
 * ★★ B7 / B8 为什么**只有只读**、没有 `POST /config/apply`：
 *     本插件的 cfg 来自 DSH 宿主注入，**没有任何持久化写入通道**。
 *     如果提供一个写入端点，用户点一下看到"已保存"，重启后却回到原样 ——
 *     那是彻头彻尾的假功能。所以这里只如实告诉用户「当前是哪档、每档什么代价、
 *     该去 DSH 的插件设置里改哪个键」。
 *
 * G34 则是真能做的：`.qwen-paint-preferences.json` 是磁盘上的真实文件，
 * 清掉它就等于回到代码内置默认值。★ 改名成 .bak 而不是真删 ——
 * 「调坏了想回去」和「手滑点错了」是同一枚硬币的两面。
 *
 * 端点样板已收敛到 lib/route-factory.js（优化接力节点②，2026-11-19）：本机门 /
 * 方法门（只读路由收 GET+HEAD、文案钉回 'GET only'）/ 写守卫 / catch 收口全部由
 * 工厂收口；本文件全部路由零 body 解析（GET 只读 + G34 不读体），preferences/reset
 * 的 outputDir 配置门保持原顺序（守卫之后、一切 IO 之前）。
 */
```
