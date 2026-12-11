import type { Payload } from '../../index.js'
import type { Field, TabAsField } from '../config/types.js'

// Digit: runs one field of a hook pass (afterRead, beforeValidate, beforeChange, afterChange; the
// field's function is a generator: `yield` where Payload had `await`) synchronously until it meets
// real async work. A field without hooks, async validators or async default values finishes in the
// same tick and returns SYNC, so its parent allocates no promise and no microtask for it. Everything
// yielded that is not SYNC or BOX is awaited exactly as the old `await` did, so field hooks and
// access functions keep their old schedule even when they return synchronously.
export const SYNC: unique symbol = Symbol('sync')

export type MaybeSync = Promise<unknown> | typeof SYNC | undefined

const BOX: { v: unknown } = { v: undefined }

const isThenable = (v: unknown): v is PromiseLike<unknown> =>
  v !== null &&
  (typeof v === 'object' || typeof v === 'function') &&
  typeof (v as { then?: unknown }).then === 'function'

/** A value that may continue synchronously when it is not a promise (validators, default values). */
export const maybe = (v: unknown): unknown => {
  if (isThenable(v)) {
    return v
  }
  BOX.v = v
  return BOX
}

/** Children of one container: SYNC when all of them finished synchronously. */
export const allSync = (results: unknown[]): Promise<unknown> | typeof SYNC => {
  let pending: undefined | unknown[]
  for (const r of results) {
    if (r !== SYNC && r !== undefined) {
      ;(pending ??= []).push(r)
    }
  }
  return pending ? Promise.all(pending) : SYNC
}

type FieldGenerator = Generator<unknown, void, any>

function step(gen: FieldGenerator, r: IteratorResult<unknown, void>): unknown {
  while (!r.done) {
    const v = r.value
    if (v === SYNC) {
      r = gen.next(undefined)
    } else if (v === BOX) {
      const x = BOX.v
      BOX.v = undefined
      r = gen.next(x)
    } else {
      return v
    }
  }
  return SYNC
}

async function finish(gen: FieldGenerator, pending: unknown): Promise<void> {
  let v = pending
  while (v !== SYNC) {
    let r: IteratorResult<unknown, void>
    try {
      r = gen.next(await v)
    } catch (e) {
      r = gen.throw(e)
    }
    v = step(gen, r)
  }
}

export function drive(gen: FieldGenerator): Promise<void> | typeof SYNC {
  let v: unknown
  try {
    v = step(gen, gen.next())
  } catch (e) {
    // an async function turns a throw into a rejection; keep that, so siblings still run
    // oxlint-disable-next-line typescript/prefer-promise-reject-errors -- rethrows what the field threw
    return Promise.reject(e)
  }
  return v === SYNC ? SYNC : finish(gen, v)
}

const tabsCache = new WeakMap<object, TabAsField[]>()

/** `field.tabs` as tab fields, built once per tabs field instead of once per row and pass. */
export const tabsAsFields = (field: { tabs: object[] }): TabAsField[] => {
  let tabs = tabsCache.get(field)
  if (!tabs) {
    tabs = field.tabs.map((tab) => ({ ...tab, type: 'tab' }) as TabAsField)
    tabsCache.set(field, tabs)
  }
  return tabs
}

type AnyField = {
  blocks?: unknown[]
  editor?: { hooks?: Record<string, undefined | unknown[]> }
  fields?: AnyField[]
  hooks?: Record<string, undefined | unknown[]>
  tabs?: AnyField[]
  type?: string
}

const blocksOf = (field: AnyField, payload: Payload): { fields: AnyField[] }[] =>
  (field.blocks ?? [])
    .map((b) => (typeof b === 'string' ? (payload.blocks as Record<string, unknown>)[b] : b))
    .filter(Boolean) as { fields: AnyField[] }[]

const subtreeCache = new Map<string, WeakMap<object, boolean>>()

/** Whether a field or anything under it has work for this pass (hooks of the pass or rich text editor hooks). */
export const subtreeHasHooks = (
  field: AnyField | Field | TabAsField,
  pass: string,
  payload: Payload,
): boolean => {
  const f = field as AnyField
  let cache = subtreeCache.get(pass)
  if (!cache) {
    subtreeCache.set(pass, (cache = new WeakMap()))
  }
  let has = cache.get(f)
  if (has !== undefined) {
    return has
  }
  cache.set(f, true) // cycles (blocks referencing themselves): assume work
  has =
    Boolean(f.hooks?.[pass]?.length) ||
    (f.type === 'richText' && Boolean(f.editor?.hooks?.[pass]?.length)) ||
    (f.fields ?? []).some((child) => subtreeHasHooks(child, pass, payload)) ||
    (f.tabs ?? []).some((t) => subtreeHasHooks(t, pass, payload)) ||
    (f.type === 'blocks' &&
      blocksOf(f, payload).some((b) =>
        b.fields.some((child) => subtreeHasHooks(child, pass, payload)),
      ))
  cache.set(f, has)
  return has
}

/** Digit: public entry points keep returning a promise, whatever the walk did inside. */
export const asPromise =
  <A>(fn: (args: A) => unknown) =>
  (args: A): Promise<void> => {
    const result = fn(args)
    return result === SYNC ? Promise.resolve() : (result as Promise<void>)
  }
