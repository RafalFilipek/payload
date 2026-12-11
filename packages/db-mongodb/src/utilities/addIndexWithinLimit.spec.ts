import mongoose from 'mongoose'
import { describe, expect, it } from 'vitest'

import { addIndexWithinLimit, MONGODB_MAX_INDEXES } from './addIndexWithinLimit.js'

const schemaWithIndexes = (count: number) => {
  const definition: Record<string, unknown> = {}
  for (let index = 0; index < count; index++) {
    definition[`field${index}`] = { type: String, index: true }
  }
  return new mongoose.Schema(definition)
}

describe('addIndexWithinLimit', () => {
  it('adds the index while the collection has room for it', () => {
    const schema = schemaWithIndexes(3)

    expect(addIndexWithinLimit(schema, { parent: 1, updatedAt: -1 })).toBe(true)
    expect(schema.indexes()).toHaveLength(4)
  })

  it('leaves the index out when MongoDB would refuse it (64 with `_id`)', () => {
    const schema = schemaWithIndexes(MONGODB_MAX_INDEXES - 1)

    expect(addIndexWithinLimit(schema, { parent: 1, updatedAt: -1 })).toBe(false)
    expect(schema.indexes()).toHaveLength(MONGODB_MAX_INDEXES - 1)
  })

  it('counts the indexed fields of block discriminators', () => {
    const schema = schemaWithIndexes(MONGODB_MAX_INDEXES - 2)
    schema.add({ layout: [new mongoose.Schema({}, { _id: false, discriminatorKey: 'blockType' })] })
    // @ts-expect-error mongoose types miss discriminator on array paths
    schema
      .path('layout')
      .discriminator(
        'block',
        new mongoose.Schema({ title: { type: String, index: true } }, { _id: false }),
      )

    expect(addIndexWithinLimit(schema, { parent: 1 })).toBe(false)
  })
})
