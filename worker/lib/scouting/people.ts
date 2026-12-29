import { ApiError } from '../http.ts'
import { keepTotals } from './metrics.ts'

// One person, one contacts row. Finding theirs, joining two that turn out to be the same person,
// and removing someone completely.

/** The contact a People entry ("m12", "c4") stands for. Null for a member who has none yet. */
export async function contactFor(db: D1Database, key: string): Promise<{ contactId: number | null; member: { id: number; name: string; email: string } | null }> {
  const id = Number(key.slice(1))
  if (key.startsWith('m')) {
    const member = await db.prepare('SELECT id, name, email FROM members WHERE id = ?').bind(id).first<{ id: number; name: string; email: string }>()
    if (!member) throw new ApiError(404, 'That person isn’t in People any more.')
    // Their linked contact, or the one under the same email, which People already shows as them.
    const row = await db.prepare('SELECT id FROM contacts WHERE member_id = ? OR (member_id IS NULL AND email = ?) ORDER BY member_id IS NULL, id LIMIT 1').bind(id, member.email).first<{ id: number }>()
    return { contactId: row?.id ?? null, member }
  }
  const contact = await db.prepare('SELECT id FROM contacts WHERE id = ?').bind(id).first<{ id: number }>()
  if (!contact) throw new ApiError(404, 'That person isn’t in People any more.')
  return { contactId: id, member: null }
}

/** The same, making the contact when a member has none yet: the way an event's guests already do it. */
export async function ensureContact(db: D1Database, key: string, by: string): Promise<number> {
  const { contactId, member } = await contactFor(db, key)
  if (contactId !== null) return contactId
  const row = await db
    .prepare(`INSERT INTO contacts (name, email, created_by, member_id, member_linked_by, member_linked_at) VALUES (?, ?, ?, ?, ?, datetime('now')) RETURNING id`)
    .bind(member!.name, member!.email, by, member!.id, by)
    .first<{ id: number }>()
  return row!.id
}

/**
 * Take someone's scouting away: every track with its notes, scores and history, and their events.
 * Past totals keep their numbers, with nothing left that says whose they were.
 */
export function removeScouting(db: D1Database, contactId: number, gate = '1'): D1PreparedStatement[] {
  const run = (sql: string, ...params: (string | number)[]) => db.prepare(`${sql} AND ${gate}`).bind(...params)
  return [
    ...keepTotals(db, 'contact_id', contactId, gate),
    run(
      `UPDATE event_checkins SET erased_attended = erased_attended + 1 WHERE event_id IN (SELECT event_id FROM event_participation WHERE contact_id = ? AND attendance = 'attended')`,
      contactId,
    ),
    run('DELETE FROM event_import_rows WHERE participation_id IN (SELECT id FROM event_participation WHERE contact_id = ?)', contactId),
    run('DELETE FROM event_participation WHERE contact_id = ?', contactId),
    run('DELETE FROM scout_profiles WHERE contact_id = ?', contactId),
    // Anything of theirs that's already out needs taking down; anything still coming stops.
    run(`UPDATE content_items SET takedown_needed = 1 WHERE status = 'published' AND id IN (SELECT item_id FROM content_consents WHERE contact_id = ? AND status = 'given')`, contactId),
    run(`UPDATE content_consents SET status = 'withdrawn', person_name = 'Removed person ' || id, evidence = '', contact_id = NULL WHERE contact_id = ?`, contactId),
  ]
}

/** Before a member is deleted: the scouting on every contact that is them, and the contacts Scouting tied to them. */
export async function removeMemberScouting(db: D1Database, memberId: number): Promise<void> {
  const { results } = await db
    .prepare('SELECT c.id, c.member_id FROM contacts c JOIN members m ON m.id = ? WHERE c.member_id = m.id OR c.email = m.email')
    .bind(memberId)
    .all<{ id: number; member_id: number | null }>()
  const email = await db.prepare('SELECT email FROM members WHERE id = ?').bind(memberId).first<{ email: string }>()
  if (!email) return
  await db.batch([
    ...results.flatMap((row) => removeScouting(db, row.id)),
    db.prepare('DELETE FROM event_import_rows WHERE email = ?').bind(email.email),
    db.prepare('DELETE FROM event_participation WHERE walk_in_email = ?').bind(email.email),
    db.prepare('DELETE FROM contacts WHERE member_id = ?').bind(memberId),
  ])
}

/** Everything Proto holds on one person, gone in one batch: the contact, their membership and sign-ups. */
export async function erasePerson(db: D1Database, contactId: number, gate: string): Promise<D1PreparedStatement[]> {
  const contact = await db
    .prepare(`SELECT c.email, c.member_id, m.email AS member_email FROM contacts c LEFT JOIN members m ON m.id = c.member_id OR (c.member_id IS NULL AND m.email = c.email) WHERE c.id = ?`)
    .bind(contactId)
    .first<{ email: string | null; member_id: number | null; member_email: string | null }>()
  const emails = [...new Set([contact?.email, contact?.member_email].filter((email): email is string => Boolean(email)).map((email) => email.toLowerCase()))]
  const run = (sql: string, ...params: (string | number)[]) => db.prepare(`${sql} AND ${gate}`).bind(...params)
  return [
    ...removeScouting(db, contactId, gate),
    // Email conversations and asks hold what was written to and about them.
    run('DELETE FROM mail_threads WHERE contact_id = ?', contactId),
    run('DELETE FROM asks WHERE contact_id = ?', contactId),
    ...emails.flatMap((email) => [
      run('DELETE FROM event_import_rows WHERE email = ?', email),
      run('DELETE FROM event_participation WHERE walk_in_email = ?', email),
      run('DELETE FROM rsvps WHERE email = ?', email),
      run('DELETE FROM fund_interest WHERE email = ?', email),
      run('DELETE FROM role_applications WHERE email = ?', email),
      run('DELETE FROM founder_applications WHERE email = ?', email),
      run('DELETE FROM board_interest WHERE email = ?', email),
      run('DELETE FROM members WHERE email = ?', email),
    ]),
    run('DELETE FROM contacts WHERE id = ?', contactId),
  ]
}

/** What stops two contacts from being joined as they are. */
export async function mergeConflicts(db: D1Database, keep: number, drop: number): Promise<string[]> {
  const [kinds, members] = await db.batch<{ kind: string; n: number }>([
    db
      .prepare('SELECT t.kind, COUNT(*) AS n FROM scout_tracks t JOIN scout_profiles p ON p.id = t.profile_id WHERE p.contact_id IN (?, ?) GROUP BY t.kind HAVING COUNT(*) > 1')
      .bind(keep, drop),
    db.prepare(`SELECT 'member' AS kind, COUNT(DISTINCT member_id) AS n FROM contacts WHERE id IN (?, ?) AND member_id IS NOT NULL`).bind(keep, drop),
  ])
  return [
    ...kinds.results.map((row) => `Both have a ${row.kind} track. Delete the one you don’t need first.`),
    ...((members.results[0]?.n ?? 0) > 1 ? ['They’re linked to two different members.'] : []),
  ]
}

/** Move everything from one contact to another and delete the empty one. */
export function mergeStatements(db: D1Database, keep: number, drop: number, memberId: number | null, gate: string): D1PreparedStatement[] {
  const run = (sql: string, ...params: (string | number)[]) => db.prepare(`${sql} AND ${gate}`).bind(...params)
  const move = (table: string, column = 'contact_id', or = '') => run(`UPDATE ${or} ${table} SET ${column} = ? WHERE ${column} = ?`, keep, drop)
  return [
    // At an event both were on: the kept row takes whatever the other one knew, the strongest attendance first.
    run(
      `UPDATE event_participation SET
         invited_by = COALESCE(event_participation.invited_by, d.invited_by), invited_on = COALESCE(event_participation.invited_on, d.invited_on),
         registered_via = CASE WHEN event_participation.registered_on IS NULL THEN d.registered_via ELSE event_participation.registered_via END,
         registered_on = COALESCE(event_participation.registered_on, d.registered_on),
         method = CASE WHEN event_participation.attendance <> 'attended' AND d.attendance <> '' THEN d.method ELSE event_participation.method END,
         evidence = CASE WHEN event_participation.attendance <> 'attended' AND d.attendance <> '' THEN d.evidence ELSE event_participation.evidence END,
         recorded_by = CASE WHEN event_participation.attendance <> 'attended' AND d.attendance <> '' THEN d.recorded_by ELSE event_participation.recorded_by END,
         recorded_at = CASE WHEN event_participation.attendance <> 'attended' AND d.attendance <> '' THEN d.recorded_at ELSE event_participation.recorded_at END,
         credited_email = COALESCE(event_participation.credited_email, d.credited_email),
         attendance = CASE WHEN event_participation.attendance <> 'attended' AND d.attendance <> '' THEN d.attendance ELSE event_participation.attendance END,
         version = event_participation.version + 1
       FROM event_participation d WHERE event_participation.contact_id = ? AND d.contact_id = ? AND d.event_id = event_participation.event_id`,
      keep,
      drop,
    ),
    run('DELETE FROM event_participation WHERE contact_id = ? AND event_id IN (SELECT event_id FROM event_participation WHERE contact_id = ?)', drop, keep),
    move('event_participation'),
    // Tracks move across; an empty second profile goes.
    run('UPDATE scout_tracks SET profile_id = (SELECT id FROM scout_profiles WHERE contact_id = ?) WHERE profile_id = (SELECT id FROM scout_profiles WHERE contact_id = ?) AND EXISTS (SELECT 1 FROM scout_profiles WHERE contact_id = ?)', keep, drop, keep),
    run('DELETE FROM scout_profiles WHERE contact_id = ? AND EXISTS (SELECT 1 FROM scout_profiles WHERE contact_id = ?)', drop, keep),
    move('scout_profiles'),
    move('campus_people', 'contact_id', 'OR IGNORE'),
    move('event_guests', 'contact_id', 'OR IGNORE'),
    ...['interactions', 'follow_ups', 'intros', 'deals', 'asks', 'mail_threads', 'content_items', 'content_consents'].map((table) => move(table)),
    move('intros', 'lead_id'),
    move('scout_opportunities', 'target_contact_id'),
    // The kept row fills its own gaps from the other before it goes.
    run('UPDATE contacts SET member_id = NULL WHERE id = ?', drop),
    db.prepare(`UPDATE contacts SET member_id = ?, updated_at = datetime('now') WHERE id = ? AND ${gate}`).bind(memberId, keep),
    run(`UPDATE contacts SET email = COALESCE(email, (SELECT email FROM contacts WHERE id = ?)), link = CASE WHEN link = '' THEN (SELECT link FROM contacts WHERE id = ?) ELSE link END WHERE id = ?`, drop, drop, keep),
    run('DELETE FROM contacts WHERE id = ?', drop),
  ]
}
