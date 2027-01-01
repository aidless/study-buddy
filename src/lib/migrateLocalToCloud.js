// migrateLocalToCloud.js —— 本地模式 → 云端账号 一键迁移（2026-08-08 重建）
import { supabase, USE_SUPABASE, uid, LS } from './_util.js'

const PROGRESS_KEY = 'dx_cloud_migration_progress_v1'

// 迁移结果 → 用户可读的一句话。旧版失败分支只看 r.reason，
// 而按表记账的实现返回 errors[]（无 reason），结果弹「迁移失败：未知错误」。
export function migrationErrorMessage(r) {
  if (!r) return '迁移失败：未知错误'
  if (r.reason) return '迁移失败：' + r.reason
  const parts = (r.errors || []).map((e) => `${e.table}: ${e.message}`)
  return '迁移失败：' + (parts.length ? parts.join('；') : '未知错误')
}

export function hasLocalData() {
  const counts = {
    tasks: LS.get('dx_tasks', []).length,
    focus: LS.get('dx_focus', []).length,
    checkins: LS.get('dx_checkins', []).length,
    selftests: LS.get('dx_selftests', []).length,
    goals: LS.get('dx_goals', []).length,
    countdown: LS.get('dx_countdown', null) ? 1 : 0,
    words: Object.keys(LS.get('dx_word', {})).length
  }
  const total = Object.values(counts).reduce((a, b) => a + b, 0)
  return { total, ...counts }
}

export function buildMigrationPlan(local, localUser, cloudUser) {
  const plan = { tasks: [], focus: [], checkins: [], selftests: [], goals: [], countdown: null, words: [] }
  if (!localUser || !cloudUser) return plan
  const taskMap = {}
  for (const t of (local.tasks || [])) {
    if (t.coupleId !== localUser.coupleId) continue
    const id = uid()
    taskMap[t.id] = id
    plan.tasks.push({ id, title: t.title, date: t.date, time: t.time || null, done: !!t.done })
  }
  for (const f of (local.focus || [])) {
    if (f.coupleId !== localUser.coupleId) continue
    plan.focus.push({ durationSec: f.durationSec || f.duration_sec || 0, taskId: f.taskId ? (taskMap[f.taskId] || null) : null, startedAt: f.startedAt || f.started_at || new Date().toISOString(), status: f.status || 'done', note: f.note || null })
  }
  for (const c of (local.checkins || [])) {
    if (c.coupleId !== localUser.coupleId) continue
    if (plan.checkins.some((x) => x.date === c.date)) continue
    plan.checkins.push({ date: c.date, note: c.note || '' })
  }
  for (const t of (local.selftests || [])) {
    if (t.coupleId !== localUser.coupleId) continue
    plan.selftests.push({ subject: t.subject, kind: t.kind || '章节练习', name: t.name || '', total: t.total, correct: t.correct, sec: t.sec || null, at: t.at || new Date().toISOString(), topic: t.topic || null, wrongReason: t.wrongReason || null, mode: t.mode || 'manual', practice: t.practice || 0, practiceCorrect: t.practiceCorrect || 0 })
  }
  for (const g of (local.goals || [])) {
    if (g.coupleId !== localUser.coupleId) continue
    plan.goals.push({ title: g.title, dueDate: g.dueDate || null, done: !!g.done })
  }
  const cd = local.countdown
  if (cd && cd.coupleId === localUser.coupleId) plan.countdown = { targetDate: cd.targetDate, label: cd.label || '考研初试' }
  const w = local.words || {}
  for (const [d, v] of Object.entries(w)) {
    // 2026-12-05：`'   '` 也是真值，旧实现把纯空白也搬过去（审计文档写「空白跳过」是假契约）。
    const she = typeof v?.she === 'string' ? v.she.trim() : ''
    const he = typeof v?.he === 'string' ? v.he.trim() : ''
    if (she) plan.words.push({ date: d, role: 'she', text: she })
    if (he) plan.words.push({ date: d, role: 'he', text: he })
  }
  return plan
}

export async function migrateLocalToCloud(user) {
  if (!USE_SUPABASE) return { ok: false, reason: '当前不是云端模式' }
  const localUser = LS.get('dx_user', null)
  const local = {
    tasks: LS.get('dx_tasks', []), focus: LS.get('dx_focus', []), checkins: LS.get('dx_checkins', []),
    selftests: LS.get('dx_selftests', []), goals: LS.get('dx_goals', []),
    countdown: LS.get('dx_countdown', null), words: LS.get('dx_word', {})
  }
  const plan = buildMigrationPlan(local, localUser, user)

  // 2026-12-05 五问审计修复（幂等 + 部分失败可见）：
  // 1) 每张表成功后记账，重试只补没成功的表（旧实现整轮重插，task ids 每轮新生成）；
  // 2) 只有零错误才置 dx_cloud_migrated_v1（旧实现 insert 返回 error 也置位）；
  // 3) 记账绑定 coupleId，换账号不会误跳过。
  const raw = LS.get(PROGRESS_KEY, null)
  const progress = raw && raw.coupleId === user.coupleId ? (raw.tables || {}) : {}
  const saveProgress = () => LS.set(PROGRESS_KEY, { coupleId: user.coupleId, tables: progress })
  const results = {}
  const errors = []
  const skipped = []
  const run = async (key, rows, insert) => {
    if (!rows.length) return
    if (progress[key]) {
      results[key] = { inserted: 0, skipped: true }
      skipped.push(key)
      return
    }
    try {
      const { error } = await insert(rows)
      if (error) {
        errors.push({ table: key, message: error?.message || String(error) })
        return
      }
      results[key] = { inserted: rows.length }
      progress[key] = rows.length
      saveProgress()
    } catch (e) {
      errors.push({ table: key, message: e?.message || String(e) })
    }
  }

  await run('tasks', plan.tasks.map((t) => ({ couple_id: user.coupleId, owner_id: user.id, title: t.title, date: t.date, time: t.time, done: t.done })),
    (rows) => supabase.from('tasks').insert(rows))
  await run('focus_sessions', plan.focus.map((f) => ({ couple_id: user.coupleId, user_id: user.id, duration_sec: f.durationSec, task_id: f.taskId, started_at: f.startedAt, status: f.status })),
    (rows) => supabase.from('focus_sessions').insert(rows))
  await run('checkins', plan.checkins.map((c) => ({ couple_id: user.coupleId, user_id: user.id, date: c.date, note: c.note })),
    (rows) => supabase.from('checkins').insert(rows))
  await run('self_tests', plan.selftests.map((t) => ({ couple_id: user.coupleId, owner_id: user.id, subject: t.subject, kind: t.kind, name: t.name, total: t.total, correct: t.correct, sec: t.sec, at: t.at, topic: t.topic, wrong_reason: t.wrongReason, mode: t.mode, practice: t.practice, practice_correct: t.practiceCorrect })),
    (rows) => supabase.from('self_tests').insert(rows))
  await run('phase_goals', plan.goals.map((g) => ({ couple_id: user.coupleId, owner_id: user.id, title: g.title, due_date: g.dueDate, done: g.done })),
    (rows) => supabase.from('phase_goals').insert(rows))
  await run('encouragements', plan.words.map((w) => ({ couple_id: user.coupleId, from_id: user.id, from_name: user.name, to_id: user.id, message: w.text, at: new Date(w.date + 'T00:00:00').toISOString(), kind: 'word' })),
    (rows) => supabase.from('encouragements').insert(rows))

  if (plan.countdown) {
    if (progress.countdown) {
      results.countdown = { inserted: 0, skipped: true }
      skipped.push('countdown')
    } else {
      try {
        const { error } = await supabase.from('countdown').upsert({ couple_id: user.coupleId, target_date: plan.countdown.targetDate, label: plan.countdown.label }, { onConflict: 'couple_id' })
        if (error) errors.push({ table: 'countdown', message: error?.message || String(error) })
        else {
          results.countdown = { inserted: 1 }
          progress.countdown = 1
          saveProgress()
        }
      } catch (e) {
        errors.push({ table: 'countdown', message: e?.message || String(e) })
      }
    }
  }

  if (errors.length === 0) LS.set('dx_cloud_migrated_v1', true)
  return errors.length ? { ok: false, errors, results, skipped } : { ok: true, results, skipped }
}
