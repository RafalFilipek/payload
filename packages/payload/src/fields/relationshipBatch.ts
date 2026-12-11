import type { PayloadRequest } from '../types/index.js'

// Digit: one query per collection for the relationship checks of one batch (the links of one rich text
// field), instead of one per checked value. Each check of a relationship with `filterOptions` reads
// the referenced documents (`id in [...]`, with the filter and read access). Inside a batch the first
// check for a collection, filter and access also asks for every id the batch announced, and the
// answers are remembered until the batch ends, so later checks ask nothing. The answer for each id is
// the same as its own query would give: the batch only groups ids that are checked anyway.
type ID = number | string

type Batch = {
  hints: ID[]
  memo: Map<string, Map<string, ID | null>>
  open: number
}

const batches = new WeakMap<object, Batch>()

/** Runs `run` with the relationship checks of `req` grouped, announcing the ids they will check. */
export const withRelationshipBatch = async <T>(
  { ids, req }: { ids: ID[]; req: PayloadRequest },
  run: () => Promise<T>,
): Promise<T> => {
  if (!ids.length) {
    return run()
  }
  let batch = batches.get(req)
  if (!batch) {
    batch = { hints: [], memo: new Map(), open: 0 }
    batches.set(req, batch)
  }
  batch.open++
  batch.hints.push(...ids)
  try {
    return await run()
  } finally {
    batch.open--
    if (batch.open === 0) {
      batches.delete(req)
    }
  }
}

const idKey = (id: ID): string => `${typeof id}:${String(id)}`

/** A filter that reads the same after JSON (no dates, ids or functions), so it can be a key. */
const plain = (value: unknown): boolean => {
  if (
    value === null ||
    typeof value === 'string' ||
    typeof value === 'number' ||
    typeof value === 'boolean'
  ) {
    return true
  }
  if (Array.isArray(value)) {
    return value.every(plain)
  }
  if (typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype) {
    return Object.values(value as object).every(plain)
  }
  return false
}

/**
 * The ids among `valueIDs` that exist for `collection` under `filter`, as the documents' own ids, or
 * undefined when `req` has no batch (or the filter cannot be a key): the caller then queries itself.
 * `query(ids)` reads the documents whose id is in `ids`, exactly as the caller would.
 */
export const batchedRelationshipIDs = async ({
  collection,
  filter,
  overrideAccess,
  query,
  req,
  valueIDs,
}: {
  collection: string
  filter: unknown
  overrideAccess?: boolean
  query: (ids: ID[]) => Promise<{ id: ID }[]>
  req: PayloadRequest
  valueIDs: ID[]
}): Promise<ID[] | undefined> => {
  const batch = batches.get(req)
  if (!batch || !plain(filter ?? null)) {
    return undefined
  }
  const key = JSON.stringify([collection, filter ?? null, Boolean(overrideAccess)])
  let memo = batch.memo.get(key)
  if (!memo) {
    memo = new Map()
    batch.memo.set(key, memo)
  }
  const known = memo
  const unknown = valueIDs.filter((id) => !known.has(idKey(id)))
  if (unknown.length) {
    const asked = new Map<string, ID>()
    for (const id of [...unknown, ...batch.hints]) {
      if (!known.has(idKey(id)) && !asked.has(idKey(id))) {
        asked.set(idKey(id), id)
      }
    }
    let docs: { id: ID }[]
    let ids = [...asked.values()]
    try {
      docs = await query(ids)
    } catch {
      // One announced id the database refuses must not fail the others: ask as before.
      ids = unknown
      docs = await query(ids)
    }
    const found = new Map(docs.map((doc) => [String(doc.id), doc.id]))
    for (const id of ids) {
      known.set(idKey(id), found.has(String(id)) ? found.get(String(id))! : null)
    }
  }
  const existing: ID[] = []
  for (const id of valueIDs) {
    const docID = known.get(idKey(id))
    if (docID !== null && docID !== undefined && !existing.includes(docID)) {
      existing.push(docID)
    }
  }
  return existing
}
