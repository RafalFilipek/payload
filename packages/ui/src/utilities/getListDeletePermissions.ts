import type {
  CollectionPermission,
  JsonObject,
  PayloadRequest,
  SanitizedCollectionConfig,
} from 'payload'

import { logError } from 'payload'
import { getEntityPermissions } from 'payload/internal'

// Digit: the list (and the list drawer) needs only two flags, may delete and may move to the trash.
// getDocumentPermissions worked them out with up to four full docAccessOperation calls (draft,
// published, trash, delete), each running every operation's rule and walking the whole field tree
// with its blocks, then threw everything else away. Here only the collection's `delete` rule runs,
// with the same data as there (`{}` for delete, `{ deletedAt }` for the trash) and no field tree.
const deleteOnly = (
  collectionConfig: SanitizedCollectionConfig,
  data: JsonObject,
  req: PayloadRequest,
): Promise<boolean> =>
  getEntityPermissions<'collection'>({
    blockReferencesPermissions: {},
    data,
    entity: { ...collectionConfig, fields: [] },
    entityType: 'collection',
    fetchData: false,
    operations: ['delete'],
    req,
  }).then((result) => (result as CollectionPermission).delete?.permission === true)

export const getListDeletePermissions = async ({
  collectionConfig,
  req,
}: {
  collectionConfig: SanitizedCollectionConfig
  req: PayloadRequest
}): Promise<{ hasDeletePermission: boolean; hasTrashPermission: boolean }> => {
  try {
    if (!collectionConfig.trash) {
      return {
        hasDeletePermission: await deleteOnly(collectionConfig, {}, req),
        hasTrashPermission: false,
      }
    }
    const [hasTrashPermission, hasDeletePermission] = await Promise.all([
      deleteOnly(collectionConfig, { deletedAt: new Date().toISOString() }, req),
      deleteOnly(collectionConfig, {}, req),
    ])
    return { hasDeletePermission, hasTrashPermission }
  } catch (err) {
    logError({ err, payload: req.payload })
    return { hasDeletePermission: false, hasTrashPermission: false }
  }
}
