import type { PayloadRequest, SanitizedCollectionConfig, SanitizedGlobalConfig } from 'payload'

import { logError } from 'payload'

// Kiji: who saved each version, by name. Payload stamps `updatedBy` on every version (authorship) but
// its version screens never show it. The names of all versions on one screen are read in one query
// per account collection, as the person viewing may read them (no access is bypassed); an account
// deleted since, or a version saved before authorship, has no name.

type SavedBy = { collection: string; id: string }

const savedBy = (version: unknown): SavedBy | undefined => {
  const by = (version as { version?: { updatedBy?: unknown } })?.version?.updatedBy
  if (!by || typeof by !== 'object' || !('relationTo' in by) || typeof by.relationTo !== 'string') {
    return undefined
  }
  const value = 'value' in by ? by.value : undefined
  const id = value && typeof value === 'object' && 'id' in value ? value.id : value
  return id === undefined || id === null ? undefined : { id: String(id), collection: by.relationTo }
}

const keyOf = ({ id, collection }: SavedBy) => `${collection}:${id}`

/** Whether the collection or global stamps who saved it (Payload's sanitized `authorship`). */
export const showsVersionAuthors = (
  entityConfig: SanitizedCollectionConfig | SanitizedGlobalConfig | undefined,
): boolean =>
  (entityConfig as { authorship?: { updatedBy?: boolean } } | undefined)?.authorship?.updatedBy ===
  true

/** A function from a version to the name of the account that saved it, or undefined. */
export const fetchVersionAuthors = async ({
  req,
  versions,
}: {
  req: PayloadRequest
  versions: unknown[]
}): Promise<(version: unknown) => string | undefined> => {
  const idsByCollection = new Map<string, Set<string>>()
  for (const version of versions) {
    const by = savedBy(version)
    if (!by) {
      continue
    }
    const ids = idsByCollection.get(by.collection) ?? new Set<string>()
    ids.add(by.id)
    idsByCollection.set(by.collection, ids)
  }
  const names = new Map<string, string>()
  await Promise.all(
    [...idsByCollection].map(async ([collection, ids]) => {
      const config = req.payload.collections[collection]?.config
      if (!config) {
        return
      }
      const titleField = config.admin?.useAsTitle || 'email'
      try {
        const { docs } = await req.payload.find({
          collection,
          depth: 0,
          limit: ids.size,
          overrideAccess: false,
          pagination: false,
          req,
          select: { email: true, [titleField]: true },
          user: req.user,
          where: { id: { in: [...ids] } },
        })
        for (const doc of docs as Record<string, unknown>[]) {
          const name = doc[titleField] || doc.email
          if (typeof name === 'string' && name) {
            names.set(keyOf({ id: String(doc.id), collection }), name)
          }
        }
      } catch (err) {
        logError({ err, payload: req.payload })
      }
    }),
  )
  return (version) => {
    const by = savedBy(version)
    return by ? names.get(keyOf(by)) : undefined
  }
}
