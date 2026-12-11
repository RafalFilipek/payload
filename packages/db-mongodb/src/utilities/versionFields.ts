// Digit: the fields of a versions collection, built once per collection or global config. Payload
// builds a new array on every call, so every read missed the caches keyed by the fields array
// (flattenAllFields, transform's read fields, readDecode's plan) and rebuilt them.
import type {
  Field,
  SanitizedCollectionConfig,
  SanitizedConfig,
  SanitizedGlobalConfig,
} from 'payload'

import { buildVersionCollectionFields, buildVersionGlobalFields } from 'payload'

const collections = new WeakMap<SanitizedCollectionConfig, Field[]>()
const globals = new WeakMap<SanitizedGlobalConfig, Field[]>()

export const versionCollectionFields = (
  config: SanitizedConfig,
  collectionConfig: SanitizedCollectionConfig,
): Field[] => {
  let fields = collections.get(collectionConfig)
  if (!fields) {
    fields = buildVersionCollectionFields(config, collectionConfig)
    collections.set(collectionConfig, fields)
  }
  return fields
}

export const versionGlobalFields = (
  config: SanitizedConfig,
  globalConfig: SanitizedGlobalConfig,
): Field[] => {
  let fields = globals.get(globalConfig)
  if (!fields) {
    fields = buildVersionGlobalFields(config, globalConfig)
    globals.set(globalConfig, fields)
  }
  return fields
}
