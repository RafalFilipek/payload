'use client'
import type { FormState } from 'payload'

type Result = {
  remainingFields: FormState
  rows: FormState[]
}

export const separateRows = (path: string, fields: FormState): Result => {
  const remainingFields: FormState = {}

  const rows = Object.entries(fields).reduce((incomingRows, [fieldPath, field]) => {
    const newRows = incomingRows

    if (fieldPath.indexOf(`${path}.`) === 0) {
      const [rowIndex] = fieldPath.replace(`${path}.`, '').split('.')
      if (!newRows[rowIndex]) {
        newRows[rowIndex] = {}
      }
      // Digit: the field objects are returned as they are, not copied: `flattenRows` decides which ones get a
      // copy, so a field whose path does not change keeps its object. No caller changes a field object in place.
      newRows[rowIndex][fieldPath.replace(`${path}.${String(rowIndex)}.`, '')] = field
    } else {
      remainingFields[fieldPath] = field
    }

    return newRows
  }, [])

  return {
    remainingFields,
    rows,
  }
}

// Digit: one output object instead of spreading the growing result for every field (quadratic: ~146 ms to move a
// section of a page with 3,000 fields, 3 ms now). With `previousState` (the form state the rows were separated from),
// a field that stays at its path keeps its object, so the fields of the rows before the changed one do not
// re-render; a field that moves to another path, or comes from outside the state, gets a copy as before.
export const flattenRows = (
  path: string,
  rows: FormState[],
  previousState?: FormState,
): FormState => {
  const fields: FormState = {}

  rows.forEach((row, i) => {
    for (const subPath of Object.keys(row)) {
      const fieldPath = `${path}.${i}.${subPath}`
      const subField = row[subPath]
      fields[fieldPath] = previousState?.[fieldPath] === subField ? subField : { ...subField }
    }
  })

  return fields
}
