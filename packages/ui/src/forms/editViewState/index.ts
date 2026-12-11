/**
 * Digit: the edit view's form state travels to the browser without the parts the browser can rebuild
 * exactly. On a long page these were about a fifth of the edit view's answer:
 * - `initialValue` that is the very same value as `value` (on the first build every field);
 * - a row's `isLoading: false` and `addedByServer: true` (every row of a first build);
 * - `addedByServer: true` on the `blockType` and `blockName` entries of every block row;
 * - each relationship's `filterOptions`: the objects go once in `packing.filterOptions`, a field
 *   names them by their place there (Flight would send a long reference for every field instead).
 * `packEditViewState` checks that the browser can rebuild each of these exactly; when it cannot (a state
 * this module does not expect), it sends the state as it is and no `packing`. `unpackEditViewState`
 * rebuilds the state the server built: the same keys, the same values, `initialValue` the same object
 * as `value`, shared filter objects shared again. Undefined values count as missing, as in Flight.
 * Only the edit view uses it (views/Document → DocumentInfoProvider); form state requests do not.
 * Docs: „Łatki Payloada” in programisci/osadzanie.
 */
import type { FormState } from 'payload'

/** How the edit view packed its form state: the relationship filter objects, named by their place. */
export type EditViewStatePacking = {
  filterOptions: unknown[]
}

type Loose = Record<string, any>

const isPlainObject = (value: unknown): value is Loose =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
const blockRowKeys = (path: string, rows: unknown[]): string[] => {
  const keys: string[] = []
  rows.forEach((row: any, index) => {
    if (row?.blockType !== undefined) {
      keys.push(`${path}.${index}.blockType`, `${path}.${index}.blockName`)
    }
  })
  return keys
}
/** The browser rebuilds `isLoading: false` and `addedByServer: true` on every row. */
const packRow = (row: unknown): Loose | undefined => {
  if (!isPlainObject(row) || row.isLoading !== false || row.addedByServer !== true) {
    return undefined
  }
  const { addedByServer, isLoading, ...packed } = row
  return packed
}
const packFilterOptions = (
  filterOptions: Loose,
  table: unknown[],
  places: Map<unknown, number>,
): Loose | undefined => {
  const packed: Loose = {}
  for (const [relation, options] of Object.entries(filterOptions)) {
    if (typeof options === 'number') {
      return undefined
    }
    if (options !== null && typeof options === 'object') {
      let place = places.get(options)
      if (place === undefined) {
        place = table.length
        table.push(options)
        places.set(options, place)
      }
      packed[relation] = place
    } else {
      packed[relation] = options
    }
  }
  return packed
}
const packField = (
  path: string,
  field: Loose,
  table: unknown[],
  places: Map<unknown, number>,
  marked: Set<string>,
): Loose | undefined => {
  const { addedByServer, filterOptions, initialValue, rows, ...rest } = field as Loose
  const packed: Loose = rest
  if (addedByServer !== undefined) {
    if (addedByServer !== true) {
      return undefined
    }
    marked.add(path)
  }
  if (initialValue !== undefined && !Object.is(initialValue, field.value)) {
    packed.initialValue = initialValue
  } else if (initialValue === undefined && field.value !== undefined) {
    return undefined
  }
  if (rows !== undefined) {
    if (!Array.isArray(rows)) {
      return undefined
    }
    packed.rows = []
    for (const row of rows) {
      const packedRow = packRow(row)
      if (!packedRow) {
        return undefined
      }
      packed.rows.push(packedRow)
    }
  }
  if (filterOptions !== undefined) {
    packed.filterOptions = isPlainObject(filterOptions)
      ? packFilterOptions(filterOptions, table, places)
      : filterOptions
    if (packed.filterOptions === undefined) {
      return undefined
    }
  }
  return packed
}
/** Returns the state to send and `packing`, or the state as it is and no `packing`. */
export const packEditViewState = (
  state: FormState,
): { packing: EditViewStatePacking | undefined; state: FormState } => {
  const unpacked = {
    packing: undefined,
    state,
  }
  if (!isPlainObject(state)) {
    return unpacked
  }
  const filterOptions: unknown[] = []
  const places = new Map<unknown, number>()
  const marked = new Set<string>()
  const expected: string[] = []
  const packedState: Loose = {}
  for (const [path, field] of Object.entries(state)) {
    if (!isPlainObject(field)) {
      return unpacked
    }
    const packed = packField(path, field, filterOptions, places, marked)
    if (!packed) {
      return unpacked
    }
    if (Array.isArray(field.rows)) {
      expected.push(...blockRowKeys(path, field.rows).filter((key) => key in state))
    }
    packedState[path] = packed
  }
  // `addedByServer` comes back on exactly the block rows' entries, so it must be on exactly those.
  if (expected.length !== marked.size || expected.some((key) => !marked.has(key))) {
    return unpacked
  }
  return {
    packing: {
      filterOptions,
    },
    state: packedState as FormState,
  }
}
/**
 * Rebuilds the state `packEditViewState` packed. It changes the field objects of `state` in place, so it
 * takes a copy the caller owns (DocumentInfo passes the fresh copy of unpackRenderedPaths); rows and
 * filter options get new objects, since the copy shares them with the props.
 */
export const unpackEditViewState = (
  state: FormState,
  packing: EditViewStatePacking | undefined,
): FormState => {
  if (!packing || !isPlainObject(state)) {
    return state
  }
  for (const [path, field] of Object.entries(state as Loose)) {
    if (!isPlainObject(field)) {
      continue
    }
    if (field.value !== undefined && field.initialValue === undefined) {
      field.initialValue = field.value
    }
    if (Array.isArray(field.rows)) {
      field.rows = field.rows.map((row) => ({
        ...row,
        addedByServer: true,
        isLoading: false,
      }))
      for (const key of blockRowKeys(path, field.rows)) {
        const entry: unknown = (state as Loose)[key]
        if (isPlainObject(entry)) {
          entry.addedByServer = true
        }
      }
    }
    if (isPlainObject(field.filterOptions)) {
      const filterOptions: Loose = {}
      for (const [relation, options] of Object.entries(field.filterOptions)) {
        filterOptions[relation] =
          typeof options === 'number' ? packing.filterOptions[options] : options
      }
      field.filterOptions = filterOptions
    }
  }
  return state
}
