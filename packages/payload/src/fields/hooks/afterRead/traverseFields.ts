import type { SanitizedCollectionConfig } from '../../../collections/config/types.js'
import type { SanitizedGlobalConfig } from '../../../globals/config/types.js'
import type { RequestContext, TypedFallbackLocale } from '../../../index.js'
import type {
  JsonObject,
  PayloadRequest,
  PopulateType,
  SelectMode,
  SelectType,
} from '../../../types/index.js'
import type { Field, TabAsField } from '../../config/types.js'

import { SYNC } from '../drive.js'
import { promise } from './promise.js'
import { FULL, IF_MISSING, readPlan } from './readPlan.js'

type Args = {
  /**
   * Data of the nearest parent block. If no parent block exists, this will be the `undefined`
   */
  blockData?: JsonObject
  collection: null | SanitizedCollectionConfig
  context: RequestContext
  currentDepth: number
  depth: number
  doc: JsonObject
  draft: boolean
  fallbackLocale: TypedFallbackLocale
  /**
   * The depth of the current field being processed.
   * Fields without names (i.e. rows, collapsibles, unnamed groups)
   * simply pass this value through
   *
   * @default 0
   */
  fieldDepth?: number
  /**
   * fieldPromises are used for things like field hooks. They should be awaited before awaiting populationPromises
   */
  fieldPromises: Promise<void>[]
  fields: (Field | TabAsField)[]
  findMany: boolean
  flattenLocales: boolean
  global: null | SanitizedGlobalConfig
  locale: null | string
  overrideAccess: boolean
  parentIndexPath: string
  /**
   * @todo make required in v4.0
   */
  parentIsLocalized?: boolean
  parentPath: string
  parentSchemaPath: string
  populate?: PopulateType
  populationPromises: Promise<void>[]
  req: PayloadRequest
  select?: SelectType
  selectMode?: SelectMode
  showHiddenFields: boolean
  siblingDoc: JsonObject
  triggerAccessControl?: boolean
  triggerHooks?: boolean
}

export const traverseFields = ({
  blockData,
  collection,
  context,
  currentDepth,
  depth,
  doc,
  draft,
  fallbackLocale,
  fieldDepth = 0,
  fieldPromises,
  fields,
  findMany,
  flattenLocales,
  global,
  locale,
  overrideAccess,
  parentIndexPath,
  parentIsLocalized,
  parentPath,
  parentSchemaPath,
  populate,
  populationPromises,
  req,
  select,
  selectMode,
  showHiddenFields,
  siblingDoc,
  triggerAccessControl = true,
  triggerHooks = true,
}: Args): void => {
  const visit = (field: Field | TabAsField, fieldIndex: number): void => {
    const result = promise({
      blockData,
      collection,
      context,
      currentDepth,
      depth,
      doc,
      draft,
      fallbackLocale,
      field,
      fieldDepth,
      fieldIndex,
      fieldPromises,
      findMany,
      flattenLocales,
      global,
      locale,
      overrideAccess,
      parentIndexPath,
      parentIsLocalized,
      parentPath,
      parentSchemaPath,
      populate,
      populationPromises,
      req,
      select,
      selectMode,
      showHiddenFields,
      siblingDoc,
      siblingFields: fields,
      triggerAccessControl,
      triggerHooks,
    })
    // Digit: a field that finished synchronously leaves nothing to wait for (drive.ts).
    if (result !== SYNC) {
      fieldPromises.push(result)
    }
  }
  // Digit: with a select every field may have to be stripped, and with locale `all` values are kept
  // per locale, so all fields are visited; otherwise only the read plan (readPlan.ts).
  if (select || locale === 'all') {
    fields.forEach(visit)
    return
  }
  for (const [field, index, kind] of readPlan(fields, req.payload.config)) {
    const value = 'name' in field && field.name ? siblingDoc[field.name] : undefined
    if (kind === FULL || (kind === IF_MISSING ? value === undefined : value != null)) {
      visit(field, index)
    }
  }
}
