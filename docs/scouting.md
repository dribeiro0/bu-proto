# Talent Scouting

A section of the portal at `/admin/scouting` for finding builders and founders, keeping up with them, and connecting them to events, people and opportunities. Four pages: Dashboard, Directory, Content & Wins, Scouts.

It ships **switched off**. Nothing answers, runs or shows until `SCOUTING_ENABLED` is `"on"` in `wrangler.jsonc`.

## Look around

```
npm run demo:scouting     # made-up people in a throwaway local database
npm test                  # includes the API tests
npm run test:e2e          # browser tests, on installed Chrome
npm run stress:scouting   # 3,000 builders, 30 people at once, and 25 presses at the same moment
```

## Where things are

| | |
|---|---|
| `shared/scouting.ts` | Stages, labels, inputs, response shapes, default settings |
| `worker/routes/scouting/` | The API, under `/api/admin/scouting` |
| `worker/lib/scouting/access.ts` | Who may see and do what. Every list's SQL filter comes from here |
| `worker/lib/scouting/commit.ts` | The only way Scouting writes: change, then history, then the rest, in one batch |
| `worker/lib/scouting/metrics.ts` | What each number counts |
| `worker/lib/scouting/jobs.ts` | The hourly job: reports, reminders |
| `src/admin/scouting/` | The pages. `tones.ts` says what each color means |
| `migrations/0035` to `0042` | Its tables |

## Who gets in

A president sets **Talent Scouting** (Scout or Head of Scouting) and **Scouting content** (reviewer or publisher) on a role, on the Roles page. The migrations give nobody anything. Presidents and admins have full access.

- **Scouts** see everyone's builders and team-visible prospects in summary. Notes, conversations, fit and opportunities open only for people they look after.
- **The Head** opens every record, reassigns, sets targets, runs reports, and can restrict a prospect so only its scouts know it exists.
- **The board** gets totals and announcements. Groups under 5 aren't given exactly.
- **Community** runs event check-in, and can name helpers for one event.

Scouting settings (on the Dashboard) change most of this without a deploy, including which opportunities need a review and who gives it. Only presidents and admins change permissions and review rules.

Rules that aren't settings: nobody approves their own opportunity or content; a transfer needs the recipient or the Head, either one; nothing goes out without consent for that channel; an approval or a referral never gives anyone access to anything.

## Switching it on

1. Review who has full access on the Access page. They'll be able to open every scouting record.
2. Agree the privacy policy text and how long notes are kept. The current policy doesn't cover scouting notes, attendance or scoring.
3. Apply the migrations to the preview database and try it there.
4. Note a D1 restore point, then deploy. `npm run deploy` applies the migrations first, then the code.
5. Set the roles, then set `SCOUTING_ENABLED` to `"on"` and deploy again.
6. Turn on reports under Dashboard, Team overview, Delivery settings. Both start paused, with nobody on them.

## Rolling back

- **Anything wrong:** set `SCOUTING_ENABLED` to `"off"` and deploy. The data stays.
- **The code:** redeploy the version before. The new tables can stay where they are.
- **One limit:** `0035` lets a contact have no email. Once someone without one exists, code from before this change can fail on them, so give them an email or remove them before going back that far.
- **A D1 restore** also undoes every sign-up since, so it's the last resort.

## Event check-in

The working plan: Luma says who registered, and each event's own Google Form says who came.

1. Directory, Engagement, pick the event, Event check-in, Open.
2. Form and helpers: paste the form's link. Its QR code appears.
3. Afterwards, Import: the form's CSV, Luma's guest list, or RSVPs from our own site. Preview first. Importing twice is safe.
4. Settle anything under "Needs a person to decide", then close check-in.

To have answers arrive as they're sent, set a long random `CHECKIN_HOOK_SECRET` (`wrangler secret put CHECKIN_HOOK_SECRET`) and add this to the form (Extensions, Apps Script), with a trigger for On form submit. The event's code is on its check-in page.

```js
const CODE = 'the event’s code'
function onSubmit(e) {
  const answers = Object.fromEntries(e.response.getItemResponses().map((r) => [r.getItem().getTitle(), r.getResponse()]))
  UrlFetchApp.fetch('https://proto.boston/api/scouting/checkin', {
    method: 'post',
    contentType: 'application/json',
    headers: { Authorization: 'Bearer ' + PropertiesService.getScriptProperties().getProperty('SECRET') },
    payload: JSON.stringify({ code: CODE, responseId: e.response.getId(), name: answers['Full name'] || '', email: e.response.getRespondentEmail() || answers['Email'] || '', submittedAt: e.response.getTimestamp().toISOString() }),
  })
}
```

A form can't prove someone was in the room: anyone with the link can answer it. Answers from another day are held for a person to decide.

## Uploads

Off until a private R2 bucket is bound as `SCOUT_MEDIA`. Until then, submissions link to files or Trov artifacts. Files are only ever served through a route that checks who's asking.

## Not yet confirmed

Built and tested with made-up data. These need a real check:

- The column names in Luma's guest export and Google Forms' CSV (`COLUMNS` in `worker/lib/scouting/attendance.ts`)
- The Apps Script above, on a real form
- Sending reports through Resend. "Accepted" means Resend took it, not that it arrived
- R2 uploads against a real bucket
- Which Cloudflare plan the site is on. Every page fits the free plan's 50 database queries, but importing a long check-in list and sending reports need the paid plan's limit
- The migrations' triggers on the live D1 (they pass on the local one)
- Trov: there's no documented way to read its tickets, so they're linked by hand. `WorkSource` in `worker/lib/scouting/trov.ts` is where a sync would go

## Still to decide

What counts as an engaged builder, the Fit Meter's criteria and weights, who reviews which opportunities, how long notes are kept, and what history people see. The first three are settings.
