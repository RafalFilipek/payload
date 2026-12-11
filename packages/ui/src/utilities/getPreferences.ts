// Digit: one function with one `cache()` for the whole package. This file had its own copy, so the
// list view read its preferences twice in one request (once here from the root view, once in
// upsertPreferences from the list query), each copy with a cache of its own.
export { getPreferences } from './upsertPreferences.js'
