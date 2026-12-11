import type { IndexDefinition, IndexOptions, Schema } from 'mongoose'

/** MongoDB's limit of indexes on one collection, the `_id` index included. */
export const MONGODB_MAX_INDEXES = 64

/**
 * Digit: adds an index the adapter wants for speed only, and only while the collection stays within
 * MongoDB's limit. A collection with many indexed fields (each `index: true`, `unique`, every block's
 * indexed fields) can already be close to 64, and one more index makes MongoDB refuse it, so Payload
 * would not start. `schema.indexes()` lists every index the schema will build, those of nested schemas
 * and block discriminators included; `_id` is the one more. Returns whether the index was added.
 */
export const addIndexWithinLimit = (
  schema: Schema,
  fields: IndexDefinition,
  options?: IndexOptions,
): boolean => {
  if (schema.indexes().length + 1 >= MONGODB_MAX_INDEXES) {
    return false
  }
  schema.index(fields, options)
  return true
}
