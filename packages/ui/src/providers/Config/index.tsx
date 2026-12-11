'use client'
import type {
  ClientCollectionConfig,
  ClientConfig,
  ClientGlobalConfig,
  CollectionSlug,
  GlobalSlug,
} from 'payload'

import React, { createContext, use, useCallback, useEffect, useMemo, useRef, useState } from 'react'

import { useControllableState } from '../../hooks/useControllableState.js'
import { useRouter } from '../RouterAdapter/index.js'

// The order of the overloads is important: TypeScript picks the first signature that matches
type GetEntityConfigFn = {
  // Overload #1: collectionSlug only
  // @todo remove "{} |" in 4.0, which would be a breaking change
  (args: { collectionSlug: {} | CollectionSlug; globalSlug?: never }): ClientCollectionConfig

  // Overload #2: globalSlug only
  // @todo remove "{} |" in 4.0, which would be a breaking change
  (args: { collectionSlug?: never; globalSlug: {} | GlobalSlug }): ClientGlobalConfig

  // Overload #3: both/none (fall back to union | null)
  (args: {
    collectionSlug?: {} | CollectionSlug
    globalSlug?: {} | GlobalSlug
  }): ClientCollectionConfig | ClientGlobalConfig | null
}

export type ClientConfigContext = {
  config: ClientConfig
  /**
   * Get a collection or global config by its slug. This is preferred over
   * using `config.collections.find` or `config.globals.find`, because
   * getEntityConfig uses a lookup map for O(1) lookups.
   */
  getEntityConfig: GetEntityConfigFn
  setConfig: (config: ClientConfig) => void
}

const RootConfigContext = createContext<ClientConfigContext | undefined>(undefined)

export const ConfigProvider: React.FC<{
  readonly children: React.ReactNode
  readonly config: ClientConfig
}> = ({ children, config: configFromProps }) => {
  // Need to update local config state if config from props changes, for HMR.
  // That way, config changes will be updated in the UI immediately without needing a refresh.
  // useControllableState handles this for us.
  const [config, setConfig] = useControllableState<ClientConfig>(configFromProps)

  // Build lookup maps for collections and globals so we can do O(1) lookups by slug
  const { collectionsBySlug, globalsBySlug } = useMemo(() => {
    const collectionsBySlug: Record<string, ClientCollectionConfig> = {}
    const globalsBySlug: Record<string, ClientGlobalConfig> = {}

    for (const collection of config.collections) {
      collectionsBySlug[collection.slug] = collection
    }

    for (const global of config.globals) {
      globalsBySlug[global.slug] = global
    }

    return { collectionsBySlug, globalsBySlug }
  }, [config])

  const getEntityConfig = useCallback<GetEntityConfigFn>(
    (args) => {
      if ('collectionSlug' in args && args.collectionSlug) {
        return collectionsBySlug[args.collectionSlug] ?? null
      }

      if ('globalSlug' in args && args.globalSlug) {
        return globalsBySlug[args.globalSlug] ?? null
      }

      return null as any
    },
    [collectionsBySlug, globalsBySlug],
  )

  const value = useMemo(
    () => ({ config, getEntityConfig, setConfig }),
    [config, getEntityConfig, setConfig],
  )

  return <RootConfigContext value={value}>{children}</RootConfigContext>
}

export const useConfig = (): ClientConfigContext => use(RootConfigContext)

/**
 * This provider shadows the `ConfigProvider` on the _page_ level, allowing us to
 * update the config when needed, e.g. after authentication.
 * The layout `ConfigProvider` is not updated on page navigation / authentication,
 * as the layout does not re-render in those cases.
 *
 * If the config here has the same reference as the config from the layout, we
 * simply reuse the context from the layout to avoid unnecessary re-renders.
 *
 * @experimental This component is experimental and may change or be removed in future releases. Use at your own risk.
 */
/** Kiji: a signed-in page sends only the key of the config the layout holds (`clientConfigRef`). */
type PageConfig = { configKey: string; unauthenticated: boolean | undefined } | ClientConfig

export const PageConfigProvider: React.FC<{
  readonly children: React.ReactNode
  readonly config: PageConfig
}> = ({ children, config: configFromProps }) => {
  // Kiji: a signed-in view sends only `{ configKey, unauthenticated }` (views/Root, views/NotFound).
  if (!('collections' in configFromProps)) {
    return <PageConfigKey configKey={configFromProps.configKey}>{children}</PageConfigKey>
  }
  return <PageConfigFromProps config={configFromProps}>{children}</PageConfigFromProps>
}

const PageConfigFromProps: React.FC<{
  readonly children: React.ReactNode
  readonly config: ClientConfig
}> = ({ children, config: configFromProps }) => {
  const { config: rootConfig, setConfig: setRootConfig } = useConfig()

  /**
   * This `useEffect` is required in order for the _page_ to be able to refresh the client config,
   * which may have been cached on the _layout_ level, where the `ConfigProvider` is managed.
   * Since the layout does not re-render on page navigation / authentication, we need to manually
   * update the config, as the user may have been authenticated in the process, which affects the client config.
   */
  useEffect(() => {
    setRootConfig(configFromProps)
  }, [configFromProps, setRootConfig])

  // If this component receives a different config than what is in context from the layout, it is stale.
  // While stale, we instantiate a new context provider that provides the new config until the root context is updated.
  // Unfortunately, referential equality alone does not work bc the reference is lost during server/client serialization,
  // so we need to also compare the `unauthenticated` property.
  if (
    rootConfig !== configFromProps &&
    rootConfig.unauthenticated !== configFromProps.unauthenticated
  ) {
    return <ConfigProvider config={configFromProps}>{children}</ConfigProvider>
  }

  return children
}

const RELOADED_KEY = 'payload-config-reloaded'

/**
 * Kiji: the view's client config is the one the layout holds when the keys match. Otherwise (the
 * first view after a sign-in, a language change, a deploy that changed the config) the browser
 * refreshes the route, which renders the layout with the current config again; the view waits
 * instead of rendering with a config it does not belong to. If the keys still differ after the
 * refresh, one full reload; if even that does not help, the view renders with the layout's config
 * rather than wait for ever.
 */
const PageConfigKey: React.FC<{
  readonly children: React.ReactNode
  readonly configKey: string
}> = ({ children, configKey }) => {
  const { config: rootConfig } = useConfig()
  const router = useRouter()
  const refreshedFor = useRef<null | string>(null)
  const matches = (rootConfig as { configKey?: string }).configKey === configKey
  const [gaveUp, setGaveUp] = useState(false)

  useEffect(() => {
    if (matches) {
      return
    }
    if (refreshedFor.current !== configKey) {
      refreshedFor.current = configKey
      router.refresh()
    }
    const timer = setTimeout(() => {
      if (window.sessionStorage.getItem(RELOADED_KEY) !== configKey) {
        window.sessionStorage.setItem(RELOADED_KEY, configKey)
        window.location.reload()
        return
      }
      setGaveUp(true)
    }, 3000)
    return () => clearTimeout(timer)
  }, [configKey, matches, router])

  return matches || gaveUp ? children : null
}
