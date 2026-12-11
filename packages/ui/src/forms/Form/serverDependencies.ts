// Digit: can the server's answer to a typing pause change the form? (No: the form skips the walk over its fields.)
//
// A plain refresh of a document's form, before the first submit, gets from the server only what the config's
// functions that read the document decide (conditions, `filterOptions`) and the state of fields and rows the browser
// does not have yet. The server lists the values those functions read with its answer
// (forms/fieldSchemasToFormState/dependencies.js). The form keeps that list with its state right after the answer
// (`baseline`): while every field still has the same state apart from values that no function read, a new request
// would get an empty answer, so the form asks only for the document lock and the stale data check
// (`fieldsUnchanged` in utilities/buildFormState.js).
type Dependencies = { paths: string[]; subtrees: string[] }

const sameValue = (a: any, b: any): boolean => {
  if (a === b) {
    return true
  }
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) {
    return false
  }
  if (Array.isArray(a) !== Array.isArray(b)) {
    return false
  }
  const keys = Object.keys(a)
  if (keys.length !== Object.keys(b).length) {
    return false
  }
  return keys.every((key) => Object.hasOwn(b, key) && sameValue(a[key], b[key]))
}
// Typing dispatches `disableFormData: false` on a field that had none.
const sameField = (field: any, before: any): boolean => {
  for (const key of new Set([...Object.keys(field), ...Object.keys(before)])) {
    if (key === 'value' || field[key] === before[key]) {
      continue
    }
    if (key === 'disableFormData' && Boolean(field[key]) === Boolean(before[key])) {
      continue
    }
    return false
  }
  return true
}
/** Did a function read the value at `path`, a value inside it, or an object holding it as a whole? */
export const dependsOn = (dependencies: Dependencies, path: string): boolean => {
  const inside = `${path}.`
  if (dependencies.paths.some((read) => read === path || read.startsWith(inside))) {
    return true
  }
  return dependencies.subtrees.some(
    (read) =>
      read === '' || read === path || path.startsWith(`${read}.`) || read.startsWith(inside),
  )
}
/**
 * True when the server's answer to a plain refresh of `fields` changes nothing: `baseline` is the form state right
 * after the last applied answer and the dependencies listed with it.
 */
export const answerUnchanged = ({
  baseline,
  fields,
}: {
  baseline: { dependencies: Dependencies; state: Record<string, any> } | null
  fields: Record<string, any> | undefined
}): boolean => {
  if (!baseline || !fields) {
    return false
  }
  const { dependencies, state } = baseline
  const paths = Object.keys(fields)
  if (paths.length !== Object.keys(state).length) {
    return false
  }
  const changed: string[] = []
  for (const path of paths) {
    const field = fields[path]
    const before = state[path]
    if (field === before) {
      continue
    }
    if (!before || !field || !sameField(field, before)) {
      return false
    }
    if (!sameValue(field.value, before.value)) {
      changed.push(path)
    }
  }
  return !changed.some((path) => dependsOn(dependencies, path))
}
