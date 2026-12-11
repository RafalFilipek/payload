import type { Data, FormState } from '../admin/types.js'

import { unflatten as flatleyUnflatten } from './unflatten.js'

/** Digit: every segment is a property name unflatten uses as written (no "__proto__", no "01"). */
const plainPath = (key: string): boolean =>
  key.split('.').every((segment) => {
    if (segment === '__proto__') {
      return false
    }
    const number = Number(segment)
    return isNaN(number) || String(number) === segment
  })

/**
 * Returns plain data from flattened form state (`FormState`).
 *
 * @param unflatten Unflattens the data and reconstructs array and blocks fields without numeric row counts.
 * @param ignoreDisableFormData Includes disabled fields and preserves raw row counts when true.
 *
 */
export const getDataFromFormState = (
  fields: FormState,
  unflatten?: boolean,
  ignoreDisableFormData?: boolean,
): Data => {
  let data: Record<string, any> = {}

  if (!fields) {
    return data
  }

  // Digit: a key is left out when one of its ancestors is a cleared list (rows with the value 0 or
  // null). That looked up every prefix of every key, though a cleared list with the value 0 becomes
  // an empty array that unflatten already keeps its descendants out of. The lookup is left only for
  // lists unflatten cannot block: the value null, a list left out of the data, a path it skips or
  // spells differently ("__proto__", "01").
  const keys = Object.keys(fields)
  let checkAncestors = false
  if (unflatten && !ignoreDisableFormData) {
    for (const key of keys) {
      const field = fields[key]
      if (
        Array.isArray(field?.rows) &&
        (field.value === null || (field.value === 0 && (field.disableFormData || !plainPath(key))))
      ) {
        checkAncestors = true
        break
      }
    }
  }

  keys.forEach((key) => {
    const field = fields[key]

    if (checkAncestors) {
      for (let index = key.indexOf('.'); index !== -1; index = key.indexOf('.', index + 1)) {
        const ancestor = fields[key.substring(0, index)]

        // Cleared rows stay authoritative even when their own value is excluded from form data.
        if (Array.isArray(ancestor?.rows) && (ancestor.value === 0 || ancestor.value === null)) {
          return
        }
      }
    }

    if (ignoreDisableFormData === true || !field?.disableFormData) {
      if (
        unflatten &&
        !ignoreDisableFormData &&
        Array.isArray(field?.rows) &&
        typeof field.value === 'number'
      ) {
        if (field.value === 0) {
          data[key] = []
        }

        return
      }

      data[key] = field?.value
    }
  })

  if (unflatten) {
    data = flatleyUnflatten(data)
  }

  return data
}
