import type { FormState } from 'payload'

/**
 * Digit: after a render every field state holds `lastRenderedPath` equal to its own key, and every row
 * the path of the row. On a big document those copies of the keys were a fifth of the edit view's
 * answer and of every form state request and answer. Between server and browser a path equal to the
 * key travels as `true` and is turned back into the key on arrival. A path that differs (a row moved
 * after its fields were rendered) travels as it is, and a missing one stays missing, so the server
 * renders again exactly what it rendered again before.
 */
type Row = { lastRenderedPath?: boolean | string } & Record<string, unknown>
type FieldLike = { lastRenderedPath?: boolean | string; rows?: Row[] } & Record<string, unknown>

const packRows = (path: string, rows: Row[]): Row[] =>
  rows.map((row, index) =>
    row?.lastRenderedPath === `${path}.${index}` ? { ...row, lastRenderedPath: true } : row,
  )

const unpackRows = (path: string, rows: Row[]): Row[] =>
  rows.map((row, index) =>
    row?.lastRenderedPath === true ? { ...row, lastRenderedPath: `${path}.${index}` } : row,
  )

const mapState = <T>(state: T, mapField: (path: string, field: FieldLike) => FieldLike): T => {
  if (!state || typeof state !== 'object') {
    return state
  }
  const result: Record<string, unknown> = {}
  for (const [path, field] of Object.entries(state)) {
    result[path] = field && typeof field === 'object' ? mapField(path, field as FieldLike) : field
  }
  return result as T
}

export const packRenderedPaths = <T extends FormState | undefined>(state: T): T =>
  mapState(state, (path, field) => {
    const packed: FieldLike = { ...field }
    if (field.lastRenderedPath === path) {
      packed.lastRenderedPath = true
    }
    if (Array.isArray(field.rows)) {
      packed.rows = packRows(path, field.rows)
    }
    return packed
  })

export const unpackRenderedPaths = <T extends FormState | undefined>(state: T): T =>
  mapState(state, (path, field) => {
    const unpacked: FieldLike = { ...field }
    if (field.lastRenderedPath === true) {
      unpacked.lastRenderedPath = path
    }
    if (Array.isArray(field.rows)) {
      unpacked.rows = unpackRows(path, field.rows)
    }
    return unpacked
  })
