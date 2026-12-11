import type { PayloadRequest, TypeWithID, Where } from 'payload'

import { extractID } from 'payload/shared'

type StoredLock = {
  id: number | string
  updatedAt: string
  user?: { relationTo?: string; value?: number | string | TypeWithID }
}

// Digit: the lock check runs on every form state (each pause in typing) and on every opening of a
// document, and the panel needs only who holds the lock and since when. A raw read of those two fields
// replaces a full `findOne` with `depth: 1` (access, afterRead and a second query for the user); the
// user is read only when someone else holds the lock, since the request already has its own user.
// Reading locks needs only a logged-in user (`defaultAccess`), which every caller already has.
export const readLock = ({
  req,
  where,
}: {
  req: PayloadRequest
  where: Where
}): Promise<null | StoredLock> =>
  req.payload.db.findOne<StoredLock>({
    collection: 'payload-locked-documents',
    req,
    select: { updatedAt: true, user: true },
    where,
  })

/** The id of the user holding `lock`. */
export const lockOwnerID = (lock: StoredLock): number | string | undefined =>
  lock.user?.value === undefined ? undefined : extractID(lock.user.value)

/** The user holding `lock`: the request's own user, or the other user as `depth: 1` gave it (the id when not readable). */
export const lockOwner = async ({
  lock,
  req,
}: {
  lock: StoredLock
  req: PayloadRequest
}): Promise<any> => {
  const ownerID = lockOwnerID(lock)
  if (req.user && ownerID === req.user.id) {
    return req.user
  }
  if (ownerID === undefined || ownerID === null || !lock.user?.relationTo) {
    return lock.user?.value
  }
  const owner = await req.payload.findByID({
    id: ownerID,
    collection: lock.user.relationTo,
    depth: 0,
    disableErrors: true,
    overrideAccess: false,
    req,
  })
  return owner ?? ownerID
}
