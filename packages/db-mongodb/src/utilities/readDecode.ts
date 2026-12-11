// Digit: one pass from stored BSON bytes to the document a read returns. It replaces
// bson.deserialize + transform(read) (strip keys the config does not know, dates to ISO strings,
// relationship ids to strings): the bytes are walked once, guided by a plan built once per fields
// array, and a key outside the config is skipped without being decoded. Anything the plan does not
// cover (localization, joins, BSON types a Payload document does not hold) throws UNSUPPORTED and the
// caller falls back to the old path, so the result is always the old one.
import type { FlattenedField, RelationshipField, SanitizedConfig, UploadField } from 'payload'

import { Types } from 'mongoose'
import { flattenAllFields } from 'payload'

import type { MongooseAdapter } from '../index.js'

import { sanitizeRelationship } from './transform.js'

export const UNSUPPORTED = new Error('readDecode: unsupported')

const DATE = 1
const REL = 2
const GROUP = 3
const ARRAY = 4
const BLOCKS = 5
const PLAIN = 6

type Entry = { field: FlattenedField; kind: number }
type Plan = Map<string, Entry>

const plans = new WeakMap<FlattenedField[], null | Plan>()

// null: the fields hold something readDecode does not cover (a join), remembered as well.
function planOf(fields: FlattenedField[]): Plan {
  const cached = plans.get(fields)
  if (cached) {
    return cached
  }
  if (cached === null) {
    throw UNSUPPORTED
  }
  const plan: Plan = new Map()
  for (const field of fields) {
    if (!('name' in field) || plan.has(field.name)) {
      continue
    }
    let kind = PLAIN
    if (field.type === 'date') {
      kind = DATE
    } else if (field.type === 'relationship' || field.type === 'upload') {
      kind = REL
    } else if (field.type === 'join') {
      plans.set(fields, null)
      throw UNSUPPORTED
    } else if (field.type === 'array') {
      kind = ARRAY
    } else if (field.type === 'blocks') {
      kind = BLOCKS
    } else if ('flattenedFields' in field) {
      kind = GROUP
    }
    plan.set(field.name, { field, kind })
  }
  plans.set(fields, plan)
  return plan
}

function blockFields(
  field: Extract<FlattenedField, { type: 'blocks' }>,
  slug: string | undefined,
  config: SanitizedConfig,
): FlattenedField[] | undefined {
  const blockOrSlug = field.blocks.find(
    (each) => (typeof each === 'string' ? each : each.slug) === slug,
  )
  const block =
    typeof blockOrSlug === 'string'
      ? config.blocks?.find((each) => each.slug === blockOrSlug)
      : blockOrSlug
  return block?.flattenedFields
}

// Most keys and many values are ASCII: one native latin1 slice is much cheaper than a UTF-8 decode,
// above all on JavaScriptCore (Bun).
// `latin1Slice` is the native method behind toString('latin1'), without its argument checks.
type NodeBuffer = { latin1Slice(start: number, end: number): string } & Buffer

const text = (buf: Buffer, start: number, end: number): string => {
  for (let i = start; i < end; i++) {
    if (buf[i]! > 127) {
      return buf.toString('utf8', start, end)
    }
  }
  return (buf as NodeBuffer).latin1Slice(start, end)
}

const MAX = BigInt(Number.MAX_SAFE_INTEGER)
const MIN = BigInt(Number.MIN_SAFE_INTEGER)
const BLOCK_RESERVED = ['blockType']
const TOP_RESERVED = ['id', 'globalType', '_id']

class Reader {
  adapter: MongooseAdapter
  buf: Buffer
  config: SanitizedConfig
  key = ''
  v: unknown

  constructor(buf: Buffer, config: SanitizedConfig, adapter: MongooseAdapter) {
    this.buf = buf
    this.config = config
    this.adapter = adapter
  }

  // A row of a blocks field: its blockType, read ahead without decoding the rest.
  blockTypeOf(i: number): string | undefined {
    const buf = this.buf
    const end = i + buf.readInt32LE(i)
    i += 4
    while (i < end - 1) {
      const type = buf[i]!
      i = this.cstring(i + 1)
      if (this.key === 'blockType' && type === 0x02) {
        return text(buf, i + 4, i + 3 + buf.readInt32LE(i))
      }
      i = this.skip(type, i)
    }
    return undefined
  }

  cstring(i: number): number {
    const buf = this.buf
    let end = i
    while (buf[end] !== 0) {
      end++
    }
    this.key = text(buf, i, end)
    return end + 1
  }

  // A document; with a plan, keys outside it (and not reserved) are skipped.
  object(i: number, plan: null | Plan, reserved: null | string[]): number {
    const buf = this.buf
    const end = i + buf.readInt32LE(i)
    i += 4
    const out: Record<string, unknown> = {}
    while (i < end - 1) {
      const type = buf[i]!
      i = this.cstring(i + 1)
      const key = this.key
      if (plan === null) {
        i = this.value(type, i)
        out[key] = this.v
        continue
      }
      const entry = plan.get(key)
      if (entry === undefined) {
        if (reserved !== null && reserved.includes(key)) {
          i = this.value(type, i)
          out[key] = this.v
        } else {
          i = this.skip(type, i)
        }
        continue
      }
      const { field, kind } = entry
      if (kind === DATE) {
        i = this.value(type, i)
        out[key] = this.v instanceof Date ? this.v.toISOString() : this.v
      } else if (kind === REL) {
        i = this.value(type, i)
        out[key] = this.v
        if (this.v) {
          sanitizeRelationship({
            adapter: this.adapter,
            config: this.config,
            field: field as RelationshipField | UploadField,
            operation: 'read',
            ref: out,
            validateRelationships: true,
            value: this.v,
          })
        }
      } else if (kind === GROUP && type === 0x03 && 'flattenedFields' in field) {
        i = this.object(i, planOf(field.flattenedFields), null)
        out[key] = this.v
      } else if ((kind === ARRAY || kind === BLOCKS) && type === 0x04) {
        i = this.rows(i, field, kind)
        out[key] = this.v
      } else {
        i = this.value(type, i)
        out[key] = this.v
      }
    }
    this.v = out
    return end
  }

  // Rows of an array or blocks field, each with its fields' plan; a row that is not a document or
  // names an unknown block is dropped, as stripFields does.
  rows(i: number, field: FlattenedField, kind: number): number {
    const buf = this.buf
    const end = i + buf.readInt32LE(i)
    i += 4
    const out: unknown[] = []
    while (i < end - 1) {
      const type = buf[i]!
      while (buf[++i] !== 0) {
        // the row's index as a key
      }
      i++
      if (type !== 0x03) {
        i = this.value(type, i)
        if (this.v && typeof this.v === 'object') {
          throw UNSUPPORTED
        }
        continue
      }
      let fields: FlattenedField[] | undefined
      if (kind === ARRAY && 'flattenedFields' in field) {
        fields = field.flattenedFields
      } else if (field.type === 'blocks') {
        fields = blockFields(field, this.blockTypeOf(i), this.config)
      }
      if (!fields) {
        i = this.skip(0x03, i)
        continue
      }
      i = this.object(i, planOf(fields), kind === BLOCKS ? BLOCK_RESERVED : null)
      out.push(this.v)
    }
    this.v = out
    return end
  }

  // Skip one value of `type` at i, returning the next index.
  skip(type: number, i: number): number {
    const buf = this.buf
    switch (type) {
      case 0x01:
      case 0x09:
      case 0x11:
      case 0x12:
        return i + 8
      case 0x02:
      case 0x0d:
      case 0x0e:
        return i + 4 + buf.readInt32LE(i)
      case 0x03:
      case 0x04:
        return i + buf.readInt32LE(i)
      case 0x05:
        return i + 5 + buf.readInt32LE(i)
      case 0x06:
      case 0x0a:
      case 0x7f:
      case 0xff:
        return i
      case 0x07:
        return i + 12
      case 0x08:
        return i + 1
      case 0x10:
        return i + 4
      case 0x13:
        return i + 16
      default:
        throw UNSUPPORTED
    }
  }

  // A value outside any plan: what bson.deserialize gives with the driver's defaults.
  value(type: number, i: number): number {
    const buf = this.buf
    switch (type) {
      case 0x01:
        this.v = buf.readDoubleLE(i)
        return i + 8
      case 0x02: {
        const n = buf.readInt32LE(i)
        this.v = text(buf, i + 4, i + 3 + n)
        return i + 4 + n
      }
      case 0x03:
        return this.object(i, null, null)
      case 0x04: {
        const end = i + buf.readInt32LE(i)
        i += 4
        const out: unknown[] = []
        while (i < end - 1) {
          const t = buf[i]!
          while (buf[++i] !== 0) {
            // the item's index as a key
          }
          i = this.value(t, i + 1)
          out.push(this.v)
        }
        this.v = out
        return end
      }
      case 0x07:
        this.v = new Types.ObjectId(buf.subarray(i, i + 12))
        return i + 12
      case 0x08:
        this.v = buf[i] === 1
        return i + 1
      case 0x09:
        this.v = new Date(Number(buf.readBigInt64LE(i)))
        return i + 8
      case 0x0a:
        this.v = null
        return i
      case 0x10:
        this.v = buf.readInt32LE(i)
        return i + 4
      case 0x12: {
        const n = buf.readBigInt64LE(i)
        if (n > MAX || n < MIN) {
          throw UNSUPPORTED
        }
        this.v = Number(n)
        return i + 8
      }
      default:
        throw UNSUPPORTED
    }
  }
}

/** Whether readDecode can serve reads of this adapter at all. */
export const readDecodeApplies = (adapter: MongooseAdapter): boolean =>
  !adapter.payload.config.localization &&
  !adapter.allowAdditionalKeys &&
  !adapter.useBigIntForNumberIDs

/** The read result for one stored document, or throws UNSUPPORTED. */
export function readDecode(
  buf: Buffer,
  { adapter, fields }: { adapter: MongooseAdapter; fields: FlattenedField[] | unknown[] },
): Record<string, unknown> {
  const reader = new Reader(buf, adapter.payload.config, adapter)
  reader.object(0, planOf(flattenAllFields({ cache: true, fields: fields as never })), TOP_RESERVED)
  const doc = reader.v as Record<string, unknown>
  delete doc.__v
  const id = doc._id ?? doc.id
  delete doc._id
  doc.id = id instanceof Types.ObjectId ? id.toHexString() : id
  return doc
}
