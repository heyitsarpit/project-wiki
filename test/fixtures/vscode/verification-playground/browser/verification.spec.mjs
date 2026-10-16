import { expect, test } from '@playwright/test'

const baseURL = new URL(
  process.env.BASE_URL || 'http://127.0.0.1:3000'
).origin
const publishedWritingPaths = [
  '/writing/useDebounce',
  '/writing/gsoc-2019',
  '/writing/suspense-in-react-18',
  '/writing/eslint-prettier-nextjs-typescript',
  '/writing/sign-in-with-apple'
]
const q4PlaylistId = '1KV3NddIxhOZFsMVTyGi7s'
const firstQ4TrackUrl =
  'https://open.spotify.com/track/709TS0mvoyISKvljXUBcnD'

test('V1 Writing lists five published MDX articles and serves a linked article after reload', async ({
  page
}) => {
  await page.goto('/writing')

  await expect(page.getByRole('heading', { name: 'Writing', level: 1 })).toHaveCount(1)
  const writingLinks = page.locator('a[href^="/writing/"]')
  await expect(writingLinks).toHaveCount(5)
  const actualPaths = await writingLinks.evaluateAll((links) =>
    links.map((link) => link.getAttribute('href'))
  )
  expect(new Set(actualPaths)).toEqual(new Set(publishedWritingPaths))

  await page.getByRole('link', { name: /Suspense in React 18/ }).click()
  await expect(page).toHaveURL(`${baseURL}/writing/suspense-in-react-18`)
  await expect(
    page.getByRole('heading', { name: 'Suspense in React 18', level: 1 })
  ).toBeVisible()
  await expect(page.locator('article time')).toHaveAttribute(
    'datetime',
    '2022-08-21'
  )
  await expect(
    page.getByRole('heading', { name: 'What is Suspense?' })
  ).toBeVisible()
  await expect(page.getByText(/With React 18, Suspense is a lot more general/)).toBeVisible()

  await page.reload()
  await expect(
    page.getByRole('heading', { name: 'Suspense in React 18', level: 1 })
  ).toBeVisible()
  await expect(page.locator('article time')).toHaveAttribute(
    'datetime',
    '2022-08-21'
  )
  await expect(page.getByText(/With React 18, Suspense is a lot more general/)).toBeVisible()
  await page.getByRole('link', { name: '← All writing' }).click()
  await expect(page).toHaveURL(`${baseURL}/writing`)
})

test('V2 old post bookmarks permanently redirect to their writing destinations', async ({
  request
}) => {
  const redirects = [
    ['/posts', '/writing'],
    [
      '/posts/suspense-in-react-18',
      '/writing/suspense-in-react-18'
    ]
  ]

  for (const [source, destination] of redirects) {
    const response = await request.get(source, { maxRedirects: 0 })
    expect(response.status()).toBe(308)
    const location = response.headers().location
    expect(location).toBeTruthy()
    expect(new URL(location, baseURL).pathname).toBe(destination)
  }
})

test('V3 art lightbox updates its share URL, supports keys, and restores focus', async ({
  page,
  context
}) => {
  await page.goto('/art')

  const opener = page
    .getByRole('button', { name: /^Open .+ fullscreen$/ })
    .first()
  await expect(opener).toBeVisible()
  await opener.click()

  const dialog = page.getByRole('dialog')
  const closeButton = page.getByRole('button', {
    name: 'Close fullscreen artwork'
  })
  await expect(dialog).toBeVisible()
  await expect(closeButton).toBeFocused()
  await expect
    .poll(() => new URL(page.url()).searchParams.get('item'))
    .not.toBeNull()

  const firstItem = new URL(page.url()).searchParams.get('item')
  await page.keyboard.press('ArrowRight')
  await expect
    .poll(() => new URL(page.url()).searchParams.get('item'))
    .not.toBe(firstItem)
  await expect
    .poll(() => new URL(page.url()).searchParams.get('item'))
    .not.toBeNull()
  await expect(dialog).toBeVisible()

  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await expect
    .poll(() => new URL(page.url()).searchParams.has('item'))
    .toBe(false)
  await expect(opener).toBeFocused()

  await opener.click()
  await expect(page.getByRole('dialog')).toBeVisible()
  await expect
    .poll(() => new URL(page.url()).searchParams.get('item'))
    .not.toBeNull()
  const shareURL = page.url()
  const sharedItemTitle = await page
    .getByRole('dialog')
    .getByRole('heading')
    .innerText()

  const sharedPage = await context.newPage()
  await sharedPage.goto(shareURL)
  const sharedDialog = sharedPage.getByRole('dialog')
  await expect(sharedDialog).toBeVisible()
  await expect(sharedDialog.getByRole('heading')).toHaveText(sharedItemTitle)
})

test('V4 mobile visitors can open Q4 2026 from the menu and return to all playlists', async ({
  page
}) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/writing')

  const openNavigation = page.getByRole('button', { name: 'Open navigation' })
  await openNavigation.click()
  await expect(
    page.getByRole('button', { name: 'Close navigation' })
  ).toHaveAttribute('aria-expanded', 'true')
  await page.getByRole('link', { name: 'Playlists', exact: true }).click()
  await expect(page).toHaveURL(`${baseURL}/playlists`)
  await expect(
    page.getByRole('button', { name: 'Open navigation' })
  ).toHaveAttribute('aria-expanded', 'false')

  await page.getByRole('link', { name: 'Q4 2026', exact: true }).click()
  await expect(page).toHaveURL(`${baseURL}/playlists/${q4PlaylistId}`)
  await expect(
    page.getByRole('heading', { name: 'Q4 2026', level: 2 })
  ).toBeVisible()
  await expect(
    page.getByRole('link', { name: /We're Where We Were/ })
  ).toHaveAttribute('href', firstQ4TrackUrl)

  const longCardView = page.getByRole('button', { name: 'Long card view' })
  await longCardView.click()
  await expect(longCardView).toHaveAttribute('aria-pressed', 'true')
  const songs = page.getByRole('list', { name: 'Playlist songs' })
  const track = songs.getByRole('listitem').filter({ hasText: "We're Where We Were" })
  await expect(track).toHaveCount(1)
  await expect(track.getByText('The Voidz', { exact: true })).toBeVisible()

  await page.getByRole('link', { name: '← All playlists' }).click()
  await expect(page).toHaveURL(`${baseURL}/playlists`)
  await expect(
    page.getByRole('link', { name: 'Q4 2026', exact: true })
  ).toBeVisible()
})

test('V5 unknown playlist links show the supported not-found message', async ({
  page
}) => {
  await page.goto('/playlists/no-such-playlist')

  await expect(page.getByText('Playlist not found.', { exact: true })).toBeVisible()
  await expect(
    page.getByRole('list', { name: 'Playlist songs' })
  ).toHaveCount(0)
})
