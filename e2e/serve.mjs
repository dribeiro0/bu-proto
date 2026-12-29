// A dev server on a fresh local database: real migrations, made-up people. Never touches the
// database `npm run dev` uses, and nothing here can reach a deployed one.
import { execFileSync, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'

const PORT = process.env.PORT ?? '5199'
const state = `.wrangler/e2e-${PORT}`
rmSync(state, { recursive: true, force: true })
mkdirSync(state, { recursive: true })
const run = (...args) => execFileSync(process.execPath, ['node_modules/wrangler/bin/wrangler.js', 'd1', ...args, '--local', '--persist-to', state], { stdio: ['ignore', 'ignore', 'inherit'], env: { ...process.env, CI: '1' } })

const team = [
  ['head', 'Hana Cole', 'team', 'head', ''],
  ['ana', 'Ana Reyes', 'team', 'scout', ''],
  ['ben', 'Ben Osei', 'team', 'scout', ''],
  ['board', 'Bea Lund', 'board', '', ''],
  ['community', 'Cam Diaz', 'board', '', ''],
  ['reviewer', 'Rui Costa', 'team', '', 'reviewer'],
  ['publisher', 'Pia Novak', 'team', '', 'publisher'],
  ['admin', 'Ada Park', 'admin', '', ''],
  ['plain', 'Pat Moss', 'team', '', ''],
  ['cleo', 'Cleo Marsh', 'team', 'scout', ''],
  ['dev', 'Dev Shah', 'team', 'scout', ''],
]
const day = (days) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10)
const sql = [
  'DELETE FROM events;',
  ...team.flatMap(([id, name, level, scouting, content], index) => [
    `INSERT INTO admins (email, added_by, level, areas) VALUES ('${id}@example.com', 'e2e', '${level}', '${id === 'community' ? 'community' : ''}');`,
    `INSERT INTO admin_sessions (token_hash, email, google_sub, name, expires_at) VALUES ('${createHash('sha256').update(`e2e-${id}`).digest('hex')}', '${id}@example.com', 'e2e-${id}', '${name}', datetime('now', '+7 days'));`,
    ...(scouting || content ? [`INSERT INTO roles (id, title, tier, scouting, content_access, published) VALUES (${900 + index}, 'E2E ${id}', 'team', '${scouting}', '${content}', 0);`, `INSERT INTO role_holders (role_id, email) VALUES (${900 + index}, '${id}@example.com');`] : []),
  ]),
  ...[['ana', 'Founders and hackathon regulars'], ['ben', 'Developer tools and open source'], ['cleo', 'Campus clubs and content'], ['dev', 'Hardware and robotics']].map(([id, line]) => `INSERT INTO profiles (email, headline, updated_by) VALUES ('${id}@example.com', '${line}', 'e2e');`),
  ...[[-7, 1], [-1, 2], [6, 3]].map(([days, n]) => `INSERT INTO events (kind, title, date, time, place, placeholder) VALUES ('Build Night', 'Spring Build Night ${n}', '${day(days)}', '6 PM', 'Spark!', 0);`),
  `INSERT INTO orgs (name, kind, created_by) VALUES ('Student Robotics Society', 'campus', 'e2e');`,
  `INSERT INTO members (name, email, year, track, unsubscribe_token) VALUES ('Maya Brooks', 'maya@example.com', 'Junior', 'Founder', 'e2e-maya');`,
]
// The stress test's thousands of rows (e2e/stress.mjs).
if (process.env.BULK_SQL) sql.push(process.env.BULK_SQL)
writeFileSync(`${state}/seed.sql`, sql.join('\n'))
run('migrations', 'apply', 'DB')
run('execute', 'DB', `--file=${state}/seed.sql`)

const vite = spawn(process.execPath, ['node_modules/vite/bin/vite.js', '--port', PORT, '--strictPort'], { stdio: 'inherit', env: { ...process.env, PROTO_STATE_DIR: state } })
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => vite.kill())
vite.on('exit', (code) => process.exit(code ?? 0))
