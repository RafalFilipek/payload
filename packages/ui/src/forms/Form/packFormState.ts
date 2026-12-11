import type { FormState } from 'payload'

// Digit: a compact form-state request and an answer with only the changed fields.
//
// On every typing pause the form sent its whole state (every field: value, initialValue, valid, passesCondition,
// lastRenderedPath, rows) and the server answered with the whole state again, of which the browser keeps only the
// fields that changed. On a page of 11.5k fields that is 2.3 MB up and 1.6 MB down per pause, and encoding and
// decoding them is a quarter of the server's CPU for the request.
//
// `packFormState` drops what the server can rebuild exactly: `valid: true`, `passesCondition: true`, a
// `lastRenderedPath` equal to the field's (or row's) own path, and an `initialValue` equal to `value`. A bit mask
// under `$` says which ones were dropped, so `unpackFormState` restores the same state before anything reads it.
// No server state is kept between requests: every request is complete on its own.
//
// `formStateChanges` keeps of the server's answer only the fields whose merge into the state the browser sent would
// change something. It follows the rules of the browser's merge of a refresh (`mergeServerFormState` without
// `acceptValues`) field by field, without building the merged state. The browser keeps every field missing from an
// answer as it is, so it ends in the same state as with the full answer.
const VALID = 1
const PASSES_CONDITION = 2
const RENDERED_AT_PATH = 4
const INITIAL_IS_VALUE = 8
const sameValue = (a: any, b: any): boolean => {
  if (a === b) {
    return true
  }
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) {
    return false
  }
  if (Array.isArray(a)) {
    if (!Array.isArray(b) || a.length !== b.length) {
      return false
    }
    for (let i = 0; i < a.length; i++) {
      if (!sameValue(a[i], b[i])) {
        return false
      }
    }
    return true
  }
  if (Array.isArray(b)) {
    return false
  }
  const keys = Object.keys(a)
  if (keys.length !== Object.keys(b).length) {
    return false
  }
  for (const key of keys) {
    if (!Object.hasOwn(b, key) || !sameValue(a[key], b[key])) {
      return false
    }
  }
  return true
}
/** Packs a copy of the form state in place (the caller passes its own deep copy). */
export const packFormState = (state: FormState): FormState => {
  for (const path of Object.keys(state)) {
    const field = state[path] as any
    if (!field || typeof field !== 'object') {
      continue
    }
    let packed = 0
    if (field.valid === true) {
      delete field.valid
      packed |= VALID
    }
    if (field.passesCondition === true) {
      delete field.passesCondition
      packed |= PASSES_CONDITION
    }
    if (field.lastRenderedPath === path) {
      delete field.lastRenderedPath
      packed |= RENDERED_AT_PATH
    }
    if ('initialValue' in field && 'value' in field && sameValue(field.initialValue, field.value)) {
      delete field.initialValue
      packed |= INITIAL_IS_VALUE
    }
    if (Array.isArray(field.rows)) {
      for (let i = 0; i < field.rows.length; i++) {
        const row = field.rows[i]
        if (row && row.lastRenderedPath === `${path}.${i}`) {
          delete row.lastRenderedPath
          row.$ = RENDERED_AT_PATH
        }
      }
    }
    if (packed) {
      field.$ = packed
    }
  }
  return state
}
/** Restores in place what `packFormState` dropped. */
export const unpackFormState = (state: FormState): FormState => {
  for (const path of Object.keys(state)) {
    const field = state[path] as any
    if (!field || typeof field !== 'object') {
      continue
    }
    const packed = field.$
    if (typeof packed === 'number') {
      delete field.$
      if (packed & VALID) {
        field.valid = true
      }
      if (packed & PASSES_CONDITION) {
        field.passesCondition = true
      }
      if (packed & RENDERED_AT_PATH) {
        field.lastRenderedPath = path
      }
      if (packed & INITIAL_IS_VALUE) {
        field.initialValue = field.value
      }
    }
    if (Array.isArray(field.rows)) {
      for (let i = 0; i < field.rows.length; i++) {
        const row = field.rows[i]
        if (row && row.$ === RENDERED_AT_PATH) {
          delete row.$
          row.lastRenderedPath = `${path}.${i}`
        }
      }
    }
  }
  return state
}
// Keys the merge of a refresh treats by its own rules (values stay the browser's).
const MERGE_RULE_KEYS = new Set<string>([
  'addedByServer',
  'blocksFilterOptions',
  'errorPaths',
  'initialValue',
  'passesCondition',
  'rows',
  'valid',
  'value',
])
const rowsChange = (incoming: any, current: any): boolean => {
  if (!Array.isArray(current.rows)) {
    return true
  }
  const currentRows = current.rows
  const rowCount = currentRows.length
  for (const row of incoming.rows) {
    const index = currentRows.findIndex((existingRow: any) => existingRow.id === row.id)
    if (index > -1) {
      const currentRow = currentRows[index]
      for (const key of Object.keys(row)) {
        if (!(key in currentRow) || !sameValue(row[key], currentRow[key])) {
          return true
        }
      }
    } else if (row.addedByServer) {
      return true
    }
  }
  if ('value' in incoming) {
    const value = rowCount === 0 && current.value === null ? null : rowCount
    return !(Object.hasOwn(current, 'value') && current.value === value)
  }
  return false
}
/** Would merging `incoming` into `current` (a refresh, see mergeServerFormState.js) change `current`? */
const fieldChanges = (incoming: any, current: any): boolean => {
  for (const key of Object.keys(incoming)) {
    if (MERGE_RULE_KEYS.has(key) && !(key === 'rows' && !Array.isArray(incoming.rows))) {
      continue
    }
    if (!(key in current) || !sameValue(incoming[key], current[key])) {
      return true
    }
  }
  if (
    'passesCondition' in incoming &&
    incoming.passesCondition === false &&
    current.passesCondition !== false
  ) {
    return true
  }
  if (incoming.passesCondition !== false && current.passesCondition !== true) {
    return true
  }
  if (incoming.valid === false ? current.valid !== false : current.valid !== true) {
    return true
  }
  if ('errorPaths' in incoming) {
    if (!('errorPaths' in current) || !sameValue(incoming.errorPaths, current.errorPaths)) {
      return true
    }
  } else if (
    'errorPaths' in current &&
    !(Array.isArray(current.errorPaths) && current.errorPaths.length === 0)
  ) {
    return true
  }
  if ('blocksFilterOptions' in incoming && incoming.blocksFilterOptions) {
    if (
      !('blocksFilterOptions' in current) ||
      !sameValue(incoming.blocksFilterOptions, current.blocksFilterOptions)
    ) {
      return true
    }
  } else if ('blocksFilterOptions' in current) {
    return true
  }
  if ('addedByServer' in current) {
    return true
  }
  return Array.isArray(incoming.rows) && rowsChange(incoming, current)
}
/**
 * The fields of `incomingState` that change `sentState` when the browser merges them (a refresh: the browser keeps
 * its own values and rows). `sentState` is the unpacked state the browser sent with the request.
 */
export const formStateChanges = ({
  incomingState,
  sentState,
}: {
  incomingState: FormState
  sentState: FormState
}): FormState => {
  const changes: FormState = {}
  for (const path of Object.keys(incomingState)) {
    const incoming = incomingState[path] as any
    const current = sentState[path]
    if (!current) {
      if (incoming.addedByServer) {
        changes[path] = incoming
      }
      continue
    }
    // `file` is sent without its File object, so the copy the server compares with is not the browser's.
    if (path === 'file' || fieldChanges(incoming, current)) {
      changes[path] = incoming
    }
  }
  return changes
}
