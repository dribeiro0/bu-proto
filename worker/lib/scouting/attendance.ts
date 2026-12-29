import { bostonDay, bostonToday } from '../dates.ts'

// Turning a Luma export or check-in form answers into attendance. Everything here is pure except
// the matcher, which only reads.
//
// The working rule: Luma says who registered; the event's own Google Form says who was there.
// Registering never becomes attendance by itself.
//
// Both formats are read by column name with a few spellings each, because neither has been checked
// against a real export yet (docs/scouting.md lists what still needs confirming).

export interface Incoming {
  /** The same answer always has the same id, so sending it twice lands once. */
  externalId: string
  name: string
  email: string
  /** UTC, as SQLite writes it. */
  at: string
}

/** RFC 4180: quotes, doubled quotes, commas and line breaks inside quotes, CRLF, and a leading BOM. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = []
  let row: string[] = []
  let cell = ''
  let quoted = false
  const input = text.replace(/^\uFEFF/, '')
  for (let index = 0; index < input.length; index++) {
    const char = input[index]
    if (quoted) {
      if (char === '"' && input[index + 1] === '"') {
        cell += '"'
        index++
      } else if (char === '"') quoted = false
      else cell += char
    } else if (char === '"' && cell === '') quoted = true
    else if (char === ',') {
      row.push(cell)
      cell = ''
    } else if (char === '\n' || char === '\r') {
      if (char === '\r' && input[index + 1] === '\n') index++
      row.push(cell)
      rows.push(row)
      row = []
      cell = ''
    } else cell += char
  }
  if (cell !== '' || row.length) {
    row.push(cell)
    rows.push(row)
  }
  return rows.filter((entry) => entry.some((value) => value.trim() !== ''))
}

const COLUMNS = {
  id: ['api_id', 'guest_id', 'guest api id', 'response id', 'id'],
  name: ['name', 'full name', 'your name'],
  first: ['first_name', 'first name'],
  last: ['last_name', 'last name'],
  email: ['email', 'email address', 'your email', 'bu email', 'username'],
  at: ['timestamp', 'created_at', 'registered at', 'submitted at', 'date'],
  status: ['approval_status', 'approval status', 'status'],
} as const

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

/** "1/21/2027 18:04:12" as Google Sheets writes it (Boston time), or an ISO time, as UTC. Null if it's neither. */
export function parseWhen(value: string): string | null {
  const text = value.trim()
  const utc = (date: Date) => (Number.isNaN(date.getTime()) ? null : date.toISOString().slice(0, 19).replace('T', ' '))
  if (/^\d{4}-\d{2}-\d{2}T/.test(text)) return utc(new Date(/(?:Z|[+-]\d{2}:?\d{2})$/.test(text) ? text : `${text}Z`))
  const sheet = /^(\d{1,2})\/(\d{1,2})\/(\d{4})[ ,]+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(am|pm)?/i.exec(text)
  if (!sheet) return null
  const [, month, day, year, hourText, minute, second = '0', half] = sheet
  const hour = half ? (Number(hourText) % 12) + (half.toLowerCase() === 'pm' ? 12 : 0) : Number(hourText)
  const wall = Date.UTC(Number(year), Number(month) - 1, Number(day), hour, Number(minute), Number(second))
  // Boston is 4 or 5 hours behind UTC; keep whichever offset reads back as the time on the sheet.
  for (const offset of [4, 5]) {
    const date = new Date(wall + offset * 3_600_000)
    const shown = Number(new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: 'numeric', hourCycle: 'h23' }).format(date))
    if (shown === hour) return utc(date)
  }
  return null
}

export interface Parsed {
  rows: Incoming[]
  /** Lines that couldn't be used, and why. */
  skipped: { line: number; reason: string }[]
  problem: string | null
}

/** Read a Luma guest export or a Google Form's answers. */
export function readExport(csv: string, source: 'luma' | 'google_form'): Parsed {
  const [header, ...lines] = parseCsv(csv)
  if (!header) return { rows: [], skipped: [], problem: 'The file is empty.' }
  const names = header.map((cell) => cell.trim().toLowerCase())
  const column = (key: keyof typeof COLUMNS) => names.findIndex((name) => (COLUMNS[key] as readonly string[]).includes(name))
  const at = Object.fromEntries((Object.keys(COLUMNS) as (keyof typeof COLUMNS)[]).map((key) => [key, column(key)])) as Record<keyof typeof COLUMNS, number>
  if (at.email < 0 && at.name < 0 && at.first < 0) return { rows: [], skipped: [], problem: 'There’s no name or email column in the first row.' }
  if (source === 'google_form' && at.at < 0) return { rows: [], skipped: [], problem: 'Check-in answers need their Timestamp column.' }

  const rows: Incoming[] = []
  const skipped: Parsed['skipped'] = []
  const seen = new Set<string>()
  lines.forEach((cells, index) => {
    const get = (key: keyof typeof COLUMNS) => (at[key] < 0 ? '' : (cells[at[key]] ?? '').trim())
    const line = index + 2
    const rawEmail = get('email').toLowerCase()
    const email = EMAIL.test(rawEmail) ? rawEmail : ''
    const name = (get('name') || `${get('first')} ${get('last')}`).trim().slice(0, 120)
    // Luma keeps people who were declined or never confirmed in the same list.
    if (source === 'luma' && /declin|waitlist|pending|invited|not going/i.test(get('status'))) return skipped.push({ line, reason: 'Not going' })
    if (!name && !email) return skipped.push({ line, reason: 'No name or email' })
    const when = parseWhen(get('at'))
    if (source === 'google_form' && !when) return skipped.push({ line, reason: 'The timestamp couldn’t be read' })
    const externalId = get('id') || (source === 'luma' ? email || `name:${name.toLowerCase()}` : `${when}|${email || name.toLowerCase()}`)
    if (seen.has(externalId)) return skipped.push({ line, reason: 'Repeated in the file' })
    seen.add(externalId)
    rows.push({ externalId, name, email, at: when ?? `${bostonToday()} 12:00:00` })
  })
  return { rows, skipped, problem: null }
}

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

  static async load(db: D1Database, eventId: number): Promise<Matcher> {
    const [contacts, linked, people, present] = await db.batch([
      db.prepare('SELECT id, lower(email) AS email, name FROM contacts WHERE email IS NOT NULL'),
      db.prepare('SELECT c.id, lower(m.email) AS email FROM contacts c JOIN members m ON m.id = c.member_id'),
      db.prepare('SELECT lower(trim(name)) AS name, COUNT(*) AS n FROM contacts GROUP BY 1'),
      db.prepare('SELECT id, contact_id, lower(walk_in_email) AS email FROM event_participation WHERE event_id = ?').bind(eventId),
    ])
    const matcher = new Matcher()
    for (const row of [...contacts.results, ...linked.results] as unknown as Known[]) matcher.byEmail.set(row.email, (matcher.byEmail.get(row.email) ?? new Set()).add(row.id))
    for (const row of people.results as { name: string; n: number }[]) matcher.names.set(row.name, row.n)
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
