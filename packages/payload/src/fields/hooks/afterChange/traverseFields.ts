import type { SanitizedCollectionConfig } from '../../../collections/config/types.js'
import type { SanitizedGlobalConfig } from '../../../globals/config/types.js'
import type { RequestContext } from '../../../index.js'
import type { JsonObject, PayloadRequest } from '../../../types/index.js'
import type { Field, TabAsField } from '../../config/types.js'

import { allSync, subtreeHasHooks, type SYNC } from '../drive.js'
import { promise } from './promise.js'

type Args = {
  /**
   * Data of the nearest parent block. If no parent block exists, this will be the `undefined`
   */
  blockData?: JsonObject
  collection: null | SanitizedCollectionConfig
  context: RequestContext
  data: JsonObject
  doc: JsonObject
  draft: boolean
  fields: (Field | TabAsField)[]
  global: null | SanitizedGlobalConfig
  operation: 'create' | 'update'
  parentIndexPath: string
  /**
   * @todo make required in v4.0
   */
  parentIsLocalized?: boolean
  parentPath: string
  parentSchemaPath: string
  previousDoc: JsonObject
  previousSiblingDoc: JsonObject
  req: PayloadRequest
  siblingData: JsonObject
  siblingDoc: JsonObject
  siblingFields?: (Field | TabAsField)[]
}

// Digit: returns SYNC when every field finished synchronously, otherwise a promise (drive.ts).
export const traverseFields = ({
  blockData,
  collection,
  context,
  data,
  doc,
  draft,
  fields,
  global,
  operation,
  parentIndexPath,
  parentIsLocalized,
  parentPath,
  parentSchemaPath,
  previousDoc,
  previousSiblingDoc,
  req,
  siblingData,
  siblingDoc,
  siblingFields,
}: Args): Promise<unknown> | typeof SYNC => {
  const promises: (Promise<void> | typeof SYNC)[] = []

  fields.forEach((field, fieldIndex) => {
    // Digit: nothing under this field runs an afterChange hook, so the walk would only copy objects.
    if (!subtreeHasHooks(field, 'afterChange', req.payload)) {
      return
    }
    promises.push(
      promise({
        blockData,
        collection,
        context,
        data,
        doc,
        draft,
        field,
        fieldIndex,
        global,
        operation,
        parentIndexPath,
        parentIsLocalized: parentIsLocalized!,
        parentPath,
        parentSchemaPath,
        previousDoc,
        previousSiblingDoc,
        req,
        siblingData,
        siblingDoc,
        siblingFields,
      }),
    )
  })

  return allSync(promises)
}
