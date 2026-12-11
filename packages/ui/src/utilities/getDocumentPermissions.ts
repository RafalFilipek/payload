import type {
  Data,
  PayloadRequest,
  SanitizedCollectionConfig,
  SanitizedDocumentPermissions,
  SanitizedGlobalConfig,
} from 'payload'

import { docAccessOperation, docAccessOperationGlobal, logError } from 'payload'
import { hasDraftsEnabled } from 'payload/shared'

import { hasSavePermission as getHasSavePermission } from './hasSavePermission.js'
import { isEditing as getIsEditing } from './isEditing.js'

export const getDocumentPermissions = async (args: {
  collectionConfig?: SanitizedCollectionConfig
  data: Data
  globalConfig?: SanitizedGlobalConfig
  /**
   * When called for creating a new document, id is not provided.
   */
  id?: number | string
  req: PayloadRequest
}): Promise<{
  docPermissions: SanitizedDocumentPermissions
  hasDeletePermission: boolean
  hasPublishPermission: boolean
  hasSavePermission: boolean
  hasTrashPermission: boolean
}> => {
  const { id, collectionConfig, data = {}, globalConfig, req } = args

  let docPermissions: SanitizedDocumentPermissions
  // Digit: one full permission tree (with fields) per document; "may publish", "may move to trash" and
  // "may delete" read one top-level answer each, so they ask for that operation alone, and all four
  // share the existence query of an access rule that returned a `where`.
  const whereQueryCache: NonNullable<Parameters<typeof docAccessOperation>[0]['whereQueryCache']> =
    []
  let hasPublishPermission = false
  let hasTrashPermission = false
  let hasDeletePermission = false

  if (collectionConfig) {
    try {
      docPermissions = await docAccessOperation({
        id,
        collection: {
          config: collectionConfig,
        },
        data: {
          ...data,
          _status: 'draft',
        },
        req,
        whereQueryCache,
      })

      if (hasDraftsEnabled(collectionConfig)) {
        hasPublishPermission = (
          await docAccessOperation({
            id,
            collection: {
              config: collectionConfig,
            },
            data: {
              ...data,
              _status: 'published',
            },
            operations: ['update'],
            req,
            topLevelOnly: true,
            whereQueryCache,
          })
        ).update
      }

      if (collectionConfig.trash) {
        const { deletedAt: _, ...dataWithoutDeletedAt } = data || {}

        const [trashPermissionResult, deletePermissionResult] = await Promise.all([
          docAccessOperation({
            id,
            collection: {
              config: collectionConfig,
            },
            data: {
              ...data,
              deletedAt: new Date().toISOString(),
            },
            operations: ['delete'],
            req,
            topLevelOnly: true,
            whereQueryCache,
          }),
          docAccessOperation({
            id,
            collection: {
              config: collectionConfig,
            },
            data: dataWithoutDeletedAt,
            operations: ['delete'],
            req,
            topLevelOnly: true,
            whereQueryCache,
          }),
        ])

        hasTrashPermission = trashPermissionResult.delete
        hasDeletePermission = deletePermissionResult.delete
      } else {
        // When trash is not enabled, delete permission is straightforward
        hasDeletePermission = 'delete' in docPermissions ? Boolean(docPermissions.delete) : false
        hasTrashPermission = false
      }
    } catch (err) {
      logError({ err, payload: req.payload })
    }
  }

  if (globalConfig) {
    try {
      docPermissions = await docAccessOperationGlobal({
        data: {
          ...data,
          _status: 'draft',
        },
        globalConfig,
        req,
        whereQueryCache,
      })

      if (hasDraftsEnabled(globalConfig)) {
        hasPublishPermission = (
          await docAccessOperationGlobal({
            data: {
              ...data,
              _status: 'published',
            },
            globalConfig,
            operations: ['update'],
            req,
            topLevelOnly: true,
            whereQueryCache,
          })
        ).update
      }

      // Globals don't support trash
      hasDeletePermission = false
      hasTrashPermission = false
    } catch (err) {
      logError({ err, payload: req.payload })
    }
  }

  const hasSavePermission = getHasSavePermission({
    collectionSlug: collectionConfig?.slug,
    docPermissions,
    globalSlug: globalConfig?.slug,
    isEditing: getIsEditing({
      id,
      collectionSlug: collectionConfig?.slug,
      globalSlug: globalConfig?.slug,
    }),
  })

  return {
    docPermissions,
    hasDeletePermission,
    hasPublishPermission,
    hasSavePermission,
    hasTrashPermission,
  }
}
