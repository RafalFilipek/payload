// Digit: reads that skip Mongoose's lean decode and the adapter's transform. The driver returns the
// stored bytes (`raw: true`) and readDecode turns each into the read result in one pass. The filter is
// still cast by Mongoose, so a query matches exactly the documents it matched before. A document
// readDecode cannot handle is decoded the old way and left for transform (it is not in DECODED).
import type { ClientSession, Model as MongooseModel } from 'mongoose'
import type { FlattenedField } from 'payload'

import mongoose from 'mongoose'

import type { MongooseAdapter } from '../index.js'

import { readDecode, readDecodeApplies, UNSUPPORTED } from './readDecode.js'

/** Documents already in their read shape: transform must leave them alone. */
export const DECODED = new WeakSet<object>()

/**
 * Whether reads of this collection take the raw path: not for a collection with join fields, whose
 * values the adapter resolves from Mongoose documents (resolveJoins) and readDecode does not cover.
 */
export const rawReadEnabled = (
  adapter: MongooseAdapter,
  collectionConfig: { joins?: Record<string, unknown> },
): boolean => readDecodeApplies(adapter) && Object.keys(collectionConfig.joins ?? {}).length === 0

type CollationOptions = Record<string, unknown>
type Fields = FlattenedField[] | unknown[]
type Doc = Record<string, unknown>

const nativeOf = (adapter: MongooseAdapter, Model: MongooseModel<any>) =>
  adapter.connection.db!.collection(Model.collection.collectionName)

const castFilter = (Model: MongooseModel<any>, query: Record<string, unknown>) =>
  Model.find(query).cast(Model)

function decodeAll(adapter: MongooseAdapter, fields: Fields, bufs: Buffer[]): Doc[] {
  return bufs.map((buf) => {
    try {
      const doc = readDecode(buf, { adapter, fields })
      DECODED.add(doc)
      return doc
    } catch (error) {
      if (error !== UNSUPPORTED) {
        throw error
      }
      return mongoose.mongo.BSON.deserialize(buf)
    }
  })
}

type RawOptions = {
  allowDiskUse?: boolean
  collation?: CollationOptions
  limit?: number
  projection?: Record<string, unknown>
  raw: true
  session?: ClientSession
  skip?: number
  sort?: Record<string, unknown>
}

const nonEmpty = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === 'object' && Object.keys(value as object).length > 0

/**
 * A stand-in for the Mongoose query mongoose-paginate-v2 builds (its `customFind` option): paginate
 * keeps counting and building the page meta, only the documents come from the stored bytes.
 */
export function rawFindQuery(adapter: MongooseAdapter, Model: MongooseModel<any>, fields: Fields) {
  return function (
    query: Record<string, unknown>,
    projection: Record<string, unknown> | undefined,
    options: { collation?: CollationOptions; session?: ClientSession | null } = {},
  ) {
    const opts: RawOptions = { raw: true }
    if (options.session) {
      opts.session = options.session
    }
    if (options.collation) {
      opts.collation = options.collation
    }
    if (nonEmpty(projection)) {
      opts.projection = projection
    }
    const q = {
      allowDiskUse() {
        opts.allowDiskUse = true
        return q
      },
      exec: async (): Promise<Doc[]> => {
        const bufs = (await nativeOf(adapter, Model)
          .find(castFilter(Model, query), opts as never)
          .toArray()) as unknown as Buffer[]
        return decodeAll(adapter, fields, bufs)
      },
      lean() {
        return q
      },
      limit(n: number) {
        if (n) {
          opts.limit = n
        }
        return q
      },
      populate() {
        throw new Error('rawFindQuery does not populate')
      },
      read(pref?: unknown) {
        if (pref) {
          throw new Error('rawFindQuery does not take a read preference')
        }
        return q
      },
      select(select?: unknown) {
        if (select) {
          throw new Error('rawFindQuery does not select')
        }
        return q
      },
      skip(n: number) {
        if (n) {
          opts.skip = n
        }
        return q
      },
      sort(sort?: Record<string, unknown>) {
        if (nonEmpty(sort)) {
          opts.sort = sort
        }
        return q
      },
    }
    return q
  }
}

export async function rawFindOne(
  adapter: MongooseAdapter,
  Model: MongooseModel<any>,
  fields: Fields,
  query: Record<string, unknown>,
  { projection, session }: { projection?: unknown; session?: ClientSession | null },
): Promise<Doc | null> {
  const opts: RawOptions = { raw: true }
  if (session) {
    opts.session = session
  }
  if (nonEmpty(projection)) {
    opts.projection = projection
  }
  const buf = (await nativeOf(adapter, Model).findOne(
    castFilter(Model, query),
    opts as never,
  )) as unknown as Buffer | null
  return buf ? decodeAll(adapter, fields, [buf])[0]! : null
}
