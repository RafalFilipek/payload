import { SYNC } from './drive.js'
// Digit: dormant rows. A collapsed row of a list at the top of the document (a page's sections) arrives in the
// browser as its data only: every field of the row that adds to the document's data keeps its key and its value
// (and a list's row ids), and nothing else: no rendered components, no conditions, no validation, no field that
// holds no data. Every reader of the form's data (saving, autosave, live preview, row labels, the form state the
// browser sends) gets the same data as from the full state, in the same order. The browser builds the row's fields
// when it opens the row the first time (`wakeRows`): the server builds that row exactly as it builds it on opening
// the document (`wakeRows` of buildFormState), and the form replaces the row's entries (`WAKE_ROW`).
//
// Each build marks its state object here (as ./dependencies.js does): `dormantRows` lets a collapsed row start
// dormant, `skipDormantData` leaves a dormant row's entries to the browser (a plain refresh keeps the browser's
// values), `wakeRows` builds only the named rows.
//
// The browser sends a dormant row as its data (`rows[i].dormantData`), not as its entries: `withDormantData` puts
// it back into the document's data, and a build whose data for the row is the same leaves the row's entries to the
// browser (`addDormantRow`). Requests and answers do not grow with the dormant rows. Docs: „Łatki Payloada” in programisci/osadzanie.
const modes = new WeakMap<object, any>()
const dataOnlyStates = new WeakSet<object>()
export const setBuildMode = (state: any, mode: any) => {
  modes.set(state, mode)
}
const modeOf = (state: any) => modes.get(state)
/** A walk that only collects a dormant row's data: no components, no `filterOptions` for the browser. */
export const isDataOnly = (state: any) => dataOnlyStates.has(state)
const isRowIndex = (segment: any) => segment !== '' && /^\d+$/.test(segment)
/** A list outside every row: its rows can be dormant (rows inside them are built with their row). */
const isTopLevel = (path: any) => !path.split('.').some(isRowIndex)
/**
 * Does the row start dormant? Only a list outside every row. In a build from the browser's state a row stays as the
 * browser has it; otherwise (opening the document, a reset) a collapsed row starts dormant.
 */
export const isDormantRow = ({ collapsed, path, previousFormState, previousRow, state }: any) => {
  const mode = modeOf(state)
  if (!mode || mode.wakeRows || !isTopLevel(path)) {
    return false
  }
  if (previousFormState) {
    return previousRow?.dormant === true
  }
  return mode.dormantRows === true && collapsed === true
}
/** A plain refresh: the browser keeps its values, so a dormant row's entries are left out of the answer. */
const skipsDormantData = (state: any) => modeOf(state)?.skipDormantData === true
/** Same data, a key holding `undefined` counting as a missing key (the browser's data crosses JSON). */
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
/** The data the browser sent for a dormant row in place of its entries (forms/Form/dormantRows.js). */
const browserData = (previousRow: any) => {
  const data = previousRow?.dormantData
  return data && typeof data === 'object' && !Array.isArray(data) ? data : undefined
}
const isPlainPath = (path: any) =>
  path
    .split('.')
    .every(
      (segment) => segment !== '__proto__' && segment !== 'constructor' && segment !== 'prototype',
    )
/**
 * Puts the data of the dormant rows the browser sent compactly (`rows[i].dormantData`, forms/Form/dormantRows.js)
 * back into the document's data built from the browser's state, so conditions, validation and defaults read the
 * same data as when the browser sent every entry of the row.
 */
export const withDormantData = (data: any, formState: any) => {
  if (!formState || typeof formState !== 'object') {
    return data
  }
  for (const path of Object.keys(formState)) {
    const field = formState[path]
    if (
      !Array.isArray(field?.rows) ||
      field.disableFormData === true ||
      !isTopLevel(path) ||
      !isPlainPath(path)
    ) {
      continue
    }
    field.rows.forEach((row: any, rowIndex: any) => {
      const rowData = row?.dormant === true ? browserData(row) : undefined
      if (!rowData) {
        return
      }
      const segments = path.split('.')
      let parent = data
      for (const segment of segments.slice(0, -1)) {
        if (!parent[segment] || typeof parent[segment] !== 'object') {
          parent[segment] = {}
        }
        parent = parent[segment]
      }
      const name = segments[segments.length - 1]
      if (!Array.isArray(parent[name])) {
        parent[name] = []
      }
      parent[name][rowIndex] = rowData
    })
  }
  return data
}
/** A row's entry as a dormant row keeps it: what the data, the row actions and the errors read. */
const dormantEntry = (field: any) => {
  if (!field || field.disableFormData === true) {
    return undefined
  }
  const entry: any = {}
  if ('value' in field) {
    entry.value = field.value
  }
  if (Array.isArray(field.rows)) {
    entry.rows = field.rows.map((row) =>
      row.blockType === undefined
        ? {
            id: row.id,
          }
        : {
            id: row.id,
            blockType: row.blockType,
          },
    )
  }
  if (field.passesCondition === false) {
    entry.passesCondition = false
  }
  if (field.valid === false) {
    entry.valid = false
    if ('errorMessage' in field) {
      entry.errorMessage = field.errorMessage
    }
  }
  if (Array.isArray(field.errorPaths) && field.errorPaths.length > 0) {
    entry.errorPaths = field.errorPaths
  }
  return entry
}
const SKIP = 'skip'
const ALL = 'all'
const INVALID = 'invalid'
/**
 * Which of a dormant row's entries a build puts into its answer. Where the browser holds the row's entries and sent
 * the row as its data, and the build's data for the row is that data, the browser's entries are already right: the
 * row is not walked, or walked only for its errors when the build validates. Otherwise (opening the document, a reset,
 * a save whose hooks changed the row) every entry is built, as on opening.
 */
const dormantRowAnswer = (state: any, args: any, previousRow: any) => {
  if (skipsDormantData(state)) {
    return SKIP
  }
  // After a save the browser names the rows whose data is the saved document's instead of sending it again.
  const same = previousRow?.dormantDataIsSaved === true && modeOf(state)?.savedData === true
  const sent = same ? undefined : browserData(previousRow)
  if (!same && (!sent || !sameData(args.data, sent))) {
    return ALL
  }
  return args.skipValidation ? SKIP : INVALID
}
/**
 * Walks a dormant row as the full build does (same conditions, access, defaults and validation), but into a state of
 * its own and without rendering, and puts the row's entries into `state` in the order the full build puts them (only
 * its invalid ones when the browser already holds the rest). Takes the arguments of iterateFields and the row the
 * browser sent; returns what iterateFields returns (SYNC or a promise).
 */
export const addDormantRow = (iterateFields: any, args: any, previousRow: any) => {
  const answer = dormantRowAnswer(args.state, args, previousRow)
  if (answer === SKIP) {
    return SYNC
  }
  const rowState: any = {}
  dataOnlyStates.add(rowState)
  const result = iterateFields({
    ...args,
    renderFieldFn: undefined,
    state: rowState,
  })
  const copy = () => {
    for (const key of Object.keys(rowState)) {
      const entry =
        answer === ALL || rowState[key]?.valid === false ? dormantEntry(rowState[key]) : undefined
      if (entry) {
        args.state[key] = entry
      }
    }
  }
  if (result === SYNC || result === undefined) {
    copy()
    return SYNC
  }
  return Promise.resolve(result).then(copy)
}
/** The rows a wake builds (row paths), or undefined in every other build. */
const wakeRowsOf = (state: any) => modeOf(state)?.wakeRows
const isInside = (path: any, rowPaths: any) =>
  rowPaths.some((rowPath) => path.startsWith(`${rowPath}.`))
/**
 * In a wake, is the field worth walking? A field inside a woken row is, a list holding one, and a field holding no
 * data of its own (an unnamed tab, row or collapsible may hold the list). Every other field is left out.
 */
export const wakeSkipsField = ({ affectsData, path, state }: any) => {
  const rowPaths = wakeRowsOf(state)
  if (!rowPaths || !affectsData) {
    return false
  }
  return !isInside(path, rowPaths) && !rowPaths.some((rowPath) => rowPath.startsWith(`${path}.`))
}
/** In a wake, is the row one to build? */
export const wakeSkipsRow = (state: any, rowPath: any) => {
  const rowPaths = wakeRowsOf(state)
  return Boolean(rowPaths) && !rowPaths.includes(rowPath) && !isInside(rowPath, rowPaths)
}
/** In a wake, only fields inside the woken rows are rendered (not the list's row labels again). */
export const wakeSkipsRender = (state: any, path: any) => {
  const rowPaths = wakeRowsOf(state)
  return Boolean(rowPaths) && !isInside(path, rowPaths)
}
/** The answer to a wake: the woken rows' entries. */
export const wokenRowsState = (state: any, rowPaths: any) => {
  const answer: any = {}
  for (const key of Object.keys(state)) {
    if (isInside(key, rowPaths)) {
      answer[key] = state[key]
    }
  }
  return answer
}
