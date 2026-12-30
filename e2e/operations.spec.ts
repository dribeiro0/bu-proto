import { expect, test } from '@playwright/test'
import { as, day, dialog } from './people'

// Scouting in a real browser on a real local D1: check-in, content, the team view and campus.
// Who may do what is covered case by case in worker/routes/scouting/*.test.ts; here it's that the
// screens work and agree. Tests run in order on one database, and later ones use what earlier ones made.

test('check-in: a form’s answers import, and a walk-in gets matched', async ({ browser }) => {
  const page = await as(browser, 'community')
  await page.goto('/admin/scouting/directory')
  await page.getByLabel('Event', { exact: true }).selectOption({ label: await page.getByRole('option', { name: /Spring Build Night 2/ }).innerText() })
  await page.getByRole('button', { name: 'Event check-in' }).click()
  const sheet = dialog(page, 'Spring Build Night 2')
  await sheet.getByRole('button', { name: 'Open check-in' }).click()
  await sheet.getByRole('button', { name: 'Form and helpers' }).click()
  await dialog(page, 'Form and helpers').getByLabel('Google Form link').fill('https://forms.gle/example')
  await dialog(page, 'Form and helpers').getByRole('button', { name: 'Save' }).click()
  await expect(sheet.getByRole('img', { name: /QR code/ })).toBeVisible()

  const [year, month, date] = day(-1).split('-').map(Number)
  await sheet.getByRole('button', { name: 'Import' }).click()
  const load = dialog(page, 'Import')
  await load.getByLabel('The CSV file').setInputFiles({ name: 'answers.csv', mimeType: 'text/csv', buffer: Buffer.from(`Timestamp,Full name,Email address\n${month}/${date}/${year} 18:04:12,Sam Ito,sam@example.com\n`) })
  await load.getByRole('button', { name: 'Preview' }).click()
  await expect(load.getByText('What this would do')).toBeVisible()
  await load.getByRole('button', { name: 'Import' }).click()
  await expect(load.getByText('Imported')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(sheet.getByText('Not matched to a person').first()).toBeVisible()
  await sheet.getByRole('button', { name: 'Add to People' }).click()
  await expect(sheet.getByRole('button', { name: 'Match' })).toHaveCount(0)
})

test('content is reviewed by someone else and published by a publisher', async ({ browser }) => {
  const [ana, reviewer, publisher] = [await as(browser, 'ana'), await as(browser, 'reviewer'), await as(browser, 'publisher')]
  await ana.goto('/admin/scouting/content')
  await ana.getByRole('button', { name: 'Link Trov artifact' }).click()
  const form = dialog(ana, 'Link Trov artifact')
  await form.getByLabel('Title').fill('Build Night recap')
  await form.getByLabel('Trov ticket or artifact').fill('58')
  await form.getByRole('button', { name: 'Submit for review' }).click()
  await expect(dialog(ana, 'Build Night recap').getByRole('link', { name: 'Trov #58' })).toHaveAttribute('href', /trov\.dev/)
  await expect(dialog(ana, 'Build Night recap').getByRole('button', { name: 'Approve' })).toHaveCount(0)

  await reviewer.goto('/admin/scouting/content')
  await reviewer.getByRole('button', { name: 'Build Night recap' }).click()
  await dialog(reviewer, 'Build Night recap').getByRole('button', { name: 'Approve' }).click()
  await dialog(reviewer, 'Approve this version').getByRole('button', { name: 'Approve' }).click()
  await expect(dialog(reviewer, 'Build Night recap').getByRole('button', { name: 'Mark published' })).toHaveCount(0)

  await publisher.goto('/admin/scouting/content')
  await publisher.getByRole('button', { name: 'Build Night recap' }).click()
  await dialog(publisher, 'Build Night recap').getByRole('button', { name: 'Mark published' }).click()
  await dialog(publisher, 'Mark as published').getByRole('button', { name: 'Mark published' }).click()
  await expect(dialog(publisher, 'Build Night recap').getByText('Published', { exact: true }).first()).toBeVisible()
})

test('the Head runs the team view: targets, announcements, settings and a report', async ({ browser }) => {
  const page = await as(browser, 'head')
  await page.goto('/admin/scouting?view=team')
  await page.getByRole('button', { name: 'Edit targets' }).click()
  await dialog(page, /^Targets for/).getByLabel('Builders discovered').fill('30')
  await dialog(page, /^Targets for/).getByRole('button', { name: 'Save targets' }).click()
  await expect(page.getByText(/\/ 30/)).toBeVisible()
  await page.getByRole('button', { name: 'Post announcement' }).click()
  await dialog(page, 'Post announcement').getByLabel('Title').fill('Spring scouting priorities')
  await dialog(page, 'Post announcement').getByLabel('Message').fill('Meaningful conversations first.')
  await dialog(page, 'Post announcement').getByRole('button', { name: 'Post' }).click()
  await expect(page.getByRole('heading', { name: 'Spring scouting priorities' })).toBeVisible()
  await page.getByRole('button', { name: 'Reports', exact: true }).click()
  await page.getByRole('button', { name: 'Delivery settings' }).first().click()
  const schedule = dialog(page, 'Weekly digest')
  await schedule.getByLabel('Add someone by portal email').fill('board@example.com')
  await schedule.getByLabel('Add someone by portal email').press('Enter')
  await schedule.getByRole('button', { name: 'Save settings' }).click()
  await expect(page.getByText(/Mondays.*2 on the list/)).toBeVisible()
  await page.getByRole('button', { name: 'Preview' }).first().click()
  const report = dialog(page, /^Scouting digest/)
  await report.getByRole('button', { name: 'Board’s edition' }).click()
  await expect(report).not.toContainText('Leo Martins')
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  await expect(dialog(page, 'Scouting settings').getByText('A president or admin changes these.')).toBeVisible()
})

test('campus: an organization and a collaboration', async ({ browser }) => {
  const page = await as(browser, 'ana')
  await page.goto('/admin/scouting')
  await page.getByRole('button', { name: 'Add record' }).click()
  const add = dialog(page, 'Add record')
  await add.getByRole('button', { name: 'Campus organization' }).click()
  await add.getByLabel('Organization', { exact: true }).selectOption({ label: 'Student Robotics Society' })
  await add.getByRole('button', { name: 'Add', exact: true }).click()
  const record = dialog(page, 'Student Robotics Society')
  await record.getByRole('button', { name: 'Add person' }).click()
  const person = dialog(page, 'Add a person')
  await person.getByRole('combobox').fill('Maya')
  await person.getByRole('option', { name: /Maya Brooks/ }).click()
  await person.getByLabel('Their part').fill('President')
  await person.getByRole('button', { name: 'Add', exact: true }).click()
  await expect(record.getByText('President')).toBeVisible()
})

test('it works on a phone, with nothing wider than the screen', async ({ browser }) => {
  const page = await as(browser, 'ana', { viewport: { width: 375, height: 740 } })
  for (const path of ['', '?view=team', '/directory', '/directory?list=campus&scope=team', '/directory?list=engagement&scope=team', '/directory?list=opportunities&scope=team', '/content?scope=team', '/scouts']) {
    await page.goto(`/admin/scouting${path}`)
    await expect(page.getByRole('main').getByText('Loading…')).toHaveCount(0)
    await page.waitForLoadState('networkidle')
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), path).toBeLessThanOrEqual(0)
  }
})
