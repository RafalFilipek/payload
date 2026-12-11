import type { SupportedLanguages } from '@payloadcms/translations'
import type { ClientConfig, CreateClientConfigArgs, SanitizedConfig } from 'payload'

import { createHash } from 'node:crypto'
import { createClientConfig, createUnauthenticatedClientConfig } from 'payload'
import { cache } from 'react'

type ClientConfigsByLanguage = Partial<Record<keyof SupportedLanguages, ClientConfig>>

/**
 * Client configs are cached per config object they were built from. After a config reload
 * in development, a request that is still rendering with the previous config must not
 * fill the cache that later requests (with the new config) read from.
 */
type CachedClientConfigs = WeakMap<SanitizedConfig, ClientConfigsByLanguage>

type GetClientConfigArgs = {
  user: CreateClientConfigArgs['user'] | null
} & Omit<CreateClientConfigArgs, 'user'>

const getCachedClientConfigs = (): CachedClientConfigs => {
  if (
    !(global._payload_clientConfigs instanceof WeakMap) ||
    global._payload_doNotCacheClientConfig
  ) {
    global._payload_clientConfigs = new WeakMap()
    global._payload_doNotCacheClientConfig = false
  }

  return global._payload_clientConfigs
}

/** Kiji: the client config with a short key of its content. */
export type KeyedClientConfig = { configKey: string } & ClientConfig

/**
 * Kiji: a short key of the client config's content. A page of the panel sends only this key
 * (`clientConfigRef`) instead of the whole client config, which the layout already sent when the
 * panel loaded; the browser refreshes when the key differs (PageConfigProvider). By content, not by
 * object: two copies of the config (Next.js module graphs) give the same key.
 */
const withConfigKey = (clientConfig: ClientConfig): KeyedClientConfig => {
  const keyed = clientConfig as KeyedClientConfig
  if (!keyed.configKey) {
    keyed.configKey = createHash('sha1')
      .update(JSON.stringify(clientConfig))
      .digest('base64url')
      .slice(0, 16)
  }
  return keyed
}

/** Kiji: what a page of the panel sends in place of the client config it shares with the layout. */
export const clientConfigRef = (
  clientConfig: KeyedClientConfig,
): { configKey: string; unauthenticated: boolean | undefined } => ({
  configKey: clientConfig.configKey,
  unauthenticated: clientConfig.unauthenticated,
})

export const getClientConfig = cache((args: GetClientConfigArgs): KeyedClientConfig =>
  withConfigKey(getClientConfigUncached(args)),
)

const getClientConfigUncached = ({
  config,
  i18n,
  importMap,
  user,
}: GetClientConfigArgs): ClientConfig => {
  const currentLanguage = i18n.language
  const cachedClientConfigs = getCachedClientConfigs()

  let clientConfigsByLanguage = cachedClientConfigs.get(config)

  if (!clientConfigsByLanguage) {
    clientConfigsByLanguage = {}
    cachedClientConfigs.set(config, clientConfigsByLanguage)
  }

  let clientConfig = clientConfigsByLanguage[currentLanguage]

  if (!clientConfig) {
    clientConfig = createClientConfig({
      config,
      i18n,
      importMap,
      // Always cache the full config, then return its redacted version for unauthenticated users.
      user: true,
    })

    clientConfigsByLanguage[currentLanguage] = clientConfig
  }

  if (!user) {
    return createUnauthenticatedClientConfig({
      clientConfig,
    }) as unknown as ClientConfig
  }

  return clientConfig
}
