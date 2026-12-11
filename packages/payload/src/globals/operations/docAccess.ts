import type { SanitizedGlobalPermission } from '../../auth/index.js'
import type { AllOperations, JsonObject, PayloadRequest } from '../../types/index.js'
import type { WhereQueryCache } from '../../utilities/getEntityPermissions/getEntityPermissions.js'
import type { SanitizedGlobalConfig } from '../config/types.js'

import { getEntityPermissions } from '../../utilities/getEntityPermissions/getEntityPermissions.js'
import { sanitizePermissions } from '../../utilities/sanitizePermissions.js'

type Arguments = {
  /**
   * If the document data is passed, it will be used to check access instead of fetching the document from the database.
   */
  data?: JsonObject
  globalConfig: SanitizedGlobalConfig
  /** Digit: check only these operations (a caller that reads one answer). */
  operations?: AllOperations[]
  req: PayloadRequest
  /** Digit: skip the field tree; the caller reads only the top-level answer. */
  topLevelOnly?: boolean
  /** Digit: shared by several checks of one document (getDocumentPermissions). */
  whereQueryCache?: WhereQueryCache
}

export const docAccessOperation = async (args: Arguments): Promise<SanitizedGlobalPermission> => {
  const { data, globalConfig, operations, req, topLevelOnly, whereQueryCache } = args

  // Digit: as in collections/operations/docAccess.ts, one answer without field permissions.
  const globalOperations: AllOperations[] = operations
    ? [...operations]
    : ['read', 'update', 'validate']

  if (!operations && globalConfig.versions) {
    globalOperations.push('readVersions')
  }

  const result = await getEntityPermissions({
    id: undefined,
    blockReferencesPermissions: {},
    data,
    entity: globalConfig,
    entityType: 'global',
    fetchData: true,
    operations: globalOperations,
    req,
    topLevelOnly,
    whereQueryCache,
  })

  const sanitizedPermissions = sanitizePermissions({
    globals: {
      [globalConfig.slug]: result,
    },
  })

  const globalPermissions = sanitizedPermissions?.globals?.[globalConfig.slug]
  return globalPermissions ?? { fields: {} }
}
