import type { SanitizedCollectionPermission } from '../../auth/index.js'
import type { AllOperations, JsonObject, PayloadRequest } from '../../types/index.js'
import type { WhereQueryCache } from '../../utilities/getEntityPermissions/getEntityPermissions.js'
import type { Collection } from '../config/types.js'

import { getEntityPermissions } from '../../utilities/getEntityPermissions/getEntityPermissions.js'
import { sanitizePermissions } from '../../utilities/sanitizePermissions.js'

const allOperations: AllOperations[] = ['create', 'read', 'update', 'delete', 'validate']

type Arguments = {
  collection: Collection
  /**
   * If the document data is passed, it will be used to check access instead of fetching the document from the database.
   */
  data?: JsonObject
  /**
   * When called for creating a new document, id is not provided.
   */
  id?: number | string
  /** Digit: check only these operations (a caller that reads one answer). */
  operations?: AllOperations[]
  req: PayloadRequest
  /** Digit: skip the field tree; the caller reads only the top-level answer. */
  topLevelOnly?: boolean
  /** Digit: shared by several checks of one document (getDocumentPermissions). */
  whereQueryCache?: WhereQueryCache
}

export async function docAccessOperation(args: Arguments): Promise<SanitizedCollectionPermission> {
  const {
    id,
    collection: { config },
    data,
    operations,
    req,
    topLevelOnly,
    whereQueryCache,
  } = args

  // Digit: a caller that reads one answer (may publish, may delete) asks for those operations only
  // and without field permissions; `whereQueryCache` lets several checks of one document share the
  // existence query of an access rule that returned a `where`.
  const collectionOperations = operations ? [...operations] : [...allOperations]

  if (
    !operations &&
    config.auth &&
    typeof config.auth.maxLoginAttempts !== 'undefined' &&
    config.auth.maxLoginAttempts !== 0
  ) {
    collectionOperations.push('unlock')
  }

  if (!operations && config.versions) {
    collectionOperations.push('readVersions')
  }

  const result = await getEntityPermissions({
    id: id!,
    blockReferencesPermissions: {},
    data,
    entity: config,
    entityType: 'collection',
    fetchData: id ? true : (false as true),
    operations: collectionOperations,
    req,
    topLevelOnly,
    whereQueryCache,
  })

  const sanitizedPermissions = sanitizePermissions({
    collections: {
      [config.slug]: result,
    },
  })

  const collectionPermissions = sanitizedPermissions?.collections?.[config.slug]
  return collectionPermissions ?? { fields: {} }
}
