// buildMigrationPlan 纯函数回归（2026-12-05 复活死测试：旧 test/migrateLocalToCloud.test.mjs
// 用裸 node 跑、依赖 import.meta.env，从未被执行过——npm test 不含它、CI 也不含）。
//
// 覆盖 7 组：任务过滤与字段映射 / 专注的 task 映射与状态 / 打卡同日去重 /
// 自测字段 / 阶段目标 / 倒计时 / 今日一句话（空文本跳过）。
// 注意：plan 行是「本地 schema」，落库字段映射在 migrateLocalToCloud 里做——
// 旧测试断言 plan.tasks[0].couple_id 是过时契约，这里按真实实现钉。
import { describe, it, expect, vi } from 'vitest'

const h = vi.hoisted(() => {
  let seq = 0
  return {
    LS: { get: () => null, set: () => {} },
    supabase: { from: () => ({ insert: () => ({ error: null }) }) },
    uid: () => `new-id-${++seq}`,
    reset: () => { seq = 0 }
  }
})

vi.mock('../../src/lib/_util.js', () => ({
  USE_SUPABASE: true,
  uid: h.uid,
  LS: h.LS,
  supabase: h.supabase
}))

const { buildMigrationPlan } = await import('../../src/lib/migrateLocalToCloud.js')

const localUser = { id: 'local-u', coupleId: 'local-c', role: 'student', name: '旧学员' }
const cloudUser = { id: 'cloud-u', coupleId: 'cloud-c', role: 'student', name: '新学员' }

function seedLocal() {
  h.reset()
  return {
    tasks: [
      { id: 't1', coupleId: 'local-c', title: '英语阅读2篇', date: '2026-08-06', time: '20:00', done: true },
      { id: 't2', coupleId: 'other-c', title: '别人的任务', date: '2026-08-06', done: false }
    ],
    focus: [
      { id: 'f1', coupleId: 'local-c', durationSec: 1500, taskId: 't1', startedAt: '2026-08-06T12:00:00Z', status: 'done' },
      { id: 'f2', coupleId: 'local-c', durationSec: 0, taskId: null, startedAt: '2026-08-06T13:00:00Z', status: 'running' },
      { id: 'f3', coupleId: 'other-c', durationSec: 999, taskId: null, startedAt: '2026-08-06T14:00:00Z', status: 'done' }
    ],
    checkins: [
      { id: 'c1', coupleId: 'local-c', date: '2026-08-06', note: '加油' },
      { id: 'c2', coupleId: 'local-c', date: '2026-08-06', note: '重复同一天' },
      { id: 'c3', coupleId: 'other-c', date: '2026-08-07', note: '别人的' }
    ],
    selftests: [
      { id: 's1', coupleId: 'local-c', subject: '数据结构', kind: '章节练习', name: '图', total: 10, correct: 8, sec: 300, at: '2026-08-06T15:00:00Z', topic: '图', wrongReason: 'know', mode: 'manual', practice: 2, practiceCorrect: 2 },
      { id: 's2', coupleId: 'other-c', subject: '政治', total: 5, correct: 5, at: '2026-08-06T16:00:00Z' }
    ],
    goals: [
      { id: 'g1', coupleId: 'local-c', title: '高数一轮', dueDate: '2026-09-01', done: false },
      { id: 'g2', coupleId: 'other-c', title: '别人的目标', done: true }
    ],
    countdown: { coupleId: 'local-c', targetDate: '2026-12-19', label: '考研初试' },
    words: {
      '2026-08-06': { she: '今天数学卡住了，但没放弃', he: '慢慢来' },
      '2026-08-05': { she: '   ', he: null }
    }
  }
}

describe('buildMigrationPlan', () => {
  it('任务：只搬本 couple，字段映射（title/date/time/done），id 重新生成', () => {
    const plan = buildMigrationPlan(seedLocal(), localUser, cloudUser)
    expect(plan.tasks).toHaveLength(1)
    expect(plan.tasks[0]).toMatchObject({ title: '英语阅读2篇', date: '2026-08-06', time: '20:00', done: true })
    expect(plan.tasks[0].id).toMatch(/^new-id-/)
  })

  it('专注：只搬本 couple，taskId 映射到新任务 id，running 也保留原状态字段', () => {
    const plan = buildMigrationPlan(seedLocal(), localUser, cloudUser)
    expect(plan.focus).toHaveLength(2)
    expect(plan.focus[0].taskId).toBe(plan.tasks[0].id)
    expect(plan.focus[1].taskId).toBeNull()
    expect(plan.focus[1].status).toBe('running')
  })

  it('打卡：同一天只留第一条，别的 couple 不搬', () => {
    const plan = buildMigrationPlan(seedLocal(), localUser, cloudUser)
    expect(plan.checkins).toEqual([{ date: '2026-08-06', note: '加油' }])
  })

  it('自测：只搬本 couple，wrongReason/practice 原样带过去', () => {
    const plan = buildMigrationPlan(seedLocal(), localUser, cloudUser)
    expect(plan.selftests).toHaveLength(1)
    expect(plan.selftests[0]).toMatchObject({ subject: '数据结构', wrongReason: 'know', practice: 2, practiceCorrect: 2 })
  })

  it('阶段目标：只搬本 couple', () => {
    const plan = buildMigrationPlan(seedLocal(), localUser, cloudUser)
    expect(plan.goals).toEqual([{ title: '高数一轮', dueDate: '2026-09-01', done: false }])
  })

  it('倒计时：搬本 couple 的目标日期', () => {
    const plan = buildMigrationPlan(seedLocal(), localUser, cloudUser)
    expect(plan.countdown).toEqual({ targetDate: '2026-12-19', label: '考研初试' })
  })

  it('今日一句话：she/he 各成一条，空白文本跳过', () => {
    const plan = buildMigrationPlan(seedLocal(), localUser, cloudUser)
    expect(plan.words).toHaveLength(2)
    expect(plan.words[0]).toEqual({ date: '2026-08-06', role: 'she', text: '今天数学卡住了，但没放弃' })
    expect(plan.words[1]).toEqual({ date: '2026-08-06', role: 'he', text: '慢慢来' })
  })
})
