import { describe, expect, it } from 'vitest'

import type { SanitizedConfig } from '../../../config/types.js'
import type { Field } from '../../config/types.js'

import { FULL, IF_MISSING, IF_PRESENT, readPlan } from './readPlan.js'

const config = {} as SanitizedConfig
const localized = { localization: { locales: [] } } as unknown as SanitizedConfig
const names = (fields: Field[], c = config) =>
  readPlan(fields, c).map(([field, index, kind]) => [
    'name' in field ? field.name : field.type,
    index,
    kind,
  ])

describe('readPlan', () => {
  it('leaves out fields with nothing to do on a read', () => {
    const fields: Field[] = [
      { name: 'title', type: 'text' },
      { name: 'count', type: 'number' },
      { name: 'when', type: 'date' },
      { type: 'row', fields: [{ name: 'inRow', type: 'text' }] },
      { type: 'ui', name: 'ui', admin: { components: {} } },
    ]
    expect(names(fields)).toEqual([])
  })

  it('keeps every field that reads something, with its index among the fields', () => {
    const fields: Field[] = [
      { name: 'plain', type: 'text' },
      { name: 'hooked', type: 'text', hooks: { afterRead: [({ value }) => value] } },
      { name: 'guarded', type: 'text', access: { read: () => true } },
      { name: 'secret', type: 'text', hidden: true },
      { name: 'withDefault', type: 'text', defaultValue: 'x' },
      { name: 'rel', type: 'relationship', relationTo: 'docs' },
      { name: 'relWithDefault', type: 'relationship', relationTo: 'docs', defaultValue: 'id' },
      { name: 'body', type: 'richText' } as Field,
      { name: 'list', type: 'array', fields: [{ name: 'a', type: 'text' }] },
      { name: 'group', type: 'group', fields: [{ name: 'a', type: 'text' }] },
      { type: 'row', fields: [{ name: 'inRow', type: 'text', defaultValue: 'y' }] },
    ]
    expect(names(fields)).toEqual([
      ['hooked', 1, FULL],
      ['guarded', 2, FULL],
      ['secret', 3, FULL],
      ['withDefault', 4, IF_MISSING],
      ['rel', 5, IF_PRESENT],
      ['relWithDefault', 6, FULL],
      ['body', 7, FULL],
      ['list', 8, FULL],
      ['group', 9, FULL],
      ['row', 10, FULL],
    ])
  })

  it('visits localized fields only when the config has localization', () => {
    const fields: Field[] = [{ name: 'title', type: 'text', localized: true }]
    expect(names(fields)).toEqual([])
    expect(names([...fields], localized)).toEqual([['title', 0, FULL]])
  })

  it('handles a block that contains itself', () => {
    const fields: Field[] = []
    fields.push({ name: 'children', type: 'blocks', blocks: [{ slug: 'self', fields }] })
    expect(names(fields)).toEqual([['children', 0, FULL]])
  })
})
