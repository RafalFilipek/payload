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
export const rawReadEnabled = (adapter: MongooseAdapter, entityConfig: object): boolean =>
  readDecodeApplies(adapter) &&
  !('joins' in entityConfig && Object.keys(entityConfig.joins ?? {}).length > 0)

type CollationOptions = Record<string, unknown>
type Fields = FlattenedField[] | unknown[]
type Doc = Record<string, unknown>

const nativeOf = (adapter: MongooseAdapter, Model: MongooseModel<any>) =>
  adapter.connection.db!.collection(Model.collection.collectionName)

type MongooseQueryInternals = {
  _applyPaths: () => void
  _fields?: Record<string, unknown>
}

/**
 * The filter and projection exactly as Mongoose would send them: the filter cast to the schema, and
 * the projection with what Mongoose adds to it (the blockType of a blocks row, a block being an
 * embedded discriminator; schema paths with `select: false` left out).
 */
function mongooseRequest(
  Model: MongooseModel<any>,
  query: Record<string, unknown>,
  projection: unknown,
): { filter: Record<string, unknown>; projection?: Record<string, unknown> } {
  const mQuery = Model.find(query, nonEmpty(projection) ? projection : undefined)
  const filter = mQuery.cast(Model)
  const internals = mQuery as unknown as MongooseQueryInternals
  internals._applyPaths()
  return nonEmpty(internals._fields) ? { filter, projection: internals._fields } : { filter }
}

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

const FIND_OPTIONS = new Set(['collation', 'limit', 'session', 'skip'])

/**
 * A stand-in for the Mongoose query mongoose-paginate-v2 builds (its `customFind` option): paginate
 * keeps counting and building the page meta, only the documents come from the stored bytes.
 */
export function rawFindQuery(adapter: MongooseAdapter, Model: MongooseModel<any>, fields: Fields) {
  return function (
    query: Record<string, unknown>,
    projection: Record<string, unknown> | undefined,
    options: {
      collation?: CollationOptions
      limit?: number
      session?: ClientSession | null
      skip?: number
    } = {},
  ) {
    const unknown = Object.keys(options).filter((key) => !FIND_OPTIONS.has(key))
    if (unknown.length > 0) {
      throw new Error(`rawFindQuery does not take the find options ${unknown.join(', ')}`)
    }
    const opts: RawOptions = { raw: true }
    // Mongoose's find takes limit and skip from the options too; paginate passes them there when
    // pagination is off (version housekeeping skips the versions it keeps this way).
    if (options.limit) {
      opts.limit = options.limit
    }
    if (options.skip) {
      opts.skip = options.skip
    }
    if (options.session) {
      opts.session = options.session
    }
    if (options.collation) {
      opts.collation = options.collation
    }
    const request = mongooseRequest(Model, query, projection)
    if (request.projection) {
      opts.projection = request.projection
    }
    const q = {
      allowDiskUse() {
        opts.allowDiskUse = true
        return q
      },
      exec: async (): Promise<Doc[]> => {
        const bufs = (await nativeOf(adapter, Model)
          .find(request.filter, opts as never)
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
  const request = mongooseRequest(Model, query, projection)
  if (request.projection) {
    opts.projection = request.projection
  }
  const buf = (await nativeOf(adapter, Model).findOne(
    request.filter,
    opts as never,
  )) as unknown as Buffer | null
  return buf ? decodeAll(adapter, fields, [buf])[0]! : null
}
