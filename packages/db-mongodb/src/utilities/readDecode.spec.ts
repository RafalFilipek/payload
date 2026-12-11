import type { Field } from 'payload'

import { Types } from 'mongoose'
import mongoose from 'mongoose'
import { flattenAllFields } from 'payload'
import { describe, expect, it } from 'vitest'

import type { MongooseAdapter } from '../index.js'

import { readDecode, UNSUPPORTED } from './readDecode.js'
import { transform } from './transform.js'

const { BSON } = mongoose.mongo

const leafFields: Field[] = [
  { name: 'title', type: 'text' },
  { name: 'count', type: 'number' },
  { name: 'flag', type: 'checkbox' },
  { name: 'when', type: 'date' },
  { name: 'meta', type: 'json' },
  { name: 'rel', type: 'relationship', relationTo: 'others' },
  { name: 'rels', type: 'relationship', hasMany: true, relationTo: 'others' },
  { name: 'poly', type: 'relationship', relationTo: ['others', 'docs'] },
  { name: 'polys', type: 'relationship', hasMany: true, relationTo: ['others', 'docs'] },
  { name: 'image', type: 'upload', relationTo: 'others' },
]

const referenceBlockFields: Field[] = [
  ...leafFields,
  { name: 'list', type: 'array', fields: leafFields },
]

const docFields: Field[] = [
  ...leafFields,
  {
    name: 'group',
    type: 'group',
    fields: [...leafFields, { name: 'inner', type: 'group', fields: leafFields }],
  },
  { type: 'row', fields: [{ name: 'inRow', type: 'date' }] },
  { type: 'collapsible', label: 'c', fields: [{ name: 'inCollapsible', type: 'text' }] },
  {
    type: 'group',
    fields: [{ name: 'inUnnamedGroup', type: 'relationship', relationTo: 'others' }],
  },
  {
    type: 'tabs',
    tabs: [
      { name: 'namedTab', fields: leafFields },
      { label: 'Unnamed', fields: [{ name: 'inUnnamedTab', type: 'date' }] },
    ],
  },
  {
    name: 'array',
    type: 'array',
    fields: [...leafFields, { name: 'nested', type: 'array', fields: leafFields }],
  },
  {
    name: 'blocks',
    type: 'blocks',
    blocks: [
      {
        slug: 'inline',
        fields: [...leafFields, { name: 'group', type: 'group', fields: leafFields }],
      },
      'reference',
    ],
  },
]

const config = {
  blocks: [
    {
      slug: 'reference',
      fields: referenceBlockFields,
      flattenedFields: flattenAllFields({ fields: referenceBlockFields }),
    },
  ],
  collections: [
    { slug: 'docs', fields: docFields },
    { slug: 'others', fields: [] },
  ],
}

const adapter = { allowAdditionalKeys: false, payload: { config } } as unknown as MongooseAdapter

const id = () => new Types.ObjectId()
const leaves = () => ({
  title: 'Zażółć gęślą jaźń and plain ASCII',
  count: 3.5,
  flag: true,
  when: new Date('2026-12-11T18:00:00.000Z'),
  meta: { nested: { at: new Date(0), ref: id(), list: [1, 'two', null] } },
  rel: id(),
  rels: [id(), null, id()],
  poly: { relationTo: 'others', value: id() },
  polys: [
    { relationTo: 'docs', value: id() },
    { relationTo: 'gone', value: id() },
  ],
  image: id(),
  notInConfig: 'stripped',
})

const stored = () => ({
  _id: id(),
  __v: 0,
  ...leaves(),
  group: { ...leaves(), inner: leaves(), stray: 1 },
  inRow: new Date('2026-01-01T00:00:00.000Z'),
  inCollapsible: 'c',
  inUnnamedGroup: id(),
  namedTab: leaves(),
  inUnnamedTab: new Date('2026-02-02T00:00:00.000Z'),
  array: [leaves(), null, 'not a row', { ...leaves(), nested: [leaves()] }],
  blocks: [
    { blockType: 'inline', ...leaves(), group: leaves() },
    { ...leaves(), list: [leaves()], blockType: 'reference' },
    { blockType: 'unknown', ...leaves() },
    null,
  ],
  emptyKeys: {},
  createdAt: new Date('2025-05-05T05:05:05.005Z'),
})

const oldPath = (doc: Record<string, unknown>) => {
  const data = BSON.deserialize(BSON.serialize(doc))
  transform({ adapter, data, fields: docFields, operation: 'read' })
  return data
}

describe('readDecode', () => {
  it('gives the same document as bson.deserialize followed by transform(read)', () => {
    for (let i = 0; i < 5; i++) {
      const doc = stored()
      const decoded = readDecode(Buffer.from(BSON.serialize(doc)), { adapter, fields: docFields })
      const expected = oldPath(doc)
      expect(decoded).toStrictEqual(expected)
      expect(JSON.stringify(decoded)).toBe(JSON.stringify(expected))
    }
  })

  it('keeps values of the wrong shape as they are stored', () => {
    const doc = {
      _id: id(),
      group: 'a string',
      array: { not: 'an array' },
      blocks: 7,
      when: 'not a date',
    }
    const decoded = readDecode(Buffer.from(BSON.serialize(doc)), { adapter, fields: docFields })
    expect(decoded).toStrictEqual(oldPath(doc))
  })

  it('refuses what it does not cover, so the caller falls back to the old path', () => {
    const big = { _id: id(), count: BSON.Long.fromString('9007199254740993') }
    expect(() =>
      readDecode(Buffer.from(BSON.serialize(big)), { adapter, fields: docFields }),
    ).toThrow(UNSUPPORTED)
    const binary = { _id: id(), meta: new BSON.Binary(Buffer.from('x')) }
    expect(() =>
      readDecode(Buffer.from(BSON.serialize(binary)), { adapter, fields: docFields }),
    ).toThrow(UNSUPPORTED)
    const joinFields: Field[] = [{ name: 'related', type: 'join', collection: 'others', on: 'x' }]
    expect(() =>
      readDecode(Buffer.from(BSON.serialize({ _id: id() })), { adapter, fields: joinFields }),
    ).toThrow(UNSUPPORTED)
  })
})
