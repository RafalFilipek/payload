// Digit: read plan. Which fields of one fields array afterRead has to visit, decided once per array
// (WeakMap). A field with nothing to do on a read (no hooks, read access, default value, hidden flag,
// localization, relationship, rich text or container work) is never visited: its stored value is
// already the output. The plan depends only on the config, so a system with more hooks gets a larger
// plan, never a different result.
import type { SanitizedConfig } from '../../../config/types.js'
import type { Field, TabAsField } from '../../config/types.js'

import { fieldAffectsData, fieldIsPresentationalOnly } from '../../config/types.js'

/** Visit the field. */
export const FULL = 1
/** Visit only when the stored value is missing (the default value fills it). */
export const IF_MISSING = 2
/** Visit only when there is a stored value (an empty relationship has nothing to populate). */
export const IF_PRESENT = 3

type Kind = 0 | typeof FULL | typeof IF_MISSING | typeof IF_PRESENT
export type ReadPlanEntry = [field: Field | TabAsField, index: number, kind: Exclude<Kind, 0>]

const plans = new WeakMap<(Field | TabAsField)[], ReadPlanEntry[]>()
const ALWAYS = new Set(['array', 'blocks', 'join', 'point', 'richText', 'tabs'])

function kindOf(field: Field | TabAsField, config: SanitizedConfig): Kind {
  if (fieldIsPresentationalOnly(field)) {
    return 0
  }
  const affectsData = fieldAffectsData(field)
  if (
    affectsData &&
    (field.hidden ||
      ('virtual' in field && field.virtual) ||
      field.access?.read ||
      ('hooks' in field && (field.hooks?.afterRead?.length ?? 0) > 0))
  ) {
    return FULL
  }
  if (config.localization && 'localized' in field && field.localized) {
    return FULL
  }
  if (ALWAYS.has(field.type)) {
    return FULL
  }
  if (field.type === 'group' || field.type === 'tab') {
    if (affectsData) {
      return FULL
    }
    return readPlan(field.fields, config).length > 0 ? FULL : 0
  }
  if (field.type === 'row' || field.type === 'collapsible') {
    return readPlan(field.fields, config).length > 0 ? FULL : 0
  }
  const hasDefault = affectsData && typeof field.defaultValue !== 'undefined'
  if (field.type === 'relationship' || field.type === 'upload') {
    return hasDefault ? FULL : IF_PRESENT
  }
  return hasDefault ? IF_MISSING : 0
}

/** The fields afterRead has to look at, with their index among `fields`, in order. */
export function readPlan(fields: (Field | TabAsField)[], config: SanitizedConfig): ReadPlanEntry[] {
  const cached = plans.get(fields)
  if (cached) {
    return cached
  }
  // A block that contains itself sees an empty plan while its own plan is built; FULL containers
  // are visited anyway, so the recursion only decides whether a row or collapsible is skipped.
  plans.set(fields, [])
  const plan: ReadPlanEntry[] = []
  fields.forEach((field, index) => {
    const kind = kindOf(field, config)
    if (kind !== 0) {
      plan.push([field, index, kind])
    }
  })
  plans.set(fields, plan)
  return plan
}
