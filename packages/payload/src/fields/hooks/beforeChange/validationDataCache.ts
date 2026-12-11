import type { JsonObject } from '../../../types/index.js'

import { deepMergeWithSourceArrays } from '../../../utilities/deepMerge.js'

// Digit: validators get `data` = deepMergeWithSourceArrays(doc, data) and `siblingData` =
// deepMergeWithSourceArrays(siblingDoc, siblingData). Payload built both for every validated field, so a
// save copied the document once per field (thousands of times on a large page). This cache keeps one
// merge per (siblingDoc, siblingData) pair and reuses it until something may have changed the data:
// every write the traversal makes (a hook's result, an empty group or tab, a point) and every field or
// editor hook, when it starts and when it ends, bumps `epoch`, and a merge from an older epoch is
// built again. Arrays (rows of arrays and blocks) are not copied by the merge in either version: they
// are the live arrays of `data`, so a write inside a row is seen at once, as before. The one difference
// is a write an async hook makes to a value outside arrays between its own awaits: a validator that
// runs at that moment sees it once the hook returns, not right away (before, it depended on timing).
// Validators share the merged value, so they must not change it (Payload's own validators only read).
export type ValidationDataCache = {
  epoch: number
  merges: WeakMap<object, { epoch: number; target: unknown; value: JsonObject }>
}

export function createValidationDataCache(): ValidationDataCache {
  return { epoch: 0, merges: new WeakMap() }
}

// Digit: something may have changed `data`, `doc` or a part of them: no merge built so far is reused.
export function invalidateValidationData(cache: undefined | ValidationDataCache): void {
  if (cache) {
    cache.epoch++
  }
}

// Digit: the merge a validator receives, built once per pair and change. Without a cache (a traversal
// called from outside the beforeChange operation, such as blocks inside rich text) it is built every
// time, as before.
export function mergeForValidation(
  cache: undefined | ValidationDataCache,
  target: JsonObject,
  source: JsonObject,
): JsonObject {
  if (!cache || !source || typeof source !== 'object') {
    return deepMergeWithSourceArrays<JsonObject>(target, source)
  }
  const cached = cache.merges.get(source)
  if (cached && cached.target === target && cached.epoch === cache.epoch) {
    return cached.value
  }
  const value = deepMergeWithSourceArrays<JsonObject>(target, source)
  cache.merges.set(source, { epoch: cache.epoch, target, value })
  return value
}

// Digit: the same merge, built when it is first asked for and kept for the rest of that validation:
// most validators (text, number, required, Lexical) never read `data` or `siblingData`.
export function lazyMergeForValidation(
  cache: undefined | ValidationDataCache,
  target: JsonObject,
  source: JsonObject,
): () => JsonObject {
  let value: JsonObject | undefined
  return () => {
    if (value === undefined) {
      value = mergeForValidation(cache, target, source)
    }
    return value
  }
}
