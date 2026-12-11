import type { NavPreferences, Payload, PayloadRequest } from 'payload'

import { PREFERENCE_KEYS } from 'payload/shared'
import { cache } from 'react'

/**
 * Digit: one slot per request and signed-in user. `cache(req => …)` was keyed by the request object, and
 * the root layout, the menu and the menu's wrapper each hold a different one, so every panel page read
 * the same preferences two or three times.
 */
const navPrefsOfUser = cache(
  (
    _payload: Payload,
    _userCollection: string,
    _userID: number | string,
  ): { read: Promise<NavPreferences> | undefined } => ({ read: undefined }),
)

const readNavPrefs = async (req: PayloadRequest): Promise<NavPreferences> => {
  // Navigation renders alongside document creation and must not join its transaction.
  const preferencesReq = { ...req, transactionID: undefined }

  // Digit: both keys in one query, before one query per key.
  const { docs } = await req.payload.find({
    collection: 'payload-preferences',
    depth: 0,
    limit: 2,
    overrideAccess: true,
    pagination: false,
    req: preferencesReq,
    where: {
      and: [
        {
          key: {
            in: [PREFERENCE_KEYS.NAV, PREFERENCE_KEYS.NAV_SIDEBAR_ACTIVE_TAB],
          },
        },
        {
          'user.relationTo': {
            equals: req.user!.collection,
          },
        },
        {
          'user.value': {
            equals: req?.user?.id,
          },
        },
      ],
    },
  })

  const navPrefs = docs.find((doc) => doc.key === PREFERENCE_KEYS.NAV)?.value as
    | NavPreferences
    | undefined
  const sidebarPrefs = docs.find((doc) => doc.key === PREFERENCE_KEYS.NAV_SIDEBAR_ACTIVE_TAB)
    ?.value as { activeTab?: NavPreferences['activeTab'] } | undefined

  return {
    activeTab: sidebarPrefs?.activeTab,
    groups: navPrefs?.groups ?? {},
    open: navPrefs?.open ?? true,
  }
}

export const getNavPrefs = async (req: PayloadRequest): Promise<NavPreferences> => {
  if (!req?.user?.collection) {
    return { activeTab: undefined, groups: {}, open: true }
  }

  const slot = navPrefsOfUser(req.payload, req.user.collection, req.user.id)
  slot.read ??= readNavPrefs(req)
  return slot.read
}
