// Digit: runs one field of the form state build (addFieldStatePromise is a generator: `yield` where
// Payload had `await`) synchronously until it meets real async work; the same driver as
// payload's fields/hooks/drive.ts. A field without async access, validators or filter options finishes
// in the same tick and returns SYNC, so its parent allocates no promise and no microtask for it.
// Everything yielded that is not SYNC or BOX is awaited exactly as the old `await` did, so access
// functions and filterOptions keep their old schedule even when they return synchronously.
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
