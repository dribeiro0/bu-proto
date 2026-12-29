// How Scouting holds up with far more in it than Proto has, and with people pressing things at the
// same moment: `npm run stress:scouting`. Local and throwaway, like the demo. Takes about a minute.
import { spawn } from 'node:child_process'

const PORT = process.env.PORT ?? '5196'
const origin = `http://localhost:${PORT}`
const PEOPLE = Number(process.env.PEOPLE ?? 3000)
const each = (count, insert) => `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ${count}) ${insert}`
const OWNER = `CASE i % 5 WHEN 0 THEN 'head' WHEN 1 THEN 'ana' WHEN 2 THEN 'ben' WHEN 3 THEN 'cleo' ELSE 'dev' END || '@example.com'`
const day = (sql) => `date('now', ${sql})`
const third = Math.floor(PEOPLE / 3)
const BULK_SQL = [
  each(PEOPLE, `INSERT INTO contacts (id, name, email, kind, created_by) SELECT 10000 + i, 'Person ' || i, CASE WHEN i % 4 THEN 'p' || i || '@example.com' END, 'lead', 'stress' FROM n`),
  each(PEOPLE, `INSERT INTO scout_profiles (id, contact_id, headline, project, created_by) SELECT 10000 + i, 10000 + i, 'Project ' || i, 'Something about ' || i, 'stress' FROM n`),
  each(PEOPLE, `INSERT INTO scout_tracks (id, profile_id, kind, stage, owner_email, source, created_by) SELECT 10000 + i, 10000 + i, 'builder', CASE i % 5 WHEN 0 THEN 'discovered' WHEN 1 THEN 'contacted' WHEN 2 THEN 'conversation' WHEN 3 THEN 'invited' ELSE 'engaged' END, ${OWNER}, 'Source ' || (i % 12), 'stress' FROM n`),
  each(third, `INSERT INTO scout_tracks (id, profile_id, kind, stage, visibility, owner_email, created_by) SELECT 50000 + i, 10000 + i * 3, 'prospect', 'researching', CASE i % 10 WHEN 0 THEN 'restricted' ELSE 'team' END, ${OWNER}, 'stress' FROM n`),
  each(PEOPLE, `INSERT INTO scout_history (change_id, track_id, entity, entity_id, action, to_value, actor_email, credited_email, occurred_on) SELECT 's' || i, 10000 + i, 'track', 10000 + i, 'created', 'builder', ${OWNER}, ${OWNER}, ${day("'-' || (i % 90) || ' days'")} FROM n`),
  each(PEOPLE * 3, `INSERT INTO scout_conversations (track_id, kind, happened_on, body, created_by) SELECT 10001 + i % ${PEOPLE}, 'call', ${day("'-' || (i % 120) || ' days'")}, 'Talked about ' || i, ${OWNER} FROM n`),
  each(PEOPLE, `INSERT INTO scout_tasks (track_id, title, due_on, owner_email, created_by) SELECT 10000 + i, 'Follow up ' || i, ${day("(i % 40 - 10) || ' days'")}, ${OWNER}, 'stress' FROM n WHERE i % 2`),
  each(40, `INSERT INTO events (id, kind, title, date, time, place, placeholder) SELECT 1000 + i, 'Build Night', 'Night ' || i, ${day("'-' || (i * 5) || ' days'")}, '6 PM', 'x', 0 FROM n`),
  each(PEOPLE * 6, `INSERT OR IGNORE INTO event_participation (event_id, contact_id, invited_by, invited_on, attendance, method, evidence, recorded_by, recorded_at, credited_email) SELECT 1001 + (i * 7) % 40, 10001 + i % ${PEOPLE}, ${OWNER}, ${day("'-30 days'")}, CASE WHEN i % 2 THEN 'attended' ELSE '' END, CASE WHEN i % 2 THEN 'form' ELSE '' END, 'x', 'x', datetime('now'), ${OWNER} FROM n`),
  each(third, `INSERT INTO scout_opportunities (track_id, type, title, owner_email, created_by) SELECT 50000 + i, 'mentorship', 'Opportunity ' || i, ${OWNER}, 'stress' FROM n`),
  each(PEOPLE, `INSERT INTO fit_assessments (track_id, fit_version_id, score, low, high, coverage, assessed_by) SELECT 10000 + i, (SELECT id FROM fit_versions WHERE profile_key = 'build_night'), (i * 37) % 10000, 0, 10000, 8000, ${OWNER} FROM n`),
  each(400, `INSERT INTO scout_requests (type, title, from_email, to_email) SELECT 'general', 'Request ' || i, 'ana@example.com', 'ben@example.com' FROM n`),
  each(400, `INSERT INTO notifications (recipient_email, type, entity, entity_id, dedupe_key) SELECT 'ana@example.com', 'assigned', 'track', 10000 + i, 's' || i FROM n`),
  each(600, `INSERT INTO campus_relationships (kind, title, owner_email, created_by) SELECT 'collaboration', 'Collaboration ' || i, ${OWNER}, 'stress' FROM n`),
  each(500, `INSERT INTO content_items (id, kind, channel, status, owner_email) SELECT 1000 + i, 'photo', 'instagram', 'submitted', ${OWNER} FROM n`),
  each(500, `INSERT INTO content_revisions (item_id, revision, title, created_by) SELECT 1000 + i, 1, 'Post ' || i, ${OWNER} FROM n`),
].map((sql) => `${sql};`).join('\n')

const server = spawn(process.execPath, ['e2e/serve.mjs'], { stdio: ['ignore', 'ignore', 'inherit'], env: { ...process.env, PORT, BULK_SQL } })
let failed = 0
const check = (ok, text) => { if (!ok) failed++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${text}`) }
async function call(who, method, path, body, key) {
  const began = performance.now()
  const response = await fetch(`${origin}/api/admin/scouting${path}`, { method, headers: { Origin: origin, Cookie: `__Host-proto_session=e2e-${who}`, 'Content-Type': 'application/json', ...(key && { 'Idempotency-Key': key }) }, body: body && JSON.stringify(body) })
  const text = await response.text()
  return { status: response.status, ms: performance.now() - began, size: text.length, text, json: () => JSON.parse(text) }
}
const at = (times, share) => Math.round([...times].sort((a, b) => a - b)[Math.min(times.length - 1, Math.floor(times.length * share))])
const wins = (replies) => replies.filter((reply) => reply.status < 300).length
const crashes = (replies) => replies.filter((reply) => reply.status >= 500).length

try {
  for (let tries = 0; !(await fetch(`${origin}/api/content/events`).then((r) => r.ok, () => false)); tries++) {
    if (tries > 160) throw new Error('The server didn’t start.')
    await new Promise((resolve) => setTimeout(resolve, 500))
  }
  await call('ana', 'GET', '/me')
  console.log(`\n${PEOPLE} builders, ${third} prospects, ${PEOPLE * 3} conversations, 40 events\n\nOne at a time (median, slowest of 5, size)`)
  const pages = ['/me', '/dashboard', '/dashboard?view=team', '/people?scope=team', '/people?scope=team&sort=fit', '/people?scope=team&q=person%2029', '/people?kind=prospect&scope=team', '/people/10003', '/campus?scope=team', '/engagement?scope=team', '/events/1001/checkin', '/opportunities?scope=team', '/content?scope=team', '/scouts', '/scouts/ana@example.com', '/requests', '/notifications', '/records', '/reports/preview?kind=monthly']
  for (const who of ['ana', 'head']) for (const path of pages) {
    if (who === 'ana' && path.includes('checkin')) continue
    const replies = []
    for (let n = 0; n < 5; n++) replies.push(await call(who, 'GET', path))
    const times = replies.map((reply) => reply.ms)
    check(replies.every((reply) => reply.status === 200) && at(times, 0.5) < 1000, `${who.padEnd(5)} ${path.padEnd(38)} ${String(at(times, 0.5)).padStart(5)} ms ${String(at(times, 1)).padStart(5)} ms ${Math.round(replies[0].size / 1024)} KB${replies[0].status === 200 ? '' : ` ${replies[0].status} ${replies[0].text.slice(0, 120)}`}`)
  }

  console.log('\nThirty people clicking around at once, for 10 seconds')
  const end = Date.now() + 10_000
  const crowd = []
  await Promise.all(Array.from({ length: 30 }, async (_, person) => {
    const who = ['ana', 'ben', 'cleo', 'dev', 'head'][person % 5]
    for (let n = person; Date.now() < end; n++) crowd.push(await call(who, 'GET', pages[(n * 5) % pages.length].replace('/events/1001/checkin', '/events')))
  }))
  check(crashes(crowd) === 0, `${crowd.length} requests, ${crashes(crowd)} errors, median ${at(crowd.map((r) => r.ms), 0.5)} ms, 95% under ${at(crowd.map((r) => r.ms), 0.95)} ms`)

  console.log('\nThe same thing pressed 25 times at the same moment')
  const storm = (make) => Promise.all(Array.from({ length: 25 }, (_, n) => make(n)))
  const once = (replies, text) => check(wins(replies) === 1 && crashes(replies) === 0, `${text}: ${wins(replies)} went through, ${crashes(replies)} crashed`)
  const team = ['ana', 'ben', 'cleo', 'dev']
  const { item: loose } = (await call('head', 'POST', '/people', { name: 'Nobody Has Me', tracks: ['builder'], ownerEmail: null })).json()
  once(await storm((n) => call(team[n % 4], 'POST', `/tracks/${loose.builder.id}/claim`, { version: 1 })), 'Claiming one unassigned builder')
  once(await storm(() => call('ana', 'POST', '/tasks', { title: 'Once' }, 'one-key')), 'Saving one form')
  // Asking for the stage it's just been moved to is fine and changes nothing, so count changes, not answers.
  const moves = await storm((n) => call('head', 'PATCH', '/tracks/10010', { version: 1, stage: ['contacted', 'invited'][n % 2] }))
  const moved = (await call('head', 'GET', '/people/10010')).json().item.builder
  const steps = moved.private.history.filter((row) => row.text.startsWith('Stage')).length
  check(moved.version === 2 && steps === 1 && crashes(moves) === 0, `Moving one builder two ways: changed ${moved.version - 1} time, ${steps} line of history, ${crashes(moves)} crashed`)
  const { item: request } = (await call('ana', 'POST', '/requests', { type: 'handoff', title: 'x', to: 'ben@example.com', record: { kind: 'track', id: 10001 } })).json()
  once(await storm((n) => call(n % 2 ? 'ben' : 'head', 'POST', `/requests/${request.id}/status`, { version: 1, status: 'accepted' })), 'Accepting one handoff, recipient and Head together')
  const people = await storm(() => call('ana', 'POST', '/people', { name: 'Same Person', email: 'same@example.com', tracks: ['builder'] }))
  once(people, 'Adding one person with the same email')
  const marks = await storm(() => call('head', 'POST', '/engagement', { eventId: 1001, contactId: loose.id, status: 'attended', evidence: 'x' }))
  const rows = (await call('head', 'GET', `/people/${loose.id}`)).json().item.engagement.length
  check(rows === 1 && crashes(marks) === 0, `Marking one person at one event: on it ${rows === 1 ? 'once' : `${rows} times`}, ${crashes(marks)} crashed`)

  console.log('\nA big check-in')
  const sheet = await call('head', 'PUT', '/events/1001/checkin', {})
  const night = sheet.json().item.event.date.split('-').map(Number)
  const csv = ['Timestamp,Full name,Email address', ...Array.from({ length: 300 }, (_, n) => `${night[1]}/${night[2]}/${night[0]} 18:${String(n % 60).padStart(2, '0')}:00,Guest ${n},${n % 2 ? `p${n * 5 + 1}` : `guest${n}`}@example.com`)].join('\n')
  const began = Date.now()
  const parts = []
  do parts.push(await call('head', 'POST', '/events/1001/import', { source: 'google_form', csv, preview: false }))
  while (parts.at(-1).status === 200 && parts.at(-1).json().result.remaining > 0 && parts.length < 10)
  const again = (await call('head', 'POST', '/events/1001/import', { source: 'google_form', csv, preview: false })).json().result
  check(parts.every((part) => part.status === 200) && again.already === 300 && again.rows.length === 0, `300 form answers in ${((Date.now() - began) / 1000).toFixed(1)} s over ${parts.length} parts, and nothing new when sent again`)
} finally {
  server.kill()
}
console.log(failed ? `\n${failed} failed` : '\nEverything held')
process.exit(failed ? 1 : 0)
