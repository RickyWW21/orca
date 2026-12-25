import { expect } from '@stablyai/playwright-test'
import type { Locator, Page } from '@stablyai/playwright-test'
import { getActiveTabId } from '../../desktop/renderer-probes/store'

export const SORTABLE_TAB = '[data-testid="sortable-tab"]'

// Scope + to the active group: hidden worktrees keep extra strips mounted; the legacy titlebar has none.
async function activeTabBarRoot(page: Page): Promise<Locator> {
  const groupId = await page.evaluate(() => {
    const state = window.__store?.getState()
    const worktreeId = state?.activeWorktreeId
    if (!worktreeId) {
      return null
    }
    return (
      state?.activeGroupIdByWorktree?.[worktreeId] ??
      state?.groupsByWorktree?.[worktreeId]?.[0]?.id ??
      null
    )
  })
  if (!groupId) {
    return page.locator('body')
  }
  const strip = page.locator(`[data-tab-group-strip-id="${groupId}"]`)
  return (await strip.count()) > 0 ? strip : page.locator('body')
}

async function ensureNewTabMenuVisible(
  page: Page,
  menu: Locator,
  tabBar?: Locator
): Promise<boolean> {
  if (await menu.isVisible()) {
    return true
  }
  // Re-resolve the active strip on each attempt: WSL runtime switches can replace the group id mid-click.
  const root = tabBar ?? (await activeTabBarRoot(page))
  try {
    await root.getByRole('button', { name: 'New tab' }).click({ timeout: 1_500 })
  } catch {
    return false
  }
  await menu.waitFor({ state: 'visible', timeout: 500 }).catch(() => {})
  return menu.isVisible()
}

// Unforced so Playwright waits until + is visible, stable and topmost after agent/terminal re-renders.
export async function openNewTabMenu(page: Page, tabBar?: Locator): Promise<void> {
  const menu = page.getByRole('menu').first()
  await expect
    .poll(() => ensureNewTabMenuVisible(page, menu, tabBar), {
      timeout: 15_000,
      intervals: [250, 500, 1_000]
    })
    .toBe(true)
}

export async function createTerminalTabFromMenu(page: Page): Promise<string> {
  const initialTabBar = await activeTabBarRoot(page)
  const tabsBefore = await initialTabBar.locator(SORTABLE_TAB).count()
  const activeBefore = await getActiveTabId(page)
  const menu = page.getByRole('menu').first()

  const currentTabCount = async (): Promise<number> =>
    (await activeTabBarRoot(page)).locator(SORTABLE_TAB).count()
  const hasNewTabState = async (): Promise<boolean> => {
    if ((await currentTabCount()) > tabsBefore) {
      return true
    }
    const current = await getActiveTabId(page)
    return Boolean(current && current !== activeBefore)
  }

  await expect
    .poll(
      async () => {
        const count = await currentTabCount()
        if (count > tabsBefore) {
          return count
        }
        if (await hasNewTabState()) {
          return currentTabCount()
        }
        if (!(await ensureNewTabMenuVisible(page, menu))) {
          return currentTabCount()
        }
        // Recheck before clicking in case a prior click settled while reopening the menu.
        if (await hasNewTabState()) {
          if (await menu.isVisible()) {
            await page.keyboard.press('Escape').catch(() => {})
          }
          return currentTabCount()
        }
        try {
          await page
            .getByRole('menu')
            .getByRole('button', { name: /New Terminal/i })
            .first()
            .click({ timeout: 1_500 })
        } catch {
          return currentTabCount()
        }
        await (
          await activeTabBarRoot(page)
        )
          .locator(SORTABLE_TAB)
          .nth(tabsBefore)
          .waitFor({ state: 'attached', timeout: 1_500 })
          .catch(() => {})
        return currentTabCount()
      },
      {
        timeout: 15_000,
        intervals: [250, 500, 1_000],
        message: 'New Terminal did not render a new tab in the tab bar'
      }
    )
    .toBe(tabsBefore + 1)

  await expect
    .poll(
      async () => {
        const current = await getActiveTabId(page)
        return Boolean(current && current !== activeBefore)
      },
      { timeout: 10_000, message: 'New Terminal did not become the active tab' }
    )
    .toBe(true)

  const tabId = await getActiveTabId(page)
  if (!tabId) {
    throw new Error('New Terminal tab id was unavailable after creation')
  }
  return tabId
}
