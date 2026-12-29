import assert from 'node:assert/strict'
import { test } from 'node:test'
import { hourly } from '../../lib/scouting/jobs.ts'
import { day, month, ok, person, scoutingTeam } from '../../test/scouting.ts'

// Email limits, how long things are kept, who can get in, and a copy of what's held.

/** Stand in for the email service, answering each request with `reply`. */
async function mail<T>(reply: (to: string) => Response, work: (sent: { to: string; subject: string; text: string; key: string }[]) => Promise<T>): Promise<T> {
  const sent: { to: string; subject: string; text: string; key: string }[] = []
  const real = globalThis.fetch
  globalThis.fetch = (async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body))
    const answer = reply(body.to[0])
    if (answer.ok) sent.push({ to: body.to[0], subject: body.subject, text: body.text, key: (init.headers as Record<string, string>)['Idempotency-Key'] })
    return answer
  }) as typeof fetch
  try {
    return await work(sent)
  } finally {
    globalThis.fetch = real
  }
}
const yes = () => new Response('{}')

async function weekly(people: number, daily = 30) {
  const app = await scoutingTeam({ RESEND_API_KEY: 'test' })
  const recipients: { email: string; edition: string }[] = []
  for (let n = 0; n < people; n++) {
    await app.as(`b${n}@proto.test`, { level: 'board' })
    recipients.push({ email: `b${n}@proto.test`, edition: 'board' })
  }
  ok(await app.admin.put('/settings/reports', { version: 0, value: { dailyEmails: daily } }), 204)
  const save = () => app.head.put('/reports/schedules/weekly', { version: 1, enabled: true, weekday: 1, localHour: 9, recipients })
  const at = (time: string) => hourly(app.env, new Date(time))
  return { ...app, save, at, ready: () => app.exec("UPDATE report_schedules SET updated_at = '2026-01-01 00:00:00'") }
}

test('a report goes out ten an hour, stops at the day’s limit, and finishes the next day without repeats', async () => {
  const { save, at, ready, count } = await weekly(25, 25)
  ok(await save())
  ready()
  await mail(yes, async (sent) => {
    for (const hour of ['14', '15', '16']) await at(`2027-03-08T${hour}:17:00Z`)
    assert.equal(sent.length, 25)
    assert.equal(count("SELECT COUNT(*) FROM report_runs WHERE status = 'sent'"), 1)
    await at('2027-03-08T17:17:00Z')
    assert.equal(new Set(sent.map((entry) => entry.key)).size, 25)
  })
})

test('list emails sent that day come off what reports may use', async () => {
  const { save, at, ready, exec, count } = await weekly(12)
  ok(await save())
  ready()
  exec("INSERT INTO email_campaigns (subject, body, audience, sent_count, status, sent_by, created_at) VALUES ('x', 'x', '{}', 80, 'sent', 'x', '2027-03-08 10:00:00')")
  await mail(yes, async (sent) => {
    await at('2027-03-08T14:17:00Z')
    await at('2027-03-08T15:17:00Z')
    assert.equal(sent.length, 5)
    await at('2027-03-09T14:17:00Z')
    assert.equal(sent.length, 12)
  })
  assert.equal(count('SELECT COUNT(*) FROM report_runs'), 1)
})

test('a used-up quota waits for tomorrow and costs nobody a try; a report that can’t finish gives up', async () => {
  const { save, at, ready, count } = await weekly(3)
  ok(await save())
  ready()
  let asked = 0
  const full = () => (asked++, new Response('{"name":"daily_quota_exceeded"}', { status: 429 }))
  await mail(full, async () => {
    await at('2027-03-08T14:17:00Z')
    await at('2027-03-08T15:17:00Z')
    assert.equal(asked, 1)
    assert.equal(count('SELECT SUM(attempts) FROM report_deliveries'), 0)
    await at('2027-03-09T14:17:00Z')
    assert.equal(asked, 2)
  })
  await mail(yes, async (sent) => {
    // The run was made "now", so a week on from now it's too old to send.
    await at(new Date(Date.now() + 400 * 86_400_000).toISOString())
    assert.equal(sent.length, 0)
  })
  assert.equal(count("SELECT COUNT(*) FROM report_deliveries WHERE error_code = 'too_late'"), 3)
})

test('nobody can put more people on a report than may be emailed in a day', async () => {
  const { save, head } = await weekly(6, 5)
  assert.equal((await save()).status, 422)
  assert.equal((await head.put('/settings/reports', { version: 1, value: { dailyEmails: 80 } })).status, 403)
})

test('a test report goes to whoever asked, five times a day at most', async () => {
  const { head, ana, count } = await scoutingTeam({ RESEND_API_KEY: 'test' })
  assert.equal((await ana.post('/reports/test', { kind: 'weekly', edition: 'board' })).status, 403)
  await mail(yes, async (sent) => {
    const tries = await Promise.all(Array.from({ length: 8 }, () => head.post('/reports/test', { kind: 'monthly', edition: 'board' })))
    assert.deepEqual([tries.filter((reply) => reply.status === 200).length, tries.filter((reply) => reply.status === 429).length], [5, 3])
    assert.ok(sent.every((entry) => entry.to === 'head@proto.test' && entry.subject.startsWith('[Test] ')))
    assert.equal(sent.length, 5)
  })
  assert.equal(count('SELECT COUNT(*) FROM report_runs'), 0)
})

test('nothing is cleared by itself until leadership says so, and then only what’s past its time', async () => {
  const { ana, head, admin, env, exec, count, event } = await scoutingTeam()
  const [old, fresh] = [await person(ana), await person(ana)]
  ok(await ana.post(`/tracks/${old.builder.id}/conversations`, { kind: 'call', happenedOn: day(-1), body: 'Old words' }), 201)
  ok(await ana.post(`/tracks/${fresh.builder.id}/conversations`, { kind: 'call', happenedOn: day(-1), body: 'New words' }), 201)
  ok(await ana.patch(`/tracks/${old.builder.id}`, { version: 1, state: 'closed', closeReason: 'inactive' }))
  const night = event('Night 1', day(-1))
  ok(await head.put(`/events/${night}/checkin`, {}))
  ok(await head.post(`/events/${night}/walk-ins`, { name: 'Passing Guest', email: 'guest@bu.edu', evidence: 'door' }), 201)
  const before = ok(await head.get(`/scouts/ana@proto.test?month=${month}`)).item.cards[0].actual
  exec(`UPDATE scout_tracks SET updated_at = '2020-01-01 00:00:00' WHERE id = ${old.builder.id};
    UPDATE scout_conversations SET happened_on = '2020-01-01' WHERE track_id = ${fresh.builder.id};
    UPDATE event_participation SET created_at = '2020-01-01 00:00:00'`)
  const night3 = new Date(`${day(0)}T07:17:00Z`)
  await hourly(env, night3)
  assert.equal(count('SELECT COUNT(*) FROM scout_tracks'), 2)
  assert.equal((await head.get('/retention')).status, 403)
  const { item } = ok(await admin.get('/retention'))
  assert.deepEqual([item.settings.automatic, item.due], [false, { closed: 1, notes: 1, checkins: 1 }])
  ok(await admin.put('/settings/retention', { version: 0, value: { ...item.settings, automatic: true, checkinMonths: 0 } }), 204)
  await hourly(env, night3)
  assert.equal(count('SELECT COUNT(*) FROM scout_tracks'), 1)
  assert.equal(count("SELECT COUNT(*) FROM scout_conversations WHERE body LIKE '%words%'"), 0)
  // Kept for good: 0 months.
  assert.equal(count("SELECT COUNT(*) FROM event_participation WHERE walk_in_label = 'Passing Guest'"), 1)
  // The month's number is what it was.
  assert.equal(ok(await head.get(`/scouts/ana@proto.test?month=${month}`)).item.cards[0].actual, before)
  ok(await admin.put('/settings/retention', { version: 1, value: { automatic: false, closedMonths: 24, notesMonths: 24, checkinMonths: 12 } }), 204)
  assert.deepEqual(ok(await admin.post('/retention/clear')).item.due, { closed: 0, notes: 0, checkins: 0 })
  assert.equal(count("SELECT COUNT(*) FROM event_participation WHERE walk_in_email IS NOT NULL OR walk_in_label = 'Passing Guest'"), 0)
})

test('the access review matches what each person can really do, and keeps names out of the changes', async () => {
  const { admin, head, ana, exec, raw } = await scoutingTeam()
  const maya = await person(ana, ['prospect'], { name: 'Maya Secret' })
  ok(await head.patch(`/tracks/${maya.prospect.id}`, { version: 1, visibility: 'restricted' }))
  assert.equal((await head.get('/access-review')).status, 403)
  const { item } = ok(await admin.get('/access-review'))
  const sees = Object.fromEntries(item.people.map((row: { person: { email: string }; sees: string }) => [row.person.email, row.sees]))
  assert.deepEqual(
    [sees['owner@proto.test'], sees['admin@proto.test'], sees['head@proto.test'], sees['plain@proto.test'], sees['board@proto.test']],
    ['Every record, and all settings', 'Every record, and all settings', 'Every record', 'Nothing', 'Totals and announcements'],
  )
  assert.match(sees['ana@proto.test'], /Their own in full/)
  assert.match(sees['reviewer@proto.test'], /Only what they review/)
  const said = item.changes.map((row: { text: string }) => row.text)
  assert.ok(said.includes('Restricted a prospect') && said.some((text: string) => text.includes('ana@proto.test')))
  assert.doesNotMatch(JSON.stringify(item), /Maya/)
  // Taking a role away is written down, whichever part of the portal did it.
  exec("DELETE FROM role_holders WHERE email = 'ana@proto.test'")
  assert.equal((raw.prepare("SELECT from_value FROM scout_history WHERE entity = 'access' AND action = 'taken'").get() as { from_value: string }).from_value, 'ana@proto.test')
  assert.equal((await ana.get('/people')).status, 403)
})

test('a copy of what’s held is an admin’s to make, is written down, and erasing says where a name is left', async () => {
  const { admin, head, ana, count } = await scoutingTeam()
  const maya = await person(ana, ['prospect'], { name: 'Maya Brooks', email: 'maya@bu.edu' })
  ok(await ana.post(`/tracks/${maya.prospect.id}/conversations`, { kind: 'call', happenedOn: day(-1), body: 'Wants a mentor' }), 201)
  ok(await ana.post('/requests', { type: 'general', title: 'Help with Maya Brooks', to: 'ben@proto.test' }), 201)
  assert.equal((await head.get(`/people/${maya.id}/copy`)).status, 403)
  const copy = ok(await admin.get(`/people/${maya.id}/copy`))
  assert.equal(copy.person[0].email, 'maya@bu.edu')
  assert.equal(copy.conversations[0].body, 'Wants a mentor')
  assert.equal(count("SELECT COUNT(*) FROM scout_history WHERE action = 'copied'"), 1)
  const { mentions } = ok(await admin.post(`/people/${maya.id}/erase`, { confirmName: 'Maya Brooks' }))
  assert.deepEqual(mentions.map((row: { where: string }) => row.where), ['Request'])
  assert.equal((await admin.get(`/people/${maya.id}/copy`)).status, 404)
})
