import type { Browser, Page } from '@playwright/test'

// Signing in as one of the made-up team in e2e/serve.mjs, by the session it seeded.

type Who = 'head' | 'ana' | 'ben' | 'board' | 'community' | 'reviewer' | 'publisher' | 'admin' | 'plain'
export async function as(browser: Browser, who: Who, options: object = {}): Promise<Page> {
  const context = await browser.newContext(options)
  await context.addCookies([{ name: '__Host-proto_session', value: `e2e-${who}`, domain: 'localhost', path: '/', secure: true, httpOnly: true, sameSite: 'Lax' }])
  const page = await context.newPage()
  page.on('pageerror', (error) => { throw error })
  return page
}
export const dialog = (page: Page, name: string | RegExp) => page.getByRole('dialog', { name })
export const day = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10)
