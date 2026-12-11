import type { I18nClient } from '@payloadcms/translations'

import { type ClientFieldSchemaMap, type FieldSchemaMap, type Payload } from 'payload'
import { getFromImportMap } from 'payload/shared'

import type {
  BaseClientFeatureProps,
  FeatureProviderProviderClient,
} from '../features/typesClient.js'
import type { SanitizedServerEditorConfig } from '../lexical/config/types.js'
import type { FeatureClientSchemaMap, LexicalRichTextFieldProps } from '../types/index.js'
type Args = {
  clientFieldSchemaMap: ClientFieldSchemaMap
  fieldSchemaMap: FieldSchemaMap
  i18n: I18nClient
  path: string
  payload: Payload
  sanitizedEditorConfig: SanitizedServerEditorConfig
  schemaPath: string
}

type ClientFeatures = LexicalRichTextFieldProps['clientFeatures']
type FeatureClientImportMap = Record<string, any>

// Kiji: every rich text field of one editor config gets the same objects, built once (cached by the
// config and the import map, and the feature schema map also by the field's schema path). React
// Flight sends an object it has already sent as a reference, so a page with hundreds of rich text
// fields carries the features once instead of once per field. The objects are frozen: they are
// shared, nobody may change them. The feature's own clientFeatureProps object is copied, never
// written to (it belongs to the editor config).
const clientFeaturesCache = new WeakMap<
  object,
  WeakMap<
    object,
    { clientFeatures: ClientFeatures; featureClientImportMap: FeatureClientImportMap }
  >
>()
const featureClientSchemaMapCache = new WeakMap<
  object,
  WeakMap<object, Map<string, FeatureClientSchemaMap>>
>()

const cachedIn = <T>(
  cache: WeakMap<object, WeakMap<object, T>>,
  first: object,
  second: object,
  build: () => T,
): T => {
  let byFirst = cache.get(first)
  if (!byFirst) {
    byFirst = new WeakMap()
    cache.set(first, byFirst)
  }
  let value = byFirst.get(second)
  if (!value) {
    value = build()
    byFirst.set(second, value)
  }
  return value
}

// turn args.resolvedFeatureMap into an array of [key, value] pairs, ordered by value.order, lowest order first:
const sortedFeatures = (sanitizedEditorConfig: SanitizedServerEditorConfig) =>
  [...sanitizedEditorConfig.resolvedFeatureMap].sort((a, b) => a[1].order - b[1].order)

function buildClientFeatures({
  importMap,
  sanitizedEditorConfig,
}: {
  importMap: Payload['importMap']
  sanitizedEditorConfig: SanitizedServerEditorConfig
}): { clientFeatures: ClientFeatures; featureClientImportMap: FeatureClientImportMap } {
  const clientFeatures: ClientFeatures = {}

  /**
   * All modules added to the import map, keyed by the provided key, if feature.componentImports with type object is used
   */
  const featureClientImportMap: FeatureClientImportMap = {}

  for (const [featureKey, resolvedFeature] of sortedFeatures(sanitizedEditorConfig)) {
    clientFeatures[featureKey] = Object.freeze({}) as ClientFeatures[string]

    /**
     * Handle client features
     */
    const ClientFeaturePayloadComponent = resolvedFeature.ClientFeature

    if (ClientFeaturePayloadComponent) {
      const clientFeatureProvider = getFromImportMap<FeatureProviderProviderClient>({
        importMap,
        PayloadComponent: ClientFeaturePayloadComponent,
        schemaPath: 'lexical-clientComponent',
        silent: true,
      })

      if (!clientFeatureProvider) {
        // A feature whose client part is missing from the import map gets nothing else.
        continue
      }

      const clientFeatureProps: BaseClientFeatureProps<Record<string, any>> = {
        ...resolvedFeature.clientFeatureProps,
        featureKey: resolvedFeature.key,
        order: resolvedFeature.order,
      }
      if (
        typeof ClientFeaturePayloadComponent === 'object' &&
        ClientFeaturePayloadComponent.clientProps
      ) {
        clientFeatureProps.clientProps = ClientFeaturePayloadComponent.clientProps
      }
      // As clientFeatureProvider is a client function, we cannot execute it on the server here. Thus, the client will have to execute clientFeatureProvider with its props
      clientFeatures[featureKey] = Object.freeze({
        clientFeatureProps: Object.freeze(clientFeatureProps),
        clientFeatureProvider,
      })
    }

    if (
      resolvedFeature.componentImports &&
      typeof resolvedFeature.componentImports === 'object' &&
      !Array.isArray(resolvedFeature.componentImports)
    ) {
      for (const [key, payloadComponent] of Object.entries(resolvedFeature.componentImports)) {
        const resolvedComponent = getFromImportMap({
          importMap,
          PayloadComponent: payloadComponent,
          schemaPath: 'lexical-clientComponent',
          silent: true,
        })

        featureClientImportMap[`${resolvedFeature.key}.${key}`] = resolvedComponent
      }
    }
  }

  return Object.freeze({
    clientFeatures: Object.freeze(clientFeatures),
    featureClientImportMap: Object.freeze(featureClientImportMap),
  })
}

function buildFeatureClientSchemaMap({
  clientFeatures,
  clientFieldSchemaMap,
  sanitizedEditorConfig,
  schemaPath,
}: {
  clientFeatures: ClientFeatures
  clientFieldSchemaMap: ClientFieldSchemaMap
  sanitizedEditorConfig: SanitizedServerEditorConfig
  schemaPath: string
}): FeatureClientSchemaMap {
  const featureClientSchemaMap: FeatureClientSchemaMap = {}

  /**
   * Handle sub-fields (formstate of those)
   */
  // The args.fieldSchemaMap generated before in buildFormState should contain all of lexical features' sub-field schemas
  // as well, as it already called feature.generateSchemaMap for each feature.
  // We will check for the existance resolvedFeature.generateSchemaMap to skip unnecessary loops for constructing featureSchemaMap, but we don't run it here
  for (const [featureKey, resolvedFeature] of sortedFeatures(sanitizedEditorConfig)) {
    const skipped =
      resolvedFeature.ClientFeature && !clientFeatures[featureKey]?.clientFeatureProvider
    if (skipped || !resolvedFeature.generateSchemaMap) {
      continue
    }

    const featureSchemaPath = `${schemaPath}.lexical_internal_feature.${featureKey}`
    const featureSchema: FeatureClientSchemaMap[string] = {}

    // Like args.fieldSchemaMap, we only want to include the sub-fields of the current feature
    const featureEntries: ClientFieldSchemaMap =
      getFeatureEntriesByPath({ clientFieldSchemaMap }).get(featureSchemaPath) ?? new Map()

    for (const [key, entry] of featureEntries) {
      featureSchema[key] = 'fields' in entry ? entry.fields : (Object.freeze([entry]) as any)
    }

    featureClientSchemaMap[featureKey] = Object.freeze(featureSchema)
  }

  return Object.freeze(featureClientSchemaMap)
}

export function initLexicalFeatures(args: Args): {
  clientFeatures: ClientFeatures
  featureClientImportMap: FeatureClientImportMap
  featureClientSchemaMap: FeatureClientSchemaMap
} {
  const {
    clientFieldSchemaMap,
    payload: { importMap },
    sanitizedEditorConfig,
    schemaPath,
  } = args

  const { clientFeatures, featureClientImportMap } = cachedIn(
    clientFeaturesCache,
    sanitizedEditorConfig,
    importMap,
    () => buildClientFeatures({ importMap, sanitizedEditorConfig }),
  )

  const bySchemaPath = cachedIn(
    featureClientSchemaMapCache,
    clientFieldSchemaMap,
    sanitizedEditorConfig,
    () => new Map<string, FeatureClientSchemaMap>(),
  )
  let featureClientSchemaMap = bySchemaPath.get(schemaPath)
  if (!featureClientSchemaMap) {
    featureClientSchemaMap = buildFeatureClientSchemaMap({
      clientFeatures,
      clientFieldSchemaMap,
      sanitizedEditorConfig,
      schemaPath,
    })
    bySchemaPath.set(schemaPath, featureClientSchemaMap)
  }

  return {
    clientFeatures,
    featureClientImportMap,
    featureClientSchemaMap,
  }
}

const FEATURE_PATH_SEGMENT = '.lexical_internal_feature.'

const featureEntriesCache = new WeakMap<ClientFieldSchemaMap, Map<string, ClientFieldSchemaMap>>()

/**
 * Groups the client field schema map entries by the lexical feature they belong to,
 * so each rich text field does not have to scan the whole client field schema map.
 */
function getFeatureEntriesByPath({
  clientFieldSchemaMap,
}: {
  clientFieldSchemaMap: ClientFieldSchemaMap
}): Map<string, ClientFieldSchemaMap> {
  const cachedEntriesByPath = featureEntriesCache.get(clientFieldSchemaMap)

  if (cachedEntriesByPath) {
    return cachedEntriesByPath
  }

  const entriesByPath = new Map<string, ClientFieldSchemaMap>()

  for (const [key, entry] of clientFieldSchemaMap) {
    let segmentIndex = key.indexOf(FEATURE_PATH_SEGMENT)

    // An entry of a rich text field nested in a feature also belongs to each outer feature
    while (segmentIndex !== -1) {
      const featureKeyStart = segmentIndex + FEATURE_PATH_SEGMENT.length
      const featureKeyEnd = key.indexOf('.', featureKeyStart)
      const featurePath = featureKeyEnd === -1 ? key : key.slice(0, featureKeyEnd)

      let featureEntries = entriesByPath.get(featurePath)

      if (!featureEntries) {
        featureEntries = new Map()
        entriesByPath.set(featurePath, featureEntries)
      }

      featureEntries.set(key, entry)

      segmentIndex = key.indexOf(FEATURE_PATH_SEGMENT, featureKeyStart)
    }
  }

  featureEntriesCache.set(clientFieldSchemaMap, entriesByPath)

  return entriesByPath
}
