# study-buddy 五问审视（2026-12-05，只审不改）

审计时 HEAD：`5673696`（ci: 让 PR 检查真正跑测试）。工作树仅 `__pycache__` 未跟踪。
规模：`git ls-files` 341 个文件；`src` + `tests` 的 JS/JSX = **15,946 行**（大头是题库：`SEED_QUESTIONS_A/B/C` 共 7,209 行、`qbankMathGen` 1,389、`qbankEnglishGen` 1,345）；Python 仅测试/脚本 18 个文件、1,201 行。

## 0. 证据基线（可复现）

| 项 | 命令 | 结果 |
|---|---|---|
| vitest | `/tmp` 干净路径 worktree 里 `./node_modules/.bin/vitest run` | **4 files / 11 tests passed**，1.35 s |
| 本仓内 vitest | `./node_modules/.bin/vitest run` | **exit 1**：`ERR_INVALID_MODULE_SPECIFIER`（根含反斜杠，同 superagent-platform 12-05 §0） |
| 题库校验 | `node scripts/verify_qbank.mjs` | `PASS 数学选项合法且答案正确` / `ALL_OK` |
| Python 测试 | `python3 -m pytest -q` | **4 passed in 0.30 s** |
| 验收题 | `python3 eval/run_cases.py` | **20/20 passed**（全是题库/README 静态检查，无 UI 行为覆盖） |
| 构建 | `/tmp` worktree `./node_modules/.bin/vite build` | **built in 5.62 s**（real 6.43 s），`dist` 2.4 M |
| 分包 | 同上 | `index` 259.76 kB（gzip 88.65）｜`SelfTestModule` **1,351.04 kB（gzip 511.53）**｜`QuizTest` 97.28（26.55）｜`ExamQBank` 2.37 |

`npm ci` 需 2 分钟、356 个包；本仓内不能直接跑 vitest（反斜杠根），复现需 `/tmp` worktree。

## 1. 性能：能不能快 100 倍

**不能。首屏已经很小，瓶颈在「打开自测时加载 1.35 MB 题库 chunk」。**

- `index` 259.76 kB / gzip 88.65 kB，CSS 16.60 kB / gzip 3.93 kB——弱网首屏可接受，没有 100 倍空间。
- `SelfTestModule` 1,351 kB（gzip 511 kB）是全部题库（`SEED_QUESTIONS_A/B/C` 7,209 行 + 生成器），在懒加载 chunk 里，代价只在第一次进自测。
- 可行收益：**按科目拆 chunk**（A/B/C 各自 lazy），首次进自测只下载约 1/3。预期 gzip 511 → 约 170–200 kB（按行数比例外推，**未实测**）；判据=构建后 `SelfTestModule-*.js` 消失、出现 3 个按科目命名的 chunk，且 `eval/run_cases.py` 20/20 不变。

裁决：**采纳「按科目拆 chunk」**；不采纳「性能 ×100」，无瓶颈支撑。

## 2. 删掉一半代码保留功能

**不可能：可确认死代码 <1%。** 对 `src` 163 个 export 做整词引用扫描（src+tests+test，`grep -rn` 本轮执行），只有定义处出现一次的有 9 个：

| 符号 | 位置 |
|---|---|
| `milestoneSeen` | `src/lib/milestonesPresenter.js:19` |
| `HOLD_STRICT_MS` / `HOLD_EASY_MS` | `src/lib/exitGateLogic.js` |
| `pickTask` / `canReroll` | `src/lib/exitGateLogic.js` |
| `buildWeeklyReport` | `src/lib/weeklyReport.js` |
| `captureError` | `src/lib/sentry.js:9` |
| `SUBJECT_ALIAS` / `TOPIC_KEYWORDS` | `src/lib/planKnowledge.js` |

合计约 100–150 行 / 15,946 ≈ **0.6–0.9%**（`wc -l` 统计的 src 行数，本轮实测）。题库 7,209 行是内容不是代码，删掉功能就没了（题面约束第 2 条禁止）。
裁决：**不采纳「删一半」**；采纳「删 9 个死导出」作为低风险清理（判据：`grep -rn '\b符号\b'` 只剩定义处；改后 vitest 11 + eval 20/20 不变）。

## 3. 找出所有边界与漏洞

1. **迁移「部分失败」被当成功**（数据安全，静态判据，未运行时复现：需要 Supabase 后端）。`src/lib/migrateLocalToCloud.js:65-86` 每张表 `if (!error) results.x = …`，`:88 LS.set('dx_cloud_migrated_v1', true)` 无条件执行；`src/components/Login.jsx:14-16` 只汇总 `v.inserted > 0` 的表并弹「迁移完成」，失败表被静默丢弃；`Login.jsx:8` 的 flag 让用户没有第二次机会。
2. **迁移中途抛异常会重复插入**。`:88` 之前任何一行 throw（例如 `:84 new Date(w.date+'T00:00:00').toISOString()` 遇坏日期）→ 外层 catch 返回 `ok:false`，但前面表的 insert 已提交、flag 未置位 → 重试时已迁数据再插一遍。无事务、无幂等键（任务 id 在 `buildMigrationPlan:30` 重新 `uid()`，未复用本地 id）。
3. **`LS.set` 不处理配额异常**。`src/lib/_util.js:55-57` 直接 `localStorage.setItem`；专注记录累积到 5 MB 配额时抛 `QuotaExceededError`，调用方无 try → 交互直接失败且无提示。
4. **没有 ErrorBoundary**。`src/App.jsx`、`src/main.jsx` 均无 `componentDidCatch`；`sentry.js:9 captureError` 无引用 → 渲染异常=白屏，崩溃监控只 init 未 capture。
5. 已查无命中（附判据）：`innerHTML` 全仓 0 处；`milestonesPresenter.js:14,21`、`demoSeed.js:12`、`_util.js:45-49` 的 `JSON.parse` 均有 try 兜底；`daysUntil`（`_util.js:25-31`）用 `Math.round` 吸收 DST 的 23/25 小时偏差，跨日不差 1。

裁决：1、2、3、4 采纳为待办；5 记录为「已核无问题」。

## 4. 假设无限时间：重新设计会改什么

- **数据层**：本地优先 + 幂等同步。每条记录用客户端 UUID 作主键，云端 `upsert(onConflict=id)`；迁移逐表返回 `{ok, inserted, skipped, failed}`，任一表失败不置全局 flag，改为「按表置位 + 可重入」。
- **题库分层**：内容与渲染解耦，按科目/题型独立 chunk；生成器在构建期产出静态 JSON，运行时零计算。
- **错误可观测**：ErrorBoundary + `captureError` 接线 + 上报脱敏（当前 sentry 只 init 未 capture）。
- **测试补位**：eval 目前只测题库，建议加 3 条端到端（demoSeed 幂等、迁移重复执行、LS 配额降级），用 jsdom 跑在 `/tmp` 干净路径。

## 5. 顶级工程师打磨（只列有判据的差距）

1. `src/lib/migrateLocalToCloud.js:65-86` 逐表 `if (!error)` 静默吞错 → 收集 `failures[]` 返回给 UI。
2. `src/components/Login.jsx:9` 的迁移确认只报总数 → 至少给出将写入的表与条数。
3. `src/lib/_util.js:55` 的 `LS.set` 包 try/catch，配额满时降级并提示「本机存储已满」。
4. `src/main.jsx` 挂 ErrorBoundary，`componentDidCatch` 调 `captureError`。
5. 删 9 个死导出（第 2 节表），每个用 `grep` 复核后再删。
6. vitest 在本仓因反斜杠根无法启动（`ERR_INVALID_MODULE_SPECIFIER`）→ CI 固定 Linux 干净路径，README 写明本地复现用 `/tmp` worktree。

## 待办（按收益/风险排序）

1. [数据安全] 迁移幂等化：复用本地 id 作主键 + `upsert`；逐表结果上报，失败不置 flag（`migrateLocalToCloud.js:28-90`）。
2. [崩溃] `src/main.jsx` 加 ErrorBoundary + `captureError` 接线（`sentry.js:9` 目前无引用）。
3. [容量] `LS.set` 包 try/catch + 配额降级（`_util.js:55`）。
4. [性能] 题库按科目拆 chunk，首次自测 gzip 511 kB → 预期 ~170–200 kB（按 `src/data/questions/` 分块估算，未实测）。
5. [清理] 删 9 个死导出（第 2 节表）。
6. [测试] 补 3 条端到端（demoSeed 幂等、迁移重复执行、LS 配额降级）。

未测量：真机 TTI/弱网加载、Supabase 运行时行为（无后端凭据）、迁移失败的真实复现（只有静态判据）。

## 落地记录（2026-12-05 第三轮）

- 待办 1/2 已修：`src/lib/migrateLocalToCloud.js:70-165` 改为**按表记账 + 部分失败可见**——
  每张表成功后写 `dx_cloud_migration_progress_v1`（绑定 coupleId），重试只补失败的表；
  任一表 error 时 `ok:false` 且不置 `dx_cloud_migrated_v1`（旧实现 insert 返回 error 也置位）。
- 新增 `test/unit/migrateIdempotency.test.js`（2 条，vi.mock `_util.js`）：修前 `2 failed`，
  修后 `13 passed`（原 11 + 2），`vite build` 4.51 s、dist 口径不变。
- 待办 3/4/5/6 未做；`Login.jsx` 仍只展示成功表，但用户再点「迁移」已安全（幂等），
  运行时 Supabase 行为仍未测量（无凭据）。

## 落地记录（2026-12-05 第四轮，死测试复活）

- 旧 `test/migrateLocalToCloud.test.mjs` 从未执行过：裸 node 起不来（`src/lib/supabase.js:3`
  读 `import.meta.env` 直接 TypeError），且 `npm test` 与 CI 都不含它。
- 已替换为 `test/unit/migrationPlan.test.js`（vitest + vi.mock `_util.js`，7 条覆盖
  buildMigrationPlan 七组映射），`npm run test:migrate` 改指它；旧文件删除。
- 顺带修真缺陷：`v.she = '   '` 旧实现也搬（审计文档「空白文本跳过」是假契约），
  现在 trim 后为空即跳过；vitest **14 → 21 passed**，`vite build` 通过。
