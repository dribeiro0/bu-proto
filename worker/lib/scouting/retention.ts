import type { z } from 'zod'
import type { RetentionView, retentionSetting } from '../../../shared/scouting.ts'
import { bostonToday } from '../dates.ts'
import { Commit } from './commit.ts'
import { deleteTrack } from './people.ts'

// Clearing out what Proto no longer needs. How long that is, and whether it happens by itself, is
// leadership's setting. Totals already reported stay as numbers.

type Settings = z.output<typeof retentionSetting>

const GONE = 'Removed: past how long we keep notes.'

/** The first day still kept, or null when that kind is kept for good. */
function cutoff(months: number): string | null {
  if (!months) return null
  const [year, month, day] = bostonToday().split('-').map(Number)
  // The last day of a shorter month stands in for a day it doesn't have.
  const last = new Date(Date.UTC(year, month - months, 0)).getUTCDate()
  return new Date(Date.UTC(year, month - 1 - months, Math.min(day, last))).toISOString().slice(0, 10)
}

const CLOSED = `FROM scout_tracks t WHERE (t.state = 'closed' OR t.archived_at IS NOT NULL) AND t.updated_at < ?`
const NOTES = `FROM scout_conversations WHERE happened_on < ? AND body <> '${GONE}'`
const ANSWERS = 'FROM event_import_rows WHERE created_at < ?'
const UNMATCHED = `FROM event_participation WHERE contact_id IS NULL AND created_at < ? AND (walk_in_label <> 'Removed' OR walk_in_email IS NOT NULL)`

export async function overdue(db: D1Database, settings: Settings): Promise<RetentionView['due']> {
  const n = (sql: string, months: number) => db.prepare(`SELECT COUNT(*) AS n ${sql}`).bind(cutoff(months) ?? '')
  const [closed, notes, answers, unmatched] = await db.batch<{ n: number }>([n(CLOSED, settings.closedMonths), n(NOTES, settings.notesMonths), n(ANSWERS, settings.checkinMonths), n(UNMATCHED, settings.checkinMonths)])
  const of = (result: D1Result<{ n: number }>) => result.results[0]?.n ?? 0
  return { closed: of(closed), notes: of(notes), checkins: of(answers) + of(unmatched) }
}

/** Clear a little of it: few enough for one run on the free plan. Call again for the rest. */
export async function retire(db: D1Database, settings: Settings, by: string): Promise<void> {
  const closed = cutoff(settings.closedMonths)
  if (closed) {
    const { results } = await db.prepare(`SELECT t.id, t.profile_id, t.kind, t.version ${CLOSED} ORDER BY t.updated_at LIMIT 5`).bind(closed).all<{ id: number; profile_id: number; kind: string; version: number }>()
    for (const track of results) await deleteTrack(db, await Commit.start(db, by), track, 'retention').run()
  }
  const notes = cutoff(settings.notesMonths)
  if (notes) await clear(db, by, 'notes', `UPDATE scout_conversations SET body = '${GONE}' WHERE id IN (SELECT id ${NOTES} LIMIT 200)`, notes)
  const checkins = cutoff(settings.checkinMonths)
  if (checkins) {
    await clear(db, by, 'checkins', `DELETE FROM event_import_rows WHERE id IN (SELECT id ${ANSWERS} LIMIT 200)`, checkins)
    await clear(db, by, 'checkins', `UPDATE event_participation SET walk_in_label = 'Removed', walk_in_email = NULL WHERE id IN (SELECT id ${UNMATCHED} LIMIT 200)`, checkins)
  }
}

/** One statement, and a line of history saying how many it took. Nothing to clear leaves no line. */
async function clear(db: D1Database, by: string, what: string, sql: string, before: string): Promise<void> {
  await db.batch([
    db.prepare(sql).bind(before),
    db
      .prepare(
        `INSERT INTO scout_history (change_id, entity, entity_id, action, to_value, reason_code, actor_email, occurred_on)
         SELECT 'retention:' || lower(hex(randomblob(16))), 'retention', 0, 'cleared', ?, changes(), ?, ? WHERE changes() > 0`,
      )
      .bind(what, by, bostonToday()),
  ])
}
