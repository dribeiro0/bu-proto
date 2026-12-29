// Scouting with something in it, to click around: `npm run demo:scouting`, then open the link it prints.
// Everyone is made up, and it all lives in a throwaway local database.
import { spawn } from 'node:child_process'

const PORT = process.env.PORT ?? '5190'
const origin = `http://localhost:${PORT}`
const server = spawn(process.execPath, ['e2e/serve.mjs'], { stdio: 'inherit', env: { ...process.env, PORT } })
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => server.kill())

const day = (days) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10)
const month = day(0).slice(0, 7)
async function call(who, method, path, body) {
  const response = await fetch(`${origin}/api/admin/scouting${path}`, { method, headers: { Origin: origin, Cookie: `__Host-proto_session=e2e-${who}`, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) })
  const text = await response.text()
  if (!response.ok) throw new Error(`${method} ${path}: ${response.status} ${text}`)
  return text ? JSON.parse(text) : null
}
async function add(who, name, stages, more = {}) {
  const { item } = await call(who, 'POST', '/people', { name, tracks: Object.keys(stages), ...more })
  for (const [kind, stage] of Object.entries(stages)) if (item[kind].stage !== stage) await call(who, 'PATCH', `/tracks/${item[kind].id}`, { version: 1, stage })
  return item
}
async function score(who, track, key, ratings) {
  const { items } = await call(who, 'GET', '/fit/profiles')
  const profile = items.find((entry) => entry.key === key)
  await call(who, 'POST', `/tracks/${track.id}/fit`, { versionId: profile.versionId, answers: profile.criteria.map((criterion, index) => (ratings[index] === null ? { criterionId: criterion.id, rating: null } : { criterionId: criterion.id, rating: ratings[index], evidenceKind: 'link', evidenceUrl: 'https://example.com/project', observedOn: day(-3) })) })
}

for (let tries = 0; ; tries++) {
  if (await fetch(`${origin}/api/content/events`).then((response) => response.ok, () => false)) break
  if (tries > 120) throw new Error('The server didn’t start.')
  await new Promise((resolve) => setTimeout(resolve, 500))
}
const avery = await add('ana', 'Avery Chen', { builder: 'conversation' }, { project: 'Campus accessibility tool', source: 'Hackathon', email: 'avery@example.com', nextStep: 'Send Build Night invitation', nextDue: day(2) })
const maya = await add('ana', 'Maya Brooks', { builder: 'engaged', prospect: 'opportunity_identified' }, { personKey: 'm1', project: 'Early-stage climate startup', source: 'Referral', nextStep: 'Discuss mentor introduction', nextDue: day(-1) })
const noah = await add('ben', 'Noah Silva', { builder: 'contacted', prospect: 'researching' }, { project: 'Open-source networking project', source: 'GitHub', nextStep: 'Follow up on project', nextDue: day(4) })
const amara = await add('ana', 'Amara Reed', { builder: 'invited' }, { project: 'Exploring a campus project', source: 'Classmate', nextStep: 'Check event RSVP', nextDue: day(6) })
await add('head', 'Nina Patel', { builder: 'discovered' }, { project: 'Student hardware prototype', source: 'Club demo', ownerEmail: null })
const leo = await add('ben', 'Leo Martins', { prospect: 'referral_review' }, { project: 'Developer tools venture', source: 'Referral', nextStep: 'Review founder referral', nextDue: day(3) })
await score('ana', avery.builder, 'build_night', [100, 75, 75, 75])
await score('ana', maya.builder, 'build_night', [75, 100, null, 50])
await score('ana', maya.prospect, 'founder', [75, 100, null, 75])
await score('ben', noah.builder, 'build_night', [75, 50, null, 25])
await score('ana', amara.builder, 'build_night', [25, 50, 50, null])
await score('ben', leo.prospect, 'founder', [100, 75, 75, 100])

const { items: events } = await call('ana', 'GET', '/events')
const [next, last, first] = events
for (const [event, person, status] of [[first, maya, 'attended'], [last, maya, 'attended'], [last, avery, 'attended'], [last, amara, 'no_show'], [next, avery, 'registered'], [next, amara, 'invited']]) await call('ana', 'POST', '/engagement', { eventId: event.id, contactId: person.id, status, evidence: status === 'attended' ? 'Check-in form' : '' })
await call('ana', 'POST', `/tracks/${maya.prospect.id}/conversations`, { kind: 'coffee', happenedOn: day(-2), body: 'Would like to find a technical mentor.' })
const step = async (who, id, version, body) => call(who, 'POST', `/opportunities/${id}/step`, { version, ...body })
const deal = async (who, track, type, title) => {
  const { item } = await call(who, 'POST', '/opportunities', { trackId: track.id, type, title, dueOn: day(8) })
  await call(who, 'POST', `/opportunities/${item.id}/interest`, { version: 1, interest: 'confirmed', scope: 'One introduction', on: day(-1) })
  return item.id
}
const mentor = await deal('ana', maya.prospect, 'mentorship', 'Technical mentor introduction')
await step('ana', mentor, 2, { step: 'arrange' })
await step('ana', mentor, 3, { step: 'connect', on: day(0), outcome: 'Meeting every two weeks', evidenceKind: 'meeting', evidenceText: 'First call done' })
await step('ben', await deal('ben', leo.prospect, 'vc_introduction', 'Investor introduction'), 2, { step: 'request_review' })
await call('ana', 'POST', '/opportunities', { trackId: maya.prospect.id, type: 'founders_circle', title: 'Founders Circle referral' })

await call('ana', 'POST', '/campus', { kind: 'organization', title: 'Student Robotics Society', project: 'Hardware builder community', nextStep: 'Plan joint Build Night', nextDue: day(5) })
await call('ana', 'POST', '/campus', { kind: 'collaboration', title: 'Accessibility × Hardware', project: 'Explore a hardware collaboration' })
await call('ben', 'POST', '/requests', { type: 'review', title: 'Review founder opportunity', to: 'ana@example.com', context: 'Could you review the stated support needs?', dueOn: day(3), record: { kind: 'track', id: leo.prospect.id } })
await call('ana', 'POST', '/requests', { type: 'handoff', title: 'Take on Amara Reed', to: 'ben@example.com', record: { kind: 'track', id: amara.builder.id } })
await call('ben', 'POST', '/content', { title: 'Build Night recap', kind: 'video', channel: 'instagram', assets: [{ kind: 'trov', reference: '58' }] })
const { item: win } = await call('ana', 'POST', '/content', { title: 'Accessibility project win', kind: 'win_nomination', channel: 'wins_wall', contactId: avery.id })
await call('head', 'POST', `/content/${win.id}/step`, { version: 1, step: 'approve', consentNeeded: true })
for (const [email, targets] of [[null, { builders_discovered: 30, conversations: 16, event_invitations: 20, connections_made: 8 }], ['ana@example.com', { builders_discovered: 15, conversations: 8, event_invitations: 10, connections_made: 1 }], ['ben@example.com', { builders_discovered: 15 }]]) await call('head', 'PUT', '/targets', { month, scoutEmail: email, targets })
await call('head', 'POST', '/posts', { kind: 'announcement', title: 'Spring scouting priorities', body: 'Meaningful builder conversations, Build Night participation and confirmed support needs. Check the directory before contacting someone.' })
await call('ben', 'POST', '/posts', { kind: 'team_note', body: 'Record the next step and source whenever you add a prospect.' })
await call('head', 'POST', '/objectives', { month, title: 'Discover student builders', detail: 'Meet students working on projects and invite them to spring events.', ownerEmail: 'ana@example.com', dueOn: day(2) })
await call('head', 'POST', '/objectives', { month, title: 'Community scouting', detail: 'Bring builders into the room.', ownerEmail: null })
console.log(`\nReady: ${origin}/admin/scouting\nSign in with the button for full access. To be someone else, run this in the browser's console and reload\n(head, ana, ben, board, community, reviewer, publisher, plain):\n  document.cookie = '__Host-proto_session=e2e-head; path=/; secure'\n`)
