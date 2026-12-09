/**
 * afterDelete Hook Responsibilities:
 * - Remove references to the deleted hierarchy item from related documents and their versions
 *
 * Writes go straight to the database adapter instead of through `payload.update`: a full update
 * would replace pending drafts with the published content and create new versions just because a
 * referenced item was deleted. SQL adapters already drop these references through foreign keys,
 * so this mainly matters for adapters without them (MongoDB).
 */

import type { CollectionAfterDeleteHook, PayloadRequest } from '../../index.js'
import type { SanitizedHierarchyRelatedCollection } from '../types.js'

import { extractID } from '../../utilities/extractID.js'

type Args = {
  /**
   * Map of collection slugs to their hierarchy field info
   */
  relatedCollections: Record<string, SanitizedHierarchyRelatedCollection>
}

export const hierarchyCollectionAfterDelete =
  ({ relatedCollections }: Args): CollectionAfterDeleteHook =>
  async ({ id, req }) => {
    for (const [collectionSlug, { fieldName, hasMany }] of Object.entries(relatedCollections)) {
      await req.payload.db.updateMany({
        collection: collectionSlug,
        data: {
          [fieldName]: hasMany ? { $remove: id } : null,
        },
        req,
        returning: false,
        where: {
          [fieldName]: {
            equals: id,
          },
        },
      })

      if (!req.payload.collections[collectionSlug]?.config.versions) {
        continue
      }

      await oneAtATime({
        key: req.payload,
        work: () => removeFromVersions({ id, collectionSlug, fieldName, hasMany, req }),
      })
    }
  }

/**
 * A delete of several items runs this hook for each of them at once. Each one rewrites whole
 * versions, so two running together would read the same version and the later write would put back
 * the item the other removed. The version clean-ups of one Payload instance run one after another.
 */
const versionCleanups = new WeakMap<object, Promise<unknown>>()

const oneAtATime = async <T>({
  key,
  work,
}: {
  key: object
  work: () => Promise<T>
}): Promise<T> => {
  const previous = versionCleanups.get(key) ?? Promise.resolve()
  const next = previous.then(work, work)

  versionCleanups.set(
    key,
    next.catch(() => undefined),
  )

  return next
}

const removeFromVersions = async ({
  id,
  collectionSlug,
  fieldName,
  hasMany,
  req,
}: {
  collectionSlug: string
  fieldName: string
  hasMany: boolean
  id: number | string
  req: PayloadRequest
}): Promise<void> => {
  const { docs: versions } = await req.payload.db.findVersions({
    collection: collectionSlug,
    pagination: false,
    req,
    where: {
      [`version.${fieldName}`]: {
        equals: id,
      },
    },
  })

  for (const { id: versionID, updatedAt, version } of versions) {
    const value = version[fieldName]

    await req.payload.db.updateVersion({
      id: versionID,
      collection: collectionSlug,
      req,
      returning: false,
      versionData: {
        // Keep the timestamp so the order of versions and the draft status stay unchanged
        updatedAt,
        version: {
          ...version,
          [fieldName]:
            hasMany && Array.isArray(value)
              ? value.filter((relation) => String(extractID(relation)) !== String(id))
              : null,
        },
      },
    })
  }
}
