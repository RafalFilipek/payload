// Digit: which values of the document the answer to a plain refresh depends on.
//
// On a typing pause the browser asks the server for the form state again. Before the first submit the server does
// not validate (`skipValidation`), renders a field's components only at a path where it has not rendered them yet,
// and keeps the browser's values, so the only parts of its answer that can follow a new value are the results of the
// config's functions that read the document: `admin.condition` and `filterOptions` (relationship, upload, select,
// blocks). While the server walks the fields for such a request (`trackDependencies`), those functions read the
// document through proxies that record every value they read, by its path in the form state. A function whose result
// depends only on the values it read gives the same result while none of them changes, so the browser can tell from
// the recorded paths whether a later change can change the answer (forms/Form/serverDependencies.js).
//
// A condition runs on the real data too and its result is the one used: if the two results differ, or the run on
// proxies throws, nothing is known and the answer depends on everything. `filterOptions` runs once, on proxies,
// and again on the real data only if that throws.
export type DependencyTracker = {
  pathOf: WeakMap<object, string>
  paths: Set<string>
  subtrees: Set<string>
}

type DataArgs = { blockData?: any; data?: any; siblingData?: any }

const trackers = new WeakMap<object, DependencyTracker>()
const join = (prefix: string, key: string): string => (prefix ? `${prefix}.${key}` : key)
/** Starts recording for the walk that fills `state`; the walk finds the recorder by its `state`. */
export const startDependencyTracking = (state: object): DependencyTracker => {
  const tracker: DependencyTracker = {
    pathOf: new WeakMap(),
    paths: new Set(),
    subtrees: new Set(),
  }
  trackers.set(state, tracker)
  return tracker
}
export const dependencyTracker = (state: object | undefined): DependencyTracker | undefined =>
  state ? trackers.get(state) : undefined
/** The form state path of the object a function receives as `siblingData`: `parentPath` without an unnamed container. */
export const dataPathOf = (parentPath: string): string => {
  const last = parentPath.lastIndexOf('.') + 1
  return parentPath.startsWith('_index-', last)
    ? parentPath.slice(0, Math.max(last - 1, 0))
    : parentPath
}
/** Remembers where an object of the document sits, so `blockData` and `siblingData` are read at their paths. */
export const registerDataPath = (
  tracker: DependencyTracker | undefined,
  data: unknown,
  path: string,
): void => {
  if (tracker && data && typeof data === 'object' && !tracker.pathOf.has(data)) {
    tracker.pathOf.set(data, path)
  }
}
export const dependOnEverything = (tracker: DependencyTracker): void => {
  tracker.subtrees.add('')
}
const track = (tracker: DependencyTracker, value: any, prefix: string): any => {
  if (value === null || typeof value !== 'object') {
    return value
  }
  return new Proxy(value, {
    get(target, key, receiver) {
      const result = Reflect.get(target, key, receiver)
      if (typeof key === 'symbol') {
        return result
      }
      const path = join(prefix, key)
      tracker.paths.add(path)
      return track(tracker, result, path)
    },
    getOwnPropertyDescriptor(target, key) {
      if (typeof key !== 'symbol') {
        tracker.paths.add(join(prefix, key))
      }
      return Reflect.getOwnPropertyDescriptor(target, key)
    },
    has(target, key) {
      if (typeof key !== 'symbol') {
        tracker.paths.add(join(prefix, key))
      }
      return Reflect.has(target, key)
    },
    ownKeys(target) {
      // Listing the keys reads the whole object.
      tracker.subtrees.add(prefix)
      return Reflect.ownKeys(target)
    },
  })
}
/** `value` read through a recording proxy, or `undefined` when its place in the document is unknown. */
const trackedAt = (
  tracker: DependencyTracker,
  value: any,
): { known: false } | { known: true; value: any } => {
  if (value === null || typeof value !== 'object') {
    return {
      known: true,
      value,
    }
  }
  const path = tracker.pathOf.get(value)
  return path === undefined
    ? {
        known: false,
      }
    : {
        known: true,
        value: track(tracker, value, path),
      }
}
const trackedArgs = (
  tracker: DependencyTracker,
  { blockData, data, siblingData }: DataArgs,
): DataArgs | undefined => {
  const tracked = [
    trackedAt(tracker, data),
    trackedAt(tracker, siblingData),
    trackedAt(tracker, blockData),
  ]
  if (tracked.some((entry) => !entry.known)) {
    return undefined
  }
  const value = (entry: (typeof tracked)[number]) => (entry.known ? entry.value : undefined)
  return {
    blockData: value(tracked[2]),
    data: value(tracked[0]),
    siblingData: value(tracked[1]),
  }
}
const plain = (value: any): any => {
  if (Array.isArray(value)) {
    return value.map(plain)
  }
  if (value !== null && typeof value === 'object') {
    const prototype = Object.getPrototypeOf(value)
    if (prototype === Object.prototype || prototype === null) {
      return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, plain(entry)]))
    }
  }
  return value
}
/** Runs `admin.condition` as Payload does and, when recording, once more on proxies. */
export const runCondition = (
  tracker: DependencyTracker | undefined,
  condition: (data: any, siblingData: any, context: any) => unknown,
  { blockData, data, siblingData }: DataArgs,
  context: Record<string, unknown>,
): boolean => {
  const result = Boolean(
    condition(data, siblingData, {
      ...context,
      blockData,
    }),
  )
  if (!tracker) {
    return result
  }
  const tracked = trackedArgs(tracker, {
    blockData,
    data,
    siblingData,
  })
  let same = false
  if (tracked) {
    try {
      same =
        Boolean(
          condition(tracked.data, tracked.siblingData, {
            ...context,
            blockData: tracked.blockData,
          }),
        ) === result
    } catch {
      same = false
    }
  }
  if (!same) {
    dependOnEverything(tracker)
  }
  return result
}
/**
 * Runs a `filterOptions` function (or Payload's helper that calls one) with `args` whose `data`, `siblingData` and
 * `blockData` are read through proxies when recording.
 */
export const runFilterOptions = async <TArgs extends DataArgs, TResult>(
  tracker: DependencyTracker | undefined,
  run: (args: TArgs) => Promise<TResult> | TResult,
  args: TArgs,
): Promise<TResult> => {
  if (!tracker) {
    return run(args)
  }
  const tracked = trackedArgs(tracker, args)
  if (!tracked) {
    dependOnEverything(tracker)
    return run(args)
  }
  try {
    // A result that holds part of the document is copied here, so what it reads is recorded now.
    return plain(
      await run({
        ...args,
        ...tracked,
      }),
    )
  } catch {
    dependOnEverything(tracker)
    return run(args)
  }
}
export const dependenciesOf = (
  tracker: DependencyTracker,
): { paths: string[]; subtrees: string[] } => ({
  paths: [...tracker.paths],
  subtrees: [...tracker.subtrees],
})
