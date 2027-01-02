// migrateLocalToCloud 幂等/部分失败回归（2026-12-05 五问审计第 3 条）
//
// 来由（可复现）：旧实现无论 insert 成功还是返回 error，最后都执行
// `LS.set('dx_cloud_migrated_v1', true)`；且重试不记账，一张表失败后整轮重跑
// 会把已插入的表再插一遍（task ids 每次 `uid()` 重新生成）。
// 判据：同一本地数据连迁两次，第二次必须 0 次 insert；部分失败时 flag 不置位，
// 只补跑失败的表。
import { describe, it, expect, beforeEach, vi } from 'vitest'

const h = vi.hoisted(() => {
  const store = new Map()
  const calls = []
  const failOnce = new Set()
  const fake = {
    from: (table) => ({
      insert: (rows) => {
        calls.push({ table, rows })
        if (failOnce.has(table)) {
          failOnce.delete(table)
          return { error: { message: `${table} boom` } }
        }
        return { error: null }
      },
      upsert: (row) => {
        calls.push({ table, rows: [row] })
        return { error: null }
      }
    })
  }
  return {
    store,
    calls,
    failOnce,
    LS: {
      get: (k, d) => (store.has(k) ? store.get(k) : d),
      set: (k, v) => { store.set(k, v) }
    },
    supabase: fake,
    uid: () => `id-${Math.random().toString(36).slice(2, 8)}`
  }
})

vi.mock('../../src/lib/_util.js', () => ({
  USE_SUPABASE: true,
  uid: h.uid,
  LS: h.LS,
  supabase: h.supabase
}))

const { migrateLocalToCloud, migrationErrorMessage } = await import('../../src/lib/migrateLocalToCloud.js')

const user = { id: 'cloud-u', coupleId: 'cloud-c', name: '新学员' }

function seedLocal() {
  h.store.clear()
  h.store.set('dx_user', { id: 'local-u', coupleId: 'local-c', role: 'student', name: '旧学员' })
  h.store.set('dx_tasks', [{ id: 't1', coupleId: 'local-c', title: '英语阅读', date: '2026-08-06', done: true }])
  h.store.set('dx_focus', [{ id: 'f1', coupleId: 'local-c', durationSec: 1500, taskId: 't1', startedAt: '2026-08-06T12:00:00Z', status: 'done' }])
  h.store.set('dx_checkins', [{ id: 'c1', coupleId: 'local-c', date: '2026-08-06', note: '加油' }])
  h.store.set('dx_selftests', [{ id: 's1', coupleId: 'local-c', subject: '数据结构', total: 10, correct: 8, at: '2026-08-06T15:00:00Z' }])
  h.store.set('dx_goals', [{ id: 'g1', coupleId: 'local-c', title: '高数一轮', done: false }])
  h.store.set('dx_countdown', { coupleId: 'local-c', targetDate: '2026-12-19', label: '考研初试' })
  h.store.set('dx_word', { '2026-08-06': { she: '今天数学卡住了，但没放弃' } })
  h.calls.length = 0
  h.failOnce.clear()
}

describe('migrateLocalToCloud 幂等', () => {
  beforeEach(seedLocal)

  it('同一本地数据连迁两次：第二次 0 次 insert，且 flag 置位', async () => {
    const first = await migrateLocalToCloud(user)
    expect(first.ok).toBe(true)
    const afterFirst = h.calls.length
    expect(afterFirst).toBeGreaterThan(0)

    const second = await migrateLocalToCloud(user)
    expect(second.ok).toBe(true)
    expect(h.calls.length).toBe(afterFirst)
    expect(second.results.tasks).toEqual({ inserted: 0, skipped: true })
    expect(h.store.get('dx_cloud_migrated_v1')).toBe(true)
  })

  it('某张表失败：flag 不置位、ok=false；重试只补失败的表', async () => {
    h.failOnce.add('focus_sessions')
    const first = await migrateLocalToCloud(user)
    expect(first.ok).toBe(false)
    expect(first.errors.map((e) => e.table)).toContain('focus_sessions')
    expect(h.store.has('dx_cloud_migrated_v1')).toBe(false)

    const before = h.calls.filter((c) => c.table === 'tasks').length
    const retry = await migrateLocalToCloud(user)
    expect(retry.ok).toBe(true)
    const after = h.calls.filter((c) => c.table === 'tasks').length
    expect(after).toBe(before) // 已成功的表不重插
    expect(h.calls.filter((c) => c.table === 'focus_sessions').length).toBe(2)
    expect(h.store.get('dx_cloud_migrated_v1')).toBe(true)
  })

  it('失败文案必须点名失败的表（不能只说未知错误）', async () => {
    h.failOnce.add('checkins')
    const r = await migrateLocalToCloud(user)
    expect(r.ok).toBe(false)
    expect(migrationErrorMessage(r)).toContain('checkins')
    expect(migrationErrorMessage(r)).not.toContain('未知错误')
  })
})
