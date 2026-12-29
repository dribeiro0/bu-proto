import { bostonDay } from '../dates.ts'
import type { Incoming } from '../../../shared/checkinFile.ts'

// ---- Whose answer it is --------------------------------------------------------------------------------

export type Match =
  | { status: 'person'; contactId: number; participationId: number | null }
  /** Nobody in People has that email. Kept on the event by name, and not counted as a person. */
  | { status: 'walk_in'; participationId: number | null }
  | { status: 'unclear'; reason: string }

interface Known {
  id: number
  email: string
}

/** Matches answers to people by email alone. A name is never enough: it goes to someone to settle. */
export class Matcher {
  private readonly byEmail = new Map<string, Set<number>>()
  private readonly names = new Map<string, number>()
  private readonly onEvent = new Map<number, number>()
  private readonly walkIns = new Map<string, number>()

  /** Looks up only the people in `rows`, so an answer costs a few rows and not everyone in People. */
  static async load(db: D1Database, eventId: number, rows: readonly Incoming[]): Promise<Matcher> {
    const emails = JSON.stringify([...new Set(rows.map((row) => row.email).filter(Boolean))])
    const nameless = JSON.stringify([...new Set(rows.filter((row) => !row.email).map((row) => row.name.toLowerCase()))])
    const wanted = '(SELECT value FROM json_each(?1))'
    const [contacts, linked, present, people] = await db.batch([
      db.prepare(`SELECT id, lower(email) AS email FROM contacts WHERE email IN ${wanted}`).bind(emails),
      db.prepare(`SELECT c.id, lower(m.email) AS email FROM members m JOIN contacts c ON c.member_id = m.id WHERE m.email IN ${wanted}`).bind(emails),
      db
        .prepare(
          `SELECT id, contact_id, lower(walk_in_email) AS email FROM event_participation WHERE event_id = ?2 AND walk_in_email IN ${wanted}
           UNION ALL SELECT id, contact_id, NULL FROM event_participation WHERE event_id = ?2 AND contact_id IN
             (SELECT id FROM contacts WHERE email IN ${wanted} UNION SELECT c.id FROM members m JOIN contacts c ON c.member_id = m.id WHERE m.email IN ${wanted})`,
        )
        .bind(emails, eventId),
      // Names aren't indexed, so everyone is only read when an answer has nothing else to go by.
      ...(nameless === '[]' ? [] : [db.prepare(`SELECT lower(trim(name)) AS name, COUNT(*) AS n FROM contacts WHERE lower(trim(name)) IN ${wanted} GROUP BY 1`).bind(nameless)]),
    ])
    const matcher = new Matcher()
    for (const row of [...contacts.results, ...linked.results] as unknown as Known[]) matcher.byEmail.set(row.email, (matcher.byEmail.get(row.email) ?? new Set()).add(row.id))
    for (const row of (people?.results ?? []) as { name: string; n: number }[]) matcher.names.set(row.name, row.n)
    for (const row of present.results as { id: number; contact_id: number | null; email: string | null }[]) {
      if (row.contact_id !== null) matcher.onEvent.set(row.contact_id, row.id)
      else if (row.email) matcher.walkIns.set(row.email, row.id)
    }
    return matcher
  }

  /** Remember a row just added, so the next answer from the same person finds it. */
  async landed(db: D1Database, eventId: number, match: Exclude<Match, { status: 'unclear' }>, row: Incoming): Promise<void> {
    if (match.status === 'walk_in' && !row.email) return
    const [column, value] = match.status === 'person' ? (['contact_id', match.contactId] as const) : (['walk_in_email', row.email] as const)
    const made = await db.prepare(`SELECT id FROM event_participation WHERE event_id = ? AND ${column} = ?`).bind(eventId, value).first<{ id: number }>()
    if (!made) return
    if (match.status === 'person') this.onEvent.set(match.contactId, made.id)
    else this.walkIns.set(row.email, made.id)
  }

  match(row: Incoming): Match {
    if (row.email) {
      const ids = [...(this.byEmail.get(row.email) ?? [])]
      const already = ids.filter((id) => this.onEvent.has(id))
      if (already.length === 1) return { status: 'person', contactId: already[0], participationId: this.onEvent.get(already[0])! }
      if (ids.length === 1) return { status: 'person', contactId: ids[0], participationId: null }
      if (ids.length > 1) return { status: 'unclear', reason: 'More than one person in People has that email' }
      return { status: 'walk_in', participationId: this.walkIns.get(row.email) ?? null }
    }
    if (this.names.has(row.name.toLowerCase())) return { status: 'unclear', reason: 'Only a name, and someone in People has it' }
    return { status: 'walk_in', participationId: null }
  }
}

/** A check-in answered on another day isn't proof of being at this one. Half past midnight still counts as the night. */
export function onTheDay(at: string, eventDate: string): boolean {
  const earlier = new Date(Date.parse(`${at.replace(' ', 'T')}Z`) - 4 * 3_600_000).toISOString().slice(0, 19).replace('T', ' ')
  return bostonDay(at) === eventDate || bostonDay(earlier) === eventDate
}
