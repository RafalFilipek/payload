import type { PayloadRequest, RecentlyViewedPreferences } from 'payload'

import { PREFERENCE_KEYS } from 'payload/shared'

import { addRecentlyViewedItem } from '../../utilities/recentlyViewed.js'
import { getPreferences, upsertPreferences } from '../../utilities/upsertPreferences.js'

// Digit: a reopen of the document that is already first on the list within this time writes nothing
// (the list and its order stay the same; only the time shown in "recently viewed" is up to a minute old).
const SAME_DOCUMENT_AGAIN_MS = 60_000

/**
 * Records that the current user viewed a collection document, persisting it to the
 * `recently-viewed` preference. The document is loaded with access control before this runs, so
 * reaching here means the user can read it. Never throws: a failed write must not break the view.
 *
 * Digit: the preference document is changed by one raw `updateOne` of its `value`, not by
 * `payload.update` (a read of the whole document, field hooks, validation of the JSON and a read back
 * on every document open). The write goes through the operation only when the collection of
 * preferences has hooks of its own, which a raw write would skip.
 */
export const recordRecentlyViewed = async ({
  id,
  collectionSlug,
  req,
}: {
  collectionSlug: string
  id: number | string
  req: PayloadRequest
}): Promise<void> => {
  if (!req.user) {
    return
  }

  const item = { id, collectionSlug, viewedAt: new Date().toISOString() }

  try {
    const existing = await getPreferences<RecentlyViewedPreferences>(
      PREFERENCE_KEYS.RECENTLY_VIEWED,
      req.payload,
      req.user.id,
      req.user.collection,
    )
    const first = existing?.value?.items?.[0]
    if (
      first &&
      first.collectionSlug === collectionSlug &&
      String(first.id) === String(id) &&
      Date.parse(item.viewedAt) - Date.parse(first.viewedAt) < SAME_DOCUMENT_AGAIN_MS
    ) {
      return
    }

    const preferences = req.payload.collections['payload-preferences']?.config
    const hasHooks =
      !preferences ||
      Object.values(preferences.hooks ?? {}).some(
        (hooks) => Array.isArray(hooks) && hooks.length > 0,
      )

    if (existing?.id && !hasHooks) {
      await req.payload.db.updateOne({
        id: existing.id,
        collection: 'payload-preferences',
        data: {
          updatedAt: item.viewedAt,
          value: addRecentlyViewedItem({ existing: existing.value, item }),
        },
        // Outside the request's transaction, as upsertPreferences does (disableTransaction).
        req: { payload: req.payload },
        returning: false,
      })
      return
    }

    await upsertPreferences<RecentlyViewedPreferences>({
      customMerge: (existingValue, incomingValue) =>
        addRecentlyViewedItem({ existing: existingValue, item: incomingValue.items[0] }),
      key: PREFERENCE_KEYS.RECENTLY_VIEWED,
      req,
      value: { items: [item] },
    })
  } catch (err) {
    req.payload.logger.error({
      err,
      msg: `Failed to record recently viewed document "${collectionSlug}/${id}"`,
    })
  }
}
