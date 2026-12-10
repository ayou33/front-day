import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { PlanItem } from '../shared/contracts.ts'
import { planBriefing } from '../src/plans/plan-summary.ts'

const item = (id: string, status: PlanItem['status'], startDate: string, endDate: string): PlanItem =>
  ({ id, name: id, status, startDate, endDate, notes: '', order: 0 })

test('计划概览按今天、明天、本周和五个工作日统计待交付与进行中', () => {
  const briefing = planBriefing([
    item('today', 'planned', '2026-11-27', '2026-11-27'),
    item('tomorrow', 'in-progress', '2026-11-27', '2026-11-28'),
    item('week', 'planned', '2026-11-27', '2026-11-29'),
    item('workday', 'planned', '2026-11-30', '2026-12-02'),
    item('done', 'done', '2026-11-27', '2026-12-02'),
    item('later', 'planned', '2026-12-01', '2026-12-07'),
    item('overdue', 'planned', '2026-11-24', '2026-11-26'),
    item('ongoing', 'in-progress', '2026-12-01', '2026-12-10'),
  ], '2026-11-27')
  assert.deepEqual(briefing.pending, { today: 1, tomorrow: 1, week: 3, fiveWorkdays: 4 })
  assert.equal(briefing.active, 2)
})

test('计划概览合并迭代排期，并随结束日期、状态和移除变化', () => {
  const today = '2026-11-27'
  const manual = [item('manual', 'planned', today, today)]
  const schedule = { status: 'in-progress' as const, startDate: today, endDate: today }
  assert.deepEqual(planBriefing(manual, today, [{ schedule }]), {
    pending: { today: 2, tomorrow: 0, week: 2, fiveWorkdays: 2 }, active: 1, overdue: 0,
  })
  assert.deepEqual(planBriefing(manual, today, [{ schedule: { ...schedule, endDate: '2026-11-28' } }]), {
    pending: { today: 1, tomorrow: 1, week: 2, fiveWorkdays: 2 }, active: 1, overdue: 0,
  })
  for (const iteration of [{ schedule: { ...schedule, status: 'done' as const } }, { schedule: null }]) {
    assert.deepEqual(planBriefing(manual, today, [iteration]), planBriefing(manual, today))
  }
})

test('逾期计数包含三类进行中计划，排除未开始、已完成和归档迭代', () => {
  const past = '2026-11-26'
  const briefing = planBriefing([item('manual', 'in-progress', past, past), item('planned', 'planned', past, past)],
    '2026-11-27', [
      { schedule: { status: 'in-progress', startDate: past, endDate: past } },
      { schedule: { status: 'in-progress', startDate: past, endDate: past }, archivedAt: '2026-11-26T12:00:00Z' },
    ], [{ status: 'in-progress', endDate: past }, { status: 'done', endDate: past }])
  assert.equal(briefing.active, 3)
  assert.equal(briefing.overdue, 3)
})
