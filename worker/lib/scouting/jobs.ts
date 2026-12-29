import { scoutingOn } from './access.ts'
import { bostonClock, continueRun, duePeriod, type Schedule } from './reports.ts'
import { loadTeam } from './team.ts'

// Scouting's own hourly job: reports that are due, reminders, and tidying up. It has its own Cron
// Trigger, and worker/index.ts hands it that trigger alone, so it can't set off the daily imports
// and the daily run can't set it off.

/** The same text as in wrangler.jsonc. A test compares them. */
export const SCOUTING_CRON = '5 * * * *'

/** True when this trigger was Scouting's, whether or not it's switched on: nothing else should run for it. */
export function runScoutingJobs(cron: string, env: Env, ctx: Pick<ExecutionContext, 'waitUntil'>): boolean {
  if (cron !== SCOUTING_CRON) return false
  if (scoutingOn(env)) ctx.waitUntil(hourly(env))
  return true
}

export async function hourly(env: Env, now = new Date()): Promise<void> {
  // One failing part mustn't stop the others.
  for (const job of [reports, reminders, tidy]) {
    await job(env, now).catch((error: unknown) => console.error(`[scouting] ${job.name} failed:`, error instanceof Error ? error.message : 'unknown'))
  }
}

async function reports(env: Env, now: Date): Promise<void> {
  const db = env.DB
  const { results: schedules } = await db.prepare('SELECT * FROM report_schedules').all<Schedule>()
  for (const schedule of schedules) {
    const period = duePeriod(schedule, now)
    // One run per schedule and period, whatever else happens: the table's own rule.
    if (period) await db.prepare('INSERT OR IGNORE INTO report_runs (schedule_id, period_start, period_end) VALUES (?, ?, ?)').bind(schedule.id, period.from, period.to).run()
  }
  const { results: open } = await db.prepare(`SELECT id FROM report_runs WHERE status IN ('building', 'sending') ORDER BY id LIMIT 5`).all<{ id: number }>()
  if (!open.length) return
  const team = await loadTeam(env)
  for (const run of open) await continueRun(env, team, run.id, now)
}

/** Once per due date: moving the date is a new reminder, and the next hour isn't. */
async function reminders(env: Env, now: Date): Promise<void> {
  const { day, hour } = bostonClock(now)
  if (hour < 8) return
  const insert = 'INSERT OR IGNORE INTO notifications (recipient_email, type, entity, entity_id, dedupe_key)'
  await env.DB.batch([
    env.DB.prepare(`${insert} SELECT owner_email, 'task_due', 'task', id, 'task_due:' || id || ':' || due_on FROM scout_tasks WHERE done_at IS NULL AND due_on <= ?`).bind(day),
    env.DB.prepare(`${insert} SELECT owner_email, 'opportunity_due', 'opportunity', id, 'opportunity_due:' || id || ':' || due_on FROM scout_opportunities WHERE status NOT IN ('connected', 'closed') AND due_on <= ?`).bind(day),
    env.DB.prepare(`${insert} SELECT to_email, 'request_due', 'request', id, 'request_due:' || id || ':' || due_on FROM scout_requests WHERE status IN ('open', 'in_progress', 'accepted') AND due_on <= ?`).bind(day),
  ])
}

async function tidy(env: Env): Promise<void> {
  await env.DB.prepare(`DELETE FROM notifications WHERE read_at < datetime('now', '-90 days')`).run()
}
