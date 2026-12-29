import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { day, ok, person, scoutingTeam, today } from '../../test/scouting.ts'

// Found in the security review, each kept as a test, and a sweep over every route there is.

const ROUTES = readdirSync(import.meta.dirname)
  .filter((file) => !file.includes('.test.'))
  .flatMap((file) => [...readFileSync(join(import.meta.dirname, file), 'utf8').matchAll(/^app\.(get|post|put|patch|delete)\('([^']+)'/gm)].map(([, method, path]) => ({ method: method.toUpperCase(), path })))

test('every route refuses someone signed out, another site, and a teammate with no part in Scouting', async () => {
  assert.ok(ROUTES.length > 75, String(ROUTES.length))
  const { request, plain, ana } = await scoutingTeam()
  await person(ana, ['builder', 'prospect'])
  // What someone with no role may ask: who am I, my own notifications, and events they help at (none).
  const open = new Set(['GET /notifications', 'POST /notifications/read', 'GET /events'])
  for (const { method, path } of ROUTES) {
    const url = path.replace(':kind/:target', 'org/1').replace(':email', 'ana@proto.test').replace(':kind', 'weekly').replace(':key', path.includes('settings') ? 'general' : 'build_night').replace(/:\w+/g, '1')
    const name = `${method} ${path}`
    const init = { method, ...(method !== 'GET' && { headers: { Origin: 'https://proto.test' } }) }
    assert.equal((await request(`/api/admin/scouting${url}`, init)).status, 401, name)
    if (method !== 'GET') assert.equal((await request(`/api/admin/scouting${url}`, { method, headers: { Origin: 'https://evil.test' } })).status, 403, name)
    if (open.has(name)) continue
    const call = { GET: plain.get, POST: plain.post, PUT: plain.put, PATCH: plain.patch, DELETE: plain.del }[method]!
    const { status, body } = await call(url, method === 'GET' ? undefined : {})
    // 400 is a body turned away before anything's looked up. Never a yes, and never a crash.
    assert.ok([400, 403, 404, 503].includes(status), `${name}: ${status} ${JSON.stringify(body)}`)
  }
})

test('odd input is refused or stored as text, never run and never a crash', async () => {
  const { ana, head, count } = await scoutingTeam()
  const nasty = `Robert'); DROP TABLE scout_tracks;--<img src=x onerror=alert(1)>`
  const item = await person(ana, ['builder'], { name: nasty, source: nasty })
  assert.equal(ok(await ana.get(`/people?q=${encodeURIComponent(nasty)}&source=${encodeURIComponent(nasty)}`)).items[0].name, nasty)
  for (const path of [`/people?profile=${encodeURIComponent("x' OR 1=1--")}&stage='&sort='&page=-1`, "/records?owner=x'--", "/campus?q=%25'&stage='", "/engagement?event='&status='", "/opportunities?type='&status='", "/targets?month=2026-13&scout='", '/people/1e9', '/people/-1', "/scouts/x'--"]) assert.ok((await ana.get(path)).status < 500, path)
  for (const url of ['javascript:alert(1)', 'http://plain.test', 'data:text/html,x', '//evil.test']) assert.equal((await ana.post(`/tracks/${item.builder.id}/artifacts`, { label: 'x', url })).status, 400, url)
  ok(await head.post('/posts', { kind: 'announcement', title: nasty, body: nasty }), 201)
  assert.doesNotMatch(ok(await head.get('/reports/preview?kind=weekly')).html, /<img/)
  assert.equal(count('SELECT COUNT(*) FROM scout_tracks'), 1)
})

test('having a collaborator ask doesn’t let someone approve their own', async () => {
  const { ana, head, admin } = await scoutingTeam()
  const maya = await person(head, ['prospect'])
  ok(await head.put(`/tracks/${maya.prospect.id}/collaborators/ana@proto.test`))
  const { id } = ok(await head.post('/opportunities', { trackId: maya.prospect.id, type: 'vc_introduction', title: 'Meet Acme' }), 201).item
  ok(await head.post(`/opportunities/${id}/interest`, { version: 1, interest: 'confirmed', scope: 'x', on: today }))
  ok(await ana.post(`/opportunities/${id}/step`, { version: 2, step: 'request_review' }))
  assert.equal((await head.post(`/opportunities/${id}/step`, { version: 3, step: 'approve' })).status, 403)
  ok(await admin.post(`/opportunities/${id}/step`, { version: 3, step: 'approve' }))
})

test('a file added after a reviewer opened it stops their approval', async () => {
  const { ana, reviewer, env } = await scoutingTeam()
  Object.assign(env, { SCOUT_MEDIA: { put: async (_key: string, body: ReadableStream) => ({ size: (await new Response(body).arrayBuffer()).byteLength }), delete: async () => {} } })
  const { id, version } = ok(await ana.post('/content', { title: 'Photo', kind: 'photo', channel: 'other' }), 201).item
  // A name that doesn't decode is no reason to fall over.
  ok(await ana.post(`/content/${id}/files`, 'RIFF0000WEBPdata', { 'Content-Type': 'image/webp', 'X-File-Name': '%E0%A4%A' }), 201)
  assert.equal((await reviewer.post(`/content/${id}/step`, { version, step: 'approve', consentNeeded: false })).status, 409)
})

test('a member’s email can’t be used to turn someone into them', async () => {
  const { ana, raw } = await scoutingTeam()
  raw.prepare("INSERT INTO members (name, email, year, track, unsubscribe_token) VALUES ('Real Member', 'real@bu.edu', 'Junior', 'x', 't')").run()
  const maya = await person(ana)
  assert.equal((await ana.patch(`/people/${maya.id}`, { version: 1, email: 'real@bu.edu' })).status, 409)
  ok(await ana.patch(`/people/${maya.id}`, { version: 1, email: 'maya@bu.edu' }))
})

test('being told to wait for the Head doesn’t say a restricted prospect exists', async () => {
  const { ana, ben, head } = await scoutingTeam()
  const [open, hidden] = [await person(ana), await person(ana, ['builder', 'prospect'])]
  ok(await head.patch(`/tracks/${hidden.prospect.id}`, { version: 1, visibility: 'restricted' }))
  const [a, b] = [await ben.post('/people', { personKey: `c${open.id}`, tracks: ['prospect'] }), await ben.post('/people', { personKey: `c${hidden.id}`, tracks: ['prospect'] })]
  assert.deepEqual([a.status, a.body], [b.status, b.body])
  assert.equal(a.status, 202)
})

test('totals don’t give away restricted prospects, and private invitations stay private', async () => {
  const { ana, ben, head, community, event } = await scoutingTeam()
  const leo = await person(ana, ['prospect'])
  ok(await head.patch(`/tracks/${leo.prospect.id}`, { version: 1, visibility: 'restricted' }))
  ok(await ana.post('/opportunities', { trackId: leo.prospect.id, type: 'other', title: 'x' }), 201)
  const night = event('Night 1', day(3))
  ok(await ana.post('/engagement', { eventId: night, contactId: leo.id, status: 'invited' }), 201)
  assert.match(ok(await ben.get('/reports/preview?kind=weekly')).html, /0 prospects/)
  assert.equal(ok(await ben.get('/dashboard?view=team')).dashboard.outcomes.openOpportunities, 0)
  ok(await community.put(`/events/${night}/checkin`, {}))
  assert.equal(ok(await community.get(`/events/${night}/checkin`)).item.rows.length, 0)
  ok(await ben.post('/people', { name: 'Someone else', tracks: ['builder'] }), 201)
  // The Head adds a builder track: the earlier invitation still isn't everyone's to see.
  ok(await head.post('/people', { personKey: `c${leo.id}`, tracks: ['builder'] }), 201)
  assert.deepEqual(ok(await ben.get(`/people/${leo.id}`)).item.engagement, [])
})

test('a helper sees who’s here, not what scouts wrote', async () => {
  const { ana, plain, community, event } = await scoutingTeam()
  const maya = await person(ana)
  const night = event('Night 1', day(-1))
  ok(await ana.post('/engagement', { eventId: night, contactId: maya.id, status: 'attended', evidence: 'Told me about her visa' }), 201)
  ok(await community.put(`/events/${night}/checkin`, { helpers: ['plain@proto.test'] }))
  assert.doesNotMatch(JSON.stringify(ok(await plain.get(`/events/${night}/checkin`))), /visa/)
})

test('a scout who leaves keeps nothing, and the Head sees who needs someone', async () => {
  const { ana, head, exec } = await scoutingTeam()
  const maya = await person(ana, ['builder'], { nextStep: 'Call' })
  exec("DELETE FROM role_holders WHERE email = 'ana@proto.test'")
  assert.equal((await ana.get(`/people/${maya.id}`)).status, 404)
  assert.ok(ok(await head.get('/dashboard')).dashboard.queue.some((item: { kind: string }) => item.kind === 'unassigned'))
})
