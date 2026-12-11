import type {
  BuildFormStateArgs,
  ClientConfig,
  ErrorResult,
  FormState,
  ServerFunction,
  User,
} from 'payload'

import { canAccessAdmin, formatErrors, UnauthorizedError } from 'payload'
import { getDataFromFormState, getSelectMode } from 'payload/shared'

import { withDormantData, wokenRowsState } from '../forms/fieldSchemasToFormState/dormantRows.js'
import { fieldSchemasToFormState } from '../forms/fieldSchemasToFormState/index.js'
import { renderField } from '../forms/fieldSchemasToFormState/renderField.js'
import { formStateChanges, unpackFormState } from '../forms/Form/packFormState.js'
import { packRenderedPaths, unpackRenderedPaths } from '../forms/renderedPaths/index.js'
import { getClientConfig } from './getClientConfig.js'
import { getClientSchemaMap } from './getClientSchemaMap.js'
import { getSchemaMap } from './getSchemaMap.js'
import { handleFormStateLocking } from './handleFormStateLocking.js'
import { handleLivePreview } from './handleLivePreview.js'
import { handlePreview } from './handlePreview.js'
import { handleStaleDataCheck } from './handleStaleDataCheck.js'

export type LockedState = {
  isLocked: boolean
  lastEditedAt: string
  user?: number | string | User
}

export type StaleDataState = {
  currentUpdatedAt: string
  isStale: boolean
}

export type BuildFormStateSuccessResult = {
  clientConfig?: ClientConfig
  /** Digit: the values a plain refresh's answer depends on (forms/fieldSchemasToFormState/dependencies). */
  dependencies?: { paths: string[]; subtrees: string[] }
  errors?: never
  indexPath?: string
  livePreviewURL?: string
  lockedState?: LockedState
  previewURL?: string
  staleDataState?: StaleDataState
  state: FormState
}

type BuildFormStateErrorResult = {
  livePreviewURL?: never
  lockedState?: never
  previewURL?: never
  staleDataState?: never
  state?: never
} & (
  | {
      message: string
    }
  | ErrorResult
)

export type BuildFormStateResult = BuildFormStateErrorResult | BuildFormStateSuccessResult

export const buildFormStateHandler: ServerFunction<
  BuildFormStateArgs,
  Promise<BuildFormStateResult>
> = async (args) => {
  const { req } = args

  // Digit: a packed request (forms/Form/packFormState.ts) is restored before anything reads it.
  if (args.packedFormState === true && args.formState && typeof args.formState === 'object') {
    unpackFormState(args.formState)
  }

  try {
    await canAccessAdmin({ req })
    // Digit: paths equal to their keys travel as `true` (forms/renderedPaths).
    const res = await buildFormState({ ...args, formState: unpackRenderedPaths(args.formState) })
    if (res?.state) {
      res.state = packRenderedPaths(res.state)
    }

    return res
  } catch (err) {
    req.payload.logger.error({ err, msg: `There was an error building form state` })

    if (err.message === 'Could not find field schema for given path') {
      return {
        message: err.message,
      }
    }

    if (err.message === 'Unauthorized') {
      throw new UnauthorizedError()
    }

    return formatErrors(err)
  }
}

export const buildFormState = async (
  args: BuildFormStateArgs,
): Promise<BuildFormStateSuccessResult> => {
  const {
    id: idFromArgs,
    changesOnly,
    checkForStaleData,
    collectionSlug,
    data: incomingData,
    docPermissions,
    docPreferences,
    documentFormState,
    dormantRows,
    fieldsUnchanged,
    formState,
    globalSlug,
    initialBlockData,
    initialBlockFormState,
    mockRSCs,
    operation,
    originalUpdatedAt,
    readOnly,
    renderAllFields,
    req,
    req: {
      i18n,
      payload,
      payload: { config },
    },
    returnLivePreviewURL,
    returnLockStatus,
    returnPreviewURL,
    widgetSlug,
    schemaPath = collectionSlug || globalSlug || widgetSlug,
    select,
    skipClientConfigAuth,
    skipValidation,
    trackDependencies,
    updateLastEdited,
    user,
    wakeRows: wakeRowsArg,
  } = args

  // Digit: a wake (forms/fieldSchemasToFormState/dormantRows.ts) names the rows to build by their paths.
  const wakeRows =
    Array.isArray(wakeRowsArg) &&
    wakeRowsArg.length > 0 &&
    wakeRowsArg.every(
      (rowPath) => typeof rowPath === 'string' && /^[^.]+(?:\.[^.]+)*\.\d+$/.test(rowPath),
    )
      ? wakeRowsArg
      : undefined

  const selectMode = select ? getSelectMode(select) : undefined

  if (!collectionSlug && !globalSlug && !widgetSlug) {
    throw new Error('Either collectionSlug, globalSlug, or widgetSlug must be provided')
  }

  // Digit: the browser knows that no field's state can change (forms/Form/serverDependencies.ts) and asks
  // only for what does not come from the fields: the document lock and the check for changes by someone else.
  if (fieldsUnchanged === true) {
    const unchangedID = collectionSlug ? idFromArgs : undefined
    const unchanged: BuildFormStateSuccessResult = {
      lockedState: returnLockStatus
        ? await handleFormStateLocking({
            id: unchangedID,
            collectionSlug,
            globalSlug,
            req,
            updateLastEdited,
          })
        : undefined,
      state: {},
    }

    if (checkForStaleData && originalUpdatedAt && ((collectionSlug && idFromArgs) || globalSlug)) {
      unchanged.staleDataState = await handleStaleDataCheck({
        id: unchangedID,
        collectionSlug,
        globalSlug,
        originalUpdatedAt,
        req,
      })
    }

    return unchanged
  }

  const schemaMap = getSchemaMap({
    collectionSlug,
    config,
    globalSlug,
    i18n,
    widgetSlug,
  })

  const clientSchemaMap = getClientSchemaMap({
    collectionSlug,
    config: getClientConfig({
      config,
      i18n,
      importMap: req.payload.importMap,
      user: skipClientConfigAuth ? true : req.user,
    }),
    globalSlug,
    i18n,
    payload,
    schemaMap,
    widgetSlug,
  })

  const id = collectionSlug ? idFromArgs : undefined
  const fieldOrEntityConfig = schemaMap.get(schemaPath)

  if (!fieldOrEntityConfig) {
    throw new Error(`Could not find "${schemaPath}" in the fieldSchemaMap`)
  }

  if (
    (!('fields' in fieldOrEntityConfig) ||
      !fieldOrEntityConfig.fields ||
      !fieldOrEntityConfig.fields.length) &&
    'type' in fieldOrEntityConfig &&
    fieldOrEntityConfig.type !== 'blocks'
  ) {
    throw new Error(
      `The field found in fieldSchemaMap for "${schemaPath}" does not contain any subfields.`,
    )
  }

  // If there is form state but no data, deduce data from that form state, e.g. on initial load
  // Otherwise, use the incoming data as the source of truth, e.g. on subsequent saves
  // Digit: a dormant row arrives as its data (forms/fieldSchemasToFormState/dormantRows.ts).
  const data = incomingData || withDormantData(getDataFromFormState(formState, true), formState)

  let documentData = undefined

  if (documentFormState) {
    documentData = getDataFromFormState(documentFormState, true)
  }

  let blockData = initialBlockData

  if (initialBlockFormState) {
    blockData = getDataFromFormState(initialBlockFormState, true)
  }

  /**
   * When building state for sub schemas we need to adjust:
   * - `fields`
   * - `parentSchemaPath`
   * - `parentPath`
   *
   * Type assertion is fine because we wrap sub schemas in an array
   * so we can safely map over them within `fieldSchemasToFormState`
   */
  const fields = Array.isArray(fieldOrEntityConfig)
    ? fieldOrEntityConfig
    : 'fields' in fieldOrEntityConfig
      ? fieldOrEntityConfig.fields
      : [fieldOrEntityConfig]

  // Ensure data.id is present during form state requests, where the data
  // is passed from the client as an argument, without the ID
  if (!data.id && id) {
    data.id = id
  }

  // Digit: a plain refresh of a document's own form without validation learns which values its answer
  // depends on (forms/fieldSchemasToFormState/dependencies.ts). An upload's `file` is always part of the
  // answer, so its collection gets none.
  let dependencies: BuildFormStateSuccessResult['dependencies']
  const recordDependencies =
    trackDependencies === true &&
    skipValidation === true &&
    formState &&
    !incomingData &&
    !documentFormState &&
    !initialBlockFormState &&
    !renderAllFields &&
    schemaPath === (collectionSlug || globalSlug) &&
    !(collectionSlug && payload.collections[collectionSlug]?.config?.upload)

  const formStateResult = await fieldSchemasToFormState({
    id,
    clientFieldSchemaMap: clientSchemaMap,
    collectionSlug,
    data,
    documentData,
    fields,
    fieldSchemaMap: schemaMap,
    globalSlug,
    initialBlockData: blockData,
    mockRSCs,
    onDependencies: recordDependencies
      ? (result) => {
          dependencies = result
        }
      : undefined,
    operation,
    permissions: docPermissions?.fields || {},
    preferences: docPreferences || { fields: {} },
    previousFormState: formState,
    readOnly,
    renderAllFields,
    renderFieldFn: (args) => renderField({ ...args, user }),
    req,
    schemaPath,
    select,
    selectMode,
    skipValidation,
    // Digit: dormant rows (forms/fieldSchemasToFormState/dormantRows.ts). A collapsed row starts dormant where the
    // caller asks (opening a document, a reset); a plain refresh keeps the browser's entries of a dormant row.
    dormantRows: dormantRows === true && !formState,
    savedData: Boolean(formState) && Boolean(incomingData),
    skipDormantData:
      Boolean(formState) && !incomingData && !renderAllFields && skipValidation === true,
    wakeRows,
  })

  if (wakeRows) {
    return {
      state: wokenRowsState(formStateResult, wakeRows),
    }
  }

  // Maintain form state of auth / upload fields
  if (collectionSlug && formState) {
    if (payload.collections[collectionSlug]?.config?.upload && formState.file) {
      formStateResult.file = formState.file
    }
  }

  let lockedStateResult: LockedState | undefined

  if (returnLockStatus) {
    lockedStateResult = await handleFormStateLocking({
      id,
      collectionSlug,
      globalSlug,
      req,
      updateLastEdited,
    })
  }

  let staleDataStateResult: StaleDataState | undefined

  if (checkForStaleData && originalUpdatedAt && ((collectionSlug && id) || globalSlug)) {
    staleDataStateResult = await handleStaleDataCheck({
      id,
      collectionSlug,
      globalSlug,
      originalUpdatedAt,
      req,
    })
  }

  const res: BuildFormStateSuccessResult = {
    lockedState: lockedStateResult,
    staleDataState: staleDataStateResult,
    // Digit: a plain refresh (the browser keeps its values and rows) gets only the fields that change its state.
    state:
      changesOnly === true && formState && !incomingData && !renderAllFields
        ? formStateChanges({ incomingState: formStateResult, sentState: formState })
        : formStateResult,
  }

  if (dependencies) {
    res.dependencies = dependencies
  }

  if (returnLivePreviewURL) {
    const { livePreviewURL } = await handleLivePreview({
      collectionSlug,
      config,
      data,
      globalSlug,
      req,
    })

    // Important: only set this when not undefined,
    // Otherwise it will travel through the network as `$undefined`
    if (livePreviewURL) {
      res.livePreviewURL = livePreviewURL
    }
  }

  if (returnPreviewURL) {
    const { previewURL } = await handlePreview({
      collectionSlug,
      config,
      data,
      globalSlug,
      req,
    })

    // Important: only set this when not undefined,
    // Otherwise it will travel through the network as `$undefined`
    if (previewURL) {
      res.previewURL = previewURL
    }
  }

  return res
}
