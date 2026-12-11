'use client'

import { getDataFromFormState } from 'payload/shared'
// Digit: the browser's side of dormant rows (forms/fieldSchemasToFormState/dormantRows.js). A dormant row holds only
// its data; the form asks the server for its fields when the row is opened, before its fields are copied, and before
// errors are shown in it. Until then nothing in the form tells it from a built row, apart from the row's fields not
// being mounted.
const isRowIndex = (segment: any) => segment !== '' && /^\d+$/.test(segment)
/** The dormant rows (`{ path, rowIndex }`) that hold `fieldPath`. */
const dormantRowsHolding = (state: any, fieldPath: any) => {
  const segments = fieldPath.split('.')
  const found: any[] = []
  for (let index = 1; index < segments.length; index++) {
    if (!isRowIndex(segments[index])) {
      continue
    }
    const path = segments.slice(0, index).join('.')
    const rowIndex = Number(segments[index])
    if (state[path]?.rows?.[rowIndex]?.dormant === true) {
      found.push({
        path,
        rowIndex,
      })
    }
  }
  return found
}
/** Is `fieldPath` inside a dormant row? */
export const isInDormantRow = (state: any, fieldPath: any) =>
  dormantRowsHolding(state, fieldPath).length > 0
/** Dormant rows by their list: `Map(path → row indexes)`. */
const byList = (rows: any) => {
  const lists = new Map<any, any>()
  for (const { path, rowIndex } of rows) {
    const indexes = lists.get(path) ?? []
    if (!indexes.includes(rowIndex)) {
      indexes.push(rowIndex)
    }
    lists.set(path, indexes)
  }
  return lists
}
/** The dormant rows holding any of `fieldPaths`. */
export const dormantRowsAt = (state: any, fieldPaths: any) =>
  byList(fieldPaths.flatMap((fieldPath) => dormantRowsHolding(state, fieldPath)))
/** Dormant rows the editor opened (`path` given) or that hold an error: they need their fields. */
export const dormantRowsToWake = (state: any, path: any) => {
  const rows: any[] = []
  const paths = path === undefined ? Object.keys(state) : [path]
  for (const listPath of paths) {
    const field = state[listPath]
    if (!Array.isArray(field?.rows)) {
      continue
    }
    field.rows.forEach((row: any, rowIndex: any) => {
      if (row?.dormant !== true) {
        return
      }
      const opened = row.collapsed === false
      const prefix = `${listPath}.${rowIndex}.`
      if (
        opened ||
        (Array.isArray(field.errorPaths) &&
          field.errorPaths.some((errorPath) => errorPath.startsWith(prefix)))
      ) {
        rows.push({
          path: listPath,
          rowIndex,
        })
      }
    })
  }
  return byList(rows)
}
/** The entries of one row, without the block name the editor can change in the row's header. */
export const rowEntries = (state: any, prefix: any) => {
  const entries = new Map<any, any>()
  for (const key of Object.keys(state)) {
    if (key.startsWith(prefix) && key !== `${prefix}blockName`) {
      entries.set(key, state[key])
    }
  }
  return entries
}
export const sameEntries = (a: any, b: any) =>
  a.size === b.size && [...a].every(([key, field]) => b.get(key) === field)
// The form of a `getFields` (stable for a form's life), so row actions that know only `getFields` can wake rows.
const forms = new WeakMap<object, any>()
export const registerForm = (getFields: any, contextRef: any) => {
  forms.set(getFields, contextRef)
}
/**
 * Runs `action` once the given rows of the list at `path` (all its rows without `rowIndexes`) are built: a copy of a
 * row must carry its fields, not only its data.
 */
export const whenAwake = (getFields: any, path: any, rowIndexes: any, action: any) => {
  const form = forms.get(getFields)?.current
  const rows = getFields?.()?.[path]?.rows ?? []
  const indexes = (rowIndexes ?? rows.map((_row: any, index: any) => index)).filter(
    (index) => rows[index]?.dormant === true,
  )
  if (!form?.wakeRows || indexes.length === 0) {
    action()
    return
  }
  void form.wakeRows(path, indexes).then((awake) => {
    if (awake) {
      action()
    }
  })
}
/** Same data, a key holding `undefined` counting as a missing key (as on the server, after JSON). */
const sameData = (a: any, b: any) => {
  if (a === b) {
    return true
  }
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) {
    return false
  }
  if (Array.isArray(a) !== Array.isArray(b)) {
    return false
  }
  if (Array.isArray(a)) {
    return a.length === b.length && a.every((item: any, index: any) => sameData(item, b[index]))
  }
  const keys = new Set([...Object.keys(a), ...Object.keys(b)])
  for (const key of keys) {
    if (!sameData(a[key], b[key])) {
      return false
    }
  }
  return true
}
/** The row at `rowIndex` of the list at `path` in a document's data. */
const rowOf = (data: any, path: any, rowIndex: any) => {
  let value = data
  for (const segment of path.split('.')) {
    value = value && typeof value === 'object' ? value[segment] : undefined
  }
  return Array.isArray(value) ? value[rowIndex] : undefined
}
/**
 * The copy of the form state a request sends: a dormant row goes as its data (`rows[i].dormantData`) instead of its
 * entries, the same data the form's other readers get from them. The server puts it back into the document's data and
 * leaves the row's entries to the browser while that data stays the same. With the saved document (`savedData`, the
 * refresh after a save) a row whose data is the saved row's goes as `dormantDataIsSaved` only. Changes the copy
 * (`state`) in place.
 */
export const compactDormantRows = (state: any, savedData: any) => {
  const rows = new Map<any, any>()
  for (const key of Object.keys(state)) {
    const segments = key.split('.')
    const index = segments.findIndex(isRowIndex)
    if (index < 1 || index === segments.length - 1) {
      continue
    }
    const path = segments.slice(0, index).join('.')
    const rowIndex = Number(segments[index])
    const row = state[path]?.rows?.[rowIndex]
    if (row?.dormant !== true) {
      continue
    }
    const found = rows.get(row) ?? {
      entries: {},
      path,
      rowIndex,
    }
    found.entries[segments.slice(index + 1).join('.')] = state[key]
    rows.set(row, found)
    delete state[key]
  }
  for (const [row, { entries, path, rowIndex }] of rows) {
    const rowData = getDataFromFormState(entries, true)
    const savedRow = savedData ? rowOf(savedData, path, rowIndex) : undefined
    if (savedRow && savedRow.id === row.id && sameData(rowData, savedRow)) {
      row.dormantDataIsSaved = true
    } else {
      row.dormantData = rowData
    }
  }
  return state
}
