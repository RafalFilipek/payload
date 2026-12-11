import type {
  AdminContext,
  createPayloadRequest,
  DefaultServerFunctionArgs,
  ImportMap,
  SanitizedConfig,
  ServerFunction,
  ServerFunctionHandler,
} from 'payload'

import { _internal_renderFieldHandler } from '../forms/fieldSchemasToFormState/serverFunctions/renderFieldServerFn.js'
import { buildFormStateHandler } from './buildFormState.js'
import { copyDataFromLocaleHandler } from './copyDataFromLocale.js'
import {
  getUpcomingScheduledPublishHandler,
  schedulePublishHandler,
} from './schedulePublishHandler.js'
import { sharedServerFunctions } from './serverFunctionRegistry.js'
import { slugifyHandler } from './slugify.js'
import { switchLanguageHandler } from './switchLanguageHandler.js'

/**
 * Digit: Payload's own server functions that never read `permissions`. Every server function is a
 * request of its own, and the access results of every collection and global cost several ms of CPU
 * each time; form state runs on every pause in typing and takes the document's permissions from the
 * browser. A function an app registers, also under one of these names, still gets them.
 */
const withoutPermissions = new Set<ServerFunction<any, any>>([
  _internal_renderFieldHandler,
  buildFormStateHandler,
  copyDataFromLocaleHandler,
  getUpcomingScheduledPublishHandler,
  schedulePublishHandler,
  slugifyHandler,
  switchLanguageHandler,
])

type InitAdminContextFn = (args: {
  configPromise: Promise<SanitizedConfig> | SanitizedConfig
  importMap: ImportMap
  overrides?: { skipPermissions?: boolean } & Omit<
    Parameters<typeof createPayloadRequest>[0],
    'payload'
  >
}) => Promise<AdminContext>

type CreateServerFunctionHandlerArgs = {
  /**
   * Framework-specific admin context creation. The adapter closes over its own
   * `ServerAdapter` / request source (Next.js: `initAdminContext` + `nextServerAdapter`;
   * TanStack Start: its `getRequest()`-based `initAdminContext`).
   */
  initAdminContext: InitAdminContextFn
  /**
   * Additional handlers registered alongside `sharedServerFunctions`. Reserved
   * for adapter-specific functions; today both adapters run the shared set only.
   */
  serverFunctions?: Record<string, ServerFunction<any, any>>
}

/**
 * Factory for the framework-agnostic `handleServerFunctions` entry point.
 *
 * All adapters dispatch from the shared registry (`sharedServerFunctions`) and
 * inject their own admin context. Each framework owns its native response transport.
 */
export const createServerFunctionHandler = ({
  initAdminContext,
  serverFunctions,
}: CreateServerFunctionHandlerArgs): ServerFunctionHandler => {
  const baseServerFunctions: Record<string, ServerFunction<any, any>> = serverFunctions
    ? { ...sharedServerFunctions, ...serverFunctions }
    : sharedServerFunctions

  return async (args) => {
    const {
      name: fnKey,
      args: fnArgs,
      config: configPromise,
      importMap,
      locale: requestLocale,
      serverFunctions: extraServerFunctions,
    } = args

    const fn =
      (extraServerFunctions && Object.hasOwn(extraServerFunctions, fnKey)
        ? extraServerFunctions[fnKey]
        : undefined) ||
      (Object.hasOwn(baseServerFunctions, fnKey) ? baseServerFunctions[fnKey] : undefined)

    if (typeof fn !== 'function') {
      throw new Error(`Unknown Server Function: ${fnKey}`)
    }

    const skipPermissions = withoutPermissions.has(fn)

    const { cookies, locale, permissions, req, user } = await initAdminContext({
      configPromise,
      importMap,
      overrides:
        requestLocale !== undefined || skipPermissions
          ? {
              ...(requestLocale !== undefined ? { locale: requestLocale } : {}),
              ...(skipPermissions ? { skipPermissions } : {}),
            }
          : undefined,
    })

    const augmentedArgs: DefaultServerFunctionArgs = {
      ...fnArgs,
      cookies,
      importMap,
      locale,
      permissions,
      req,
      user,
    }

    return await fn(augmentedArgs)
  }
}
