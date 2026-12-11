'use client'
import type { Data, FormState } from 'payload'

import { getDataByPath, getDataFromFormState, getSiblingDataFromFormState } from 'payload/shared'

type Entry = {
  byPath: Map<string, unknown>
  data: Data | undefined
  fields: FormState
  hasData: boolean
  siblings: Map<string, Data>
}

/**
 * Digit: the form's data, read once per form state. Every mounted field validates 150 ms after
 * mount and after each change, and each run read the whole form (`getData`, `getSiblingData`,
 * `getDataByPath`) over all fields: N fields × all fields on opening a document. The reducer makes
 * a new `fields` object on every change, so the object's identity keys the cache: the same
 * state gives the same object, a new state computes again, with the same functions as before.
 * Callers share the returned objects and must not change them (none in Payload or Kiji does).
 */
export const createFormDataCache = () => {
  let entry: Entry | undefined

  const entryFor = (fields: FormState): Entry => {
    if (!entry || entry.fields !== fields) {
      entry = { byPath: new Map(), data: undefined, fields, hasData: false, siblings: new Map() }
    }
    return entry
  }

  const getData = (fields: FormState): Data => {
    const current = entryFor(fields)
    if (!current.hasData) {
      current.data = getDataFromFormState(fields, true)
      current.hasData = true
    }
    return current.data as Data
  }

  // getSiblingDataFromFormState depends on the path only through the parent's prefix, which
  // all fields of one row share: the prefix is the cache key.
  const siblingPrefix = (path: string): string => {
    const segments = path.split('.')
    const lastSegment = segments[segments.length - 1]
    return Number.isNaN(Number(lastSegment))
      ? path.substring(0, path.lastIndexOf('.') + 1)
      : `${path}.`
  }

  const getSiblingData = (fields: FormState, path: string): Data => {
    if (!fields) {
      return null as unknown as Data
    }
    if (path.indexOf('.') === -1) {
      return getData(fields)
    }
    const { siblings } = entryFor(fields)
    const prefix = siblingPrefix(path)
    if (!siblings.has(prefix)) {
      siblings.set(prefix, getSiblingDataFromFormState(fields, path))
    }
    return siblings.get(prefix) as Data
  }

  const getDataByPathCached = <T = unknown>(fields: FormState, path: string): T => {
    const { byPath } = entryFor(fields)
    if (!byPath.has(path)) {
      byPath.set(path, getDataByPath(fields, path))
    }
    return byPath.get(path) as T
  }

  return { getData, getDataByPath: getDataByPathCached, getSiblingData }
}
