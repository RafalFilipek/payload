'use client'

import type { BuildFormStateArgs, Data, FormState, PayloadRequest, User } from 'payload'
import type { Dispatch, RefObject } from 'react'

import { dequal } from 'dequal/lite'
import {
  deepCopyObjectSimpleWithoutReactComponents,
  getDataFromFormState,
  hasAutosaveTimer,
} from 'payload/shared'
import React, { use, useCallback, useEffect, useMemo, useRef, useState } from 'react'

import type { TaskContext, UseQueueResult } from '../../hooks/useQueue.js'
import type { BuildFormStateSuccessResult } from '../../utilities/buildFormState.js'
import type { FieldAction, Context as FormContextType, FormProps } from './types.js'

import { useQueue } from '../../hooks/useQueue.js'
import { useAuth } from '../../providers/Auth/index.js'
import { useConfig } from '../../providers/Config/index.js'
import { useDocumentInfo } from '../../providers/DocumentInfo/index.js'
import { LivePreviewContext } from '../../providers/LivePreview/context.js'
import { useOperation } from '../../providers/Operation/index.js'
import { useServerFunctions } from '../../providers/ServerFunctions/index.js'
import { useTranslation } from '../../providers/Translation/index.js'
import { abortAndIgnore } from '../../utilities/abortAndIgnore.js'
import { changesFormData } from './changesFormData.js'
import { useDocumentForm } from './context.js'
import {
  compactDormantRows,
  dormantRowsAt,
  dormantRowsToWake,
  rowEntries,
  sameEntries,
} from './dormantRows.js'
import { fieldReducer } from './fieldReducer.js'
import { mergeServerFormState } from './mergeServerFormState.js'
import { packFormState } from './packFormState.js'
import { requestPriority } from './requestPriority.js'
import { clearRenderPathsForChangedRows } from './rowHelpers.js'
import { answerUnchanged } from './serverDependencies.js'

type FormStateRequestArgs = Omit<BuildFormStateArgs, 'req'>

type AfterSaveArgs = {
  /** How saved values merge with edits made during a background save. */
  acceptValues?: boolean
  isCurrent?: TaskContext['isCurrent']
  /** Refresh document permissions before rebuilding saved state. */
  refreshPermissions?: boolean
  /** The document returned by a successful create or update, used as the source of saved field values. */
  savedDocument?: Data
}

type ValidateArgs = {
  isCurrent?: TaskContext['isCurrent']
  /** Local commits need server validation before their onSubmit callback runs. */
  isLocalSubmission?: boolean
  skipValidation?: boolean
}

/** A completed validation result; callers can decide whether to submit without rebuilding or applying field state. */
type FormValidationResult = {
  /** Values derived from the validated fields, ready for the submission handler. */
  data: Data
  /** Whether server validation already rebuilt field state for this submission. */
  didRefreshFormState: boolean
  /** The fields already applied to the form, including errors and server-rendered components. */
  fields: FormState
  /** False when server or enabled client validation rejects a field. */
  isValid: boolean
}

export type UseFormStateResult = {
  /** Applies local field updates through the form reducer. */
  dispatchFields: Dispatch<FieldAction>
  dispatchFieldsWithoutIncrementingFormSequence: Dispatch<FieldAction>
  /** Current fields, including their values, validation errors, and rendered components. */
  formState: FormState
  getFormSequence: () => number
  /** True while the caller initializes the form or the selected schema is being rebuilt. */
  isInitializing: boolean
  /** Whether the form has unsaved field changes. */
  isModified: boolean
  /** Whether the current fields pass validation. */
  isValid: boolean
  /** Baseline used to distinguish local edits from applied server state. */
  prevFormStateRef: RefObject<FormState>
  /** Queues a server refresh after field edits or changes to the selected fields. */
  queueFormStateRefresh: (args?: { force?: boolean }) => void
  queueTask: UseQueueResult['queueTask']
  /** Rebuilds field state within the active request using the current fields or a saved document. */
  refreshFormState: (action: FormStateAction) => Promise<FormState | undefined>
  /** Rebuilds field state from new data and clears the modified flag. */
  resetFormState: (data: unknown) => Promise<void>
  resetQueue: UseQueueResult['resetQueue']
  setIsValid: FormContextType['setIsValid']
  setModified: FormContextType['setModified']
  setModifiedWithoutTracking: FormContextType['setModified']
  submissionErrorsRef: RefObject<{ fields: FormState; isCurrent: () => boolean } | undefined>
  /** Checks the form before submission and returns its fields, data, and whether it's valid. */
  validateForm: (args?: ValidateArgs) => Promise<FormValidationResult>
}

type FormStateAction = { isCurrent?: TaskContext['isCurrent'] } & (
  | { data: unknown; type: 'reset' }
  | ({ type: 'afterSave' } & AfterSaveArgs)
  | { type: 'refresh' }
  | { type: 'validate' }
)

/** Mutable document bookkeeping shared by requests during this editing session. */
type DocumentSession = {
  /** Prevents repeated first-edit stale-data checks until the saved or refreshed document establishes a new baseline. */
  hasCheckedForStaleData: boolean
  /** Unix time in milliseconds of the last requested lock heartbeat; throttled to LAST_EDITED_INTERVAL_MS. */
  lastEditedAt: number
  /** Saved document's updatedAt timestamp, compared by the server with the current persisted value. */
  originalUpdatedAt?: string
}

const LAST_EDITED_INTERVAL_MS = 10_000

type Args = {
  contextRef: RefObject<FormContextType>
  /** Called with the merged form state after a refresh or local validation applies it. */
  onApplied: (formState: FormState, submitted?: boolean) => void
  onReset: () => void
  props: Pick<
    FormProps,
    | 'disableValidationOnSubmit'
    | 'initialState'
    | 'isDocumentForm'
    | 'isInitializing'
    | 'readOnly'
    | 'schemaPath'
    | 'select'
    | 'widgetSlug'
  >
  resetSequenceRef: RefObject<number>
}

/**
 * Maintains form state and provides methods to update fields, validate, refresh, and reset the form.
 * Tracks whether the form is modified, valid, or initializing.
 * Calls `getFormState` when server state needs to be refreshed.
 *
 * @example
 * const { formState, dispatchFields, queueFormStateRefresh } = useFormState(args)
 *
 * dispatchFields({ type: 'UPDATE', path: 'title', value: 'Updated title' })
 * queueFormStateRefresh() // Refresh server state after a local edit.
 */
export const useFormState = ({
  contextRef,
  onApplied,
  onReset,
  props,
  resetSequenceRef,
}: Args): UseFormStateResult => {
  const { isDocumentForm } = props

  const [formState, setFormState] = useState<FormState>(() => props.initialState || {})
  const formStateRef = useRef(formState)

  const formSequenceRef = useRef(0)
  const getFormSequence = useCallback(() => formSequenceRef.current, [])
  const requestQueueOptions = useMemo(() => ({ getSequence: getFormSequence }), [getFormSequence])
  const { queueTask, resetQueue } = useQueue(requestQueueOptions)

  // Digit: wakes dormant rows (./dormantRows.ts); set below, once the form's server functions are known.
  const wakeRowsRef = useRef<((path: string, rowIndexes: number[]) => Promise<boolean>) | null>(
    null,
  )

  const dispatchFieldsWithoutIncrementingFormSequence = useCallback<React.Dispatch<FieldAction>>(
    (action) => {
      const stateBefore = formStateRef.current
      const newState = fieldReducer(stateBefore, action)

      // A queued task can start before React commits the preceding task's state update.
      formStateRef.current = newState
      contextRef.current.fields = newState
      setFormState(newState)

      // Digit: a dormant row the editor opens, or that an error lands in, gets its fields.
      const opens = action.type === 'SET_ROW_COLLAPSED' || action.type === 'SET_ALL_ROWS_COLLAPSED'
      if (
        wakeRowsRef.current &&
        newState !== stateBefore &&
        (opens ||
          action.type === 'ADD_SERVER_ERRORS' ||
          action.type === 'MERGE_SERVER_STATE' ||
          action.type === 'REPLACE_STATE')
      ) {
        for (const [path, rowIndexes] of dormantRowsToWake(
          newState,
          opens ? action.path : undefined,
        )) {
          void wakeRowsRef.current(path, rowIndexes)
        }
      }
    },
    [contextRef],
  )

  const dispatchFields = useCallback<React.Dispatch<FieldAction>>(
    (action) => {
      if (changesFormData({ action, currentState: formStateRef.current })) {
        formSequenceRef.current += 1
      }
      dispatchFieldsWithoutIncrementingFormSequence(action)
    },
    [dispatchFieldsWithoutIncrementingFormSequence, formSequenceRef],
  )

  contextRef.current.fields = formStateRef.current

  const prevFormStateRef = useRef(formState)

  const [isValid, setIsValid] = useState(true)
  const [isModified, setModifiedWithoutTracking] = useState(false)
  const setModified = useCallback(
    (isModified: boolean) => {
      if (isModified) {
        formSequenceRef.current += 1
      }
      setModifiedWithoutTracking(isModified)
    },
    [formSequenceRef],
  )
  const submissionErrorsRef = useRef<{ fields: FormState; isCurrent: () => boolean } | undefined>(
    undefined,
  )
  const lastRefreshSequenceRef = useRef(-1)
  // Digit: the state right after the last answer to a plain refresh, with what that answer depends on
  // (./serverDependencies.ts).
  const answerBaselineRef = useRef<Parameters<typeof answerUnchanged>[0]['baseline']>(null)

  const { user } = useAuth()
  const { config } = useConfig()
  const document = useDocumentInfo()
  const operation = useOperation()
  const livePreview = isDocumentForm ? use(LivePreviewContext) : null
  const { t } = useTranslation()
  const { getFormState } = useServerFunctions()
  const parentDocumentForm = useDocumentForm()

  const documentSessionRef = useRef<DocumentSession>({
    hasCheckedForStaleData: false,
    lastEditedAt: 0,
    originalUpdatedAt: document.data?.updatedAt,
  })

  useEffect(() => {
    documentSessionRef.current.lastEditedAt = Date.now()
  }, [])

  const [isInitializing, setIsInitializing] = useState(false)

  const latest = {
    config,
    document,
    getFormState,
    livePreview,
    onApplied,
    onReset,
    operation,
    parentDocumentForm,
    props,
    t,
    user,
  }

  const latestRef = useRef(latest)

  latestRef.current = latest

  const abortControllerRef = useRef<AbortController>(null)
  const resetAbortControllerRef = useRef<AbortController>(null)

  useEffect(() => {
    return () => {
      abortAndIgnore(abortControllerRef.current)
      abortAndIgnore(resetAbortControllerRef.current)
    }
  }, [])

  const refreshFormState = useCallback(
    async (action: FormStateAction) => {
      const sequence = formSequenceRef.current
      const resetSequence = resetSequenceRef.current
      const isCurrent =
        action.isCurrent ??
        (() => formSequenceRef.current === sequence && resetSequenceRef.current === resetSequence)
      const current = latestRef.current
      const isRefresh = action.type === 'refresh'
      const isReset = action.type === 'reset'
      const isValidation = action.type === 'validate'
      const savedDocument = action.type === 'afterSave' ? action.savedDocument : undefined
      const submitted = isRefresh ? Boolean(contextRef.current.submitted) : isValidation

      const acceptValues = isValidation
        ? true
        : action.type === 'afterSave'
          ? action.acceptValues
          : undefined

      if (!isRefresh) {
        answerBaselineRef.current = null
      }

      const { document, livePreview, props } = current

      const {
        isDocumentForm,
        readOnly,
        schemaPath: schemaPathFromProps,
        select,
        widgetSlug,
      } = props

      const schemaPath =
        schemaPathFromProps ||
        widgetSlug ||
        ((isDocumentForm || isReset) && (document.collectionSlug || document.globalSlug))

      if (!schemaPath) {
        if (isReset) {
          throw new Error(current.t('error:unspecific'))
        }

        if (isRefresh) {
          current.onApplied(contextRef.current.fields, submitted)
        }

        return
      }

      const isNested =
        !widgetSlug && schemaPath !== document.collectionSlug && schemaPath !== document.globalSlug

      // Digit: a plain refresh of a document's own form whose answer is known to change nothing asks only
      // for the lock and the stale data check (./serverDependencies.ts).
      const plainDocumentRefresh =
        isRefresh &&
        isDocumentForm &&
        !isNested &&
        !widgetSlug &&
        !select &&
        !submitted &&
        !submissionErrorsRef.current?.isCurrent()

      const fieldsUnchanged =
        plainDocumentRefresh &&
        answerUnchanged({
          baseline: answerBaselineRef.current,
          fields: contextRef.current.fields,
        })

      const formState =
        isReset || fieldsUnchanged
          ? undefined
          : deepCopyObjectSimpleWithoutReactComponents(contextRef.current.fields ?? {}, {
              excludeFiles: true,
            })

      const data = isReset
        ? (action.data as Data)
        : isNested
          ? getDataFromFormState(formState, true)
          : savedDocument

      if (data && formState && action.type === 'afterSave' && acceptValues === true) {
        clearRenderPathsForChangedRows({ data, formState })
      }

      const args: FormStateRequestArgs = {
        id: widgetSlug ? undefined : document.id,
        collectionSlug: widgetSlug ? undefined : document.collectionSlug,
        data,
        docPermissions: widgetSlug || isNested ? { fields: true } : document.docPermissions,
        docPreferences: widgetSlug
          ? { fields: {} }
          : !document.id && !document.globalSlug && select
            ? null
            : undefined,
        documentFormState: isNested ? current.parentDocumentForm?.getFields?.() : undefined,
        formState,
        globalSlug: widgetSlug ? undefined : document.globalSlug,
        initialBlockData: isNested ? data : undefined,
        operation: current.operation,
        readOnly,
        renderAllFields: isValidation || isReset,
        schemaPath,
        select,
        skipValidation: isReset || !(submitted || isNested || widgetSlug),
        widgetSlug,
      }

      // Digit: a reset of a document's form builds it as on opening, collapsed rows dormant (./dormantRows.ts).
      if (isReset && isDocumentForm && !isNested) {
        args.dormantRows = true
      }

      // Digit: the request carries a packed copy, and a plain refresh asks for the changed fields only
      // (forms/Form/packFormState.ts); the merge below keeps every field the answer leaves out.
      if (formState) {
        // Digit: a dormant row goes as its data, not as its entries (./dormantRows.ts).
        args.formState = packFormState(compactDormantRows(formState, savedDocument))
        args.packedFormState = true
        args.changesOnly = isRefresh && !isNested
        args.trackDependencies = plainDocumentRefresh
      }

      if (fieldsUnchanged) {
        args.fieldsUnchanged = true
        args.docPreferences = null
      }

      if (isDocumentForm && !isReset) {
        const session = documentSessionRef.current

        if (savedDocument) {
          session.originalUpdatedAt = savedDocument.updatedAt
          session.hasCheckedForStaleData = false
          args.returnLivePreviewURL =
            livePreview?.isLivePreviewEnabled && livePreview.typeofLivePreviewURL === 'function'
          args.returnPreviewURL = livePreview?.isPreviewEnabled
        } else {
          // A router refresh can supply a newer baseline for stale-data detection.
          if (
            document.data?.updatedAt &&
            document.data.updatedAt > (session.originalUpdatedAt ?? '')
          ) {
            session.originalUpdatedAt = document.data.updatedAt
            session.hasCheckedForStaleData = false
          }

          const isLockingEnabled = document.docConfig?.lockDocuments !== false
          const now = Date.now()

          args.updateLastEdited =
            isLockingEnabled && now - session.lastEditedAt >= LAST_EDITED_INTERVAL_MS

          if (args.updateLastEdited) {
            session.lastEditedAt = now
          }

          // Autosave's own writes must not be reported as changes by another editor.
          args.checkForStaleData = Boolean(
            !session.hasCheckedForStaleData &&
            session.originalUpdatedAt &&
            current.operation === 'update' &&
            !document.isTrashed &&
            !hasAutosaveTimer(document.docConfig),
          )

          if (args.checkForStaleData) {
            session.hasCheckedForStaleData = true
          }

          args.originalUpdatedAt = args.checkForStaleData ? session.originalUpdatedAt : undefined
          args.returnLockStatus = isLockingEnabled
        }
      }

      const controllerRef = isReset ? resetAbortControllerRef : abortControllerRef
      abortAndIgnore(controllerRef.current)
      const controller = new AbortController()
      controllerRef.current = controller

      try {
        if (
          savedDocument &&
          current.props.isDocumentForm &&
          action.type === 'afterSave' &&
          action.refreshPermissions !== false
        ) {
          args.docPermissions = await current.document.getDocPermissions(savedDocument, isCurrent)
        }

        // A successful create replaces the form and loads its own initial state.
        if (savedDocument && current.operation === 'create') {
          return
        }

        if (args.docPreferences === undefined) {
          args.docPreferences = await current.document.getDocPreferences?.()
        }

        if (controller.signal.aborted || !isCurrent()) {
          if (isValidation) {
            throw new Error(current.t('error:unspecific'))
          }

          return
        }

        const response = await current.getFormState({
          ...args,
          signal: controller.signal,
        })

        if (
          controller.signal.aborted ||
          !isCurrent() ||
          !dequal(current.props.select, latestRef.current.props.select)
        ) {
          if (isValidation) {
            throw new Error(current.t('error:unspecific'))
          }

          return
        }

        if (!response?.state) {
          if (isRefresh) {
            return
          }

          throw new Error(current.t('error:unspecific'))
        }

        const successResponse = response as BuildFormStateSuccessResult

        if (isReset) {
          current.onReset()

          const fields = successResponse.state
          contextRef.current.setModified(false)
          prevFormStateRef.current = fields
          dispatchFieldsWithoutIncrementingFormSequence({ type: 'REPLACE_STATE', state: fields })
          return fields
        }

        if (isDocumentForm) {
          const { livePreviewURL, lockedState, previewURL, staleDataState, state } = successResponse

          if (savedDocument) {
            if (document.docConfig && 'upload' in document.docConfig && document.docConfig.upload) {
              delete state.file
            }

            if (
              livePreview?.isLivePreviewEnabled &&
              livePreview.typeofLivePreviewURL === 'function'
            ) {
              livePreview.setURL(livePreviewURL)
            }

            if (livePreview?.isPreviewEnabled) {
              livePreview.setPreviewURL(previewURL)
            }
          } else {
            if (document.docConfig?.lockDocuments !== false) {
              document.setDocumentIsLocked?.(true)

              if (lockedState?.user) {
                const lock = document.documentLockState.current
                const previousOwnerID = typeof lock?.user === 'object' ? lock?.user?.id : lock?.user

                const lockedUserID =
                  typeof lockedState.user === 'object' ? lockedState.user.id : lockedState.user

                if (!lock || lockedUserID !== previousOwnerID) {
                  document.documentLockState.current = {
                    hasShownLockedModal: lock?.hasShownLockedModal || false,
                    isLocked: true,
                    user: lockedState.user,
                  }

                  document.setCurrentEditor?.(lockedState.user as User)
                }

                if (lockedState.lastEditedAt) {
                  document.setLastUpdateTime(new Date(lockedState.lastEditedAt).getTime())
                }
              }
            }

            if (staleDataState?.isStale) {
              document.setIsStale?.(true)
            }
          }
        }

        if (fieldsUnchanged) {
          current.onApplied(contextRef.current.fields, submitted)
          return contextRef.current.fields
        }

        const currentState = contextRef.current.fields ?? {}

        // Validation uses the server's field set.
        // Keep client-only fields without lastRenderedPath, such as Lexical block names.
        const stateToMerge = isValidation
          ? Object.fromEntries([
              ...Object.entries(currentState).filter(
                ([path, field]) =>
                  !field.lastRenderedPath &&
                  !current.props.select &&
                  !Object.entries(successResponse.state).some(
                    ([parentPath, parent]) =>
                      parent.passesCondition === false && path.startsWith(`${parentPath}.`),
                  ),
              ),
              ...Object.keys(successResponse.state).map((path) => [path, currentState[path] ?? {}]),
            ])
          : currentState

        const appliedState = mergeServerFormState({
          acceptValues,
          currentState: stateToMerge,
          incomingState: successResponse.state,
        })

        const merge = () => {
          if (isValidation) {
            prevFormStateRef.current = appliedState
            dispatchFieldsWithoutIncrementingFormSequence({
              type: 'REPLACE_STATE',
              state: appliedState,
            })
            return
          }

          dispatchFieldsWithoutIncrementingFormSequence({
            type: 'MERGE_SERVER_STATE',
            acceptValues,
            prevStateRef: prevFormStateRef,
            serverState: successResponse.state,
          })

          // Refresh validation cannot reproduce submit-time errors such as uniqueness failures.
          if (submissionErrorsRef.current?.isCurrent()) {
            dispatchFieldsWithoutIncrementingFormSequence({
              type: 'ADD_SERVER_ERRORS',
              errors: Object.entries(submissionErrorsRef.current.fields).flatMap(([path, field]) =>
                field.valid === false
                  ? [
                      {
                        message: field.errorMessage || current.t('error:correctInvalidFields'),
                        path,
                      },
                    ]
                  : [],
              ),
            })
          }
        }

        if (isRefresh) {
          React.startTransition(merge)
          // The merge above has already updated the fields' ref.
          answerBaselineRef.current =
            plainDocumentRefresh && successResponse.dependencies
              ? {
                  dependencies: successResponse.dependencies,
                  state: contextRef.current.fields,
                }
              : null
        } else {
          merge()
        }

        if (isRefresh || isValidation) {
          current.onApplied(appliedState, submitted)
        }

        return appliedState
      } finally {
        if (controllerRef.current === controller) {
          controllerRef.current = null
          setIsInitializing(false)
        }
      }
    },
    [contextRef, dispatchFieldsWithoutIncrementingFormSequence, resetSequenceRef, prevFormStateRef],
  )

  const queueFormStateRefresh = useCallback<UseFormStateResult['queueFormStateRefresh']>(
    ({ force = false } = {}) => {
      void queueTask({
        priority: requestPriority.formState,
        task: ({ isCurrent }) => {
          if (!force && lastRefreshSequenceRef.current === formSequenceRef.current) {
            return Promise.resolve(undefined)
          }
          lastRefreshSequenceRef.current = formSequenceRef.current
          return refreshFormState({ type: 'refresh', isCurrent })
        },
      }).catch((err) => {
        console.error('Error refreshing form state', err) // eslint-disable-line no-console
      })
    },
    [formSequenceRef, queueTask, refreshFormState],
  )

  const validateFields = useCallback(
    async ({ isCurrent = () => true }: { isCurrent?: TaskContext['isCurrent'] } = {}) => {
      const { config, document, operation, parentDocumentForm, t, user } = latestRef.current
      const { id, collectionSlug } = document
      const validatedFieldState: FormState = {}
      let isValid = true

      const data = contextRef.current.getData()

      const validationPromises = Object.entries(contextRef.current.fields).map(
        async ([path, field]) => {
          const validatedField = { ...field }
          const pathSegments = path ? path.split('.') : []

          if (field.passesCondition !== false) {
            let validationResult: boolean | string = validatedField.valid

            if ('validate' in field && typeof field.validate === 'function') {
              let valueToValidate = field.value

              if (field?.rows && Array.isArray(field.rows)) {
                valueToValidate = contextRef.current.getDataByPath(path)
              }

              validationResult = await field.validate(valueToValidate, {
                ...field,
                id,
                collectionSlug,
                // If there is a parent document form, we can get the data from that form
                blockData: undefined, // Will be expensive to get - not worth to pass to client-side validation, as this can be obtained by the user using `useFormFields()`
                data: parentDocumentForm?.getData ? parentDocumentForm.getData() : data,
                event: 'submit',
                operation,
                path: pathSegments,
                preferences: {} as any,
                req: {
                  payload: {
                    config,
                  },
                  t,
                  user,
                } as unknown as PayloadRequest,
                siblingData: contextRef.current.getSiblingData(path),
              })

              if (typeof validationResult === 'string') {
                validatedField.errorMessage = validationResult
                validatedField.valid = false
              } else {
                validatedField.valid = true
                validatedField.errorMessage = undefined
              }
            }

            if (validatedField.valid === false) {
              isValid = false
            }
          }

          validatedFieldState[path] = validatedField
        },
      )

      await Promise.all(validationPromises)

      if (!isCurrent()) {
        return false
      }

      if (!dequal(contextRef.current.fields, validatedFieldState)) {
        dispatchFieldsWithoutIncrementingFormSequence({
          type: 'REPLACE_STATE',
          state: validatedFieldState,
        })
      }

      setIsValid(isValid)

      return isValid
    },
    [contextRef, dispatchFieldsWithoutIncrementingFormSequence],
  )

  const validateForm = useCallback<UseFormStateResult['validateForm']>(
    async ({ isCurrent = () => true, isLocalSubmission = false, skipValidation = false } = {}) => {
      let didRefreshFormState = false
      let isValid = true

      if (!skipValidation && isLocalSubmission) {
        const fields = await refreshFormState({ type: 'validate', isCurrent })

        didRefreshFormState = Boolean(fields)
        isValid = !fields || Object.values(fields).every((field) => field.valid !== false)
      }

      if (!skipValidation && isValid && !latestRef.current.props.disableValidationOnSubmit) {
        isValid = await validateFields({ isCurrent })
      }

      const fields = contextRef.current.fields ?? {}
      const data = getDataFromFormState(fields, true)

      if (isCurrent()) {
        setIsValid(isValid)
      }

      return { data, didRefreshFormState, fields, isValid }
    },
    [contextRef, refreshFormState, validateFields],
  )

  const resetFormState = useCallback<UseFormStateResult['resetFormState']>(
    async (data) => {
      latestRef.current.onReset()
      abortAndIgnore(abortControllerRef.current)
      abortAndIgnore(resetAbortControllerRef.current)
      await refreshFormState({ type: 'reset', data })
    },
    [refreshFormState],
  )

  // Digit: dormant rows (./dormantRows.ts, forms/fieldSchemasToFormState/dormantRows.ts). The server builds the
  // rows from the form's data exactly as on opening the document; a row whose entries changed meanwhile (a save's
  // answer) or that moved is asked for again.
  const wakingRef = useRef(new Map<string, Promise<boolean>>())
  // A row asked for again goes through the same request (a ref, as the callback cannot name itself).
  const requestWakeRef = useRef<
    ((path: string, rowIDs: string[], attempt: number) => Promise<boolean>) | null
  >(null)

  const requestWake = useCallback(
    async (path: string, rowIDs: string[], attempt: number): Promise<boolean> => {
      const { document, getFormState, operation, props } = latestRef.current
      const fields = contextRef.current.fields ?? {}
      const rows = fields[path]?.rows ?? []
      const rowIndexes = rowIDs
        .map((rowID) => rows.findIndex((row) => row.id === rowID))
        .filter((index) => index > -1 && rows[index].dormant === true)

      if (rowIndexes.length === 0) {
        return true
      }

      const sequence = formSequenceRef.current
      const before = new Map(
        rowIndexes.map((index) => [index, rowEntries(fields, `${path}.${index}.`)]),
      )

      const response = await getFormState({
        id: document.id,
        collectionSlug: document.collectionSlug,
        data: getDataFromFormState(fields, true),
        docPermissions: document.docPermissions,
        docPreferences: await document.getDocPreferences?.(),
        globalSlug: document.globalSlug,
        operation,
        readOnly: props.readOnly,
        renderAllFields: true,
        schemaPath: document.collectionSlug || document.globalSlug,
        skipValidation: !contextRef.current.submitted,
        wakeRows: rowIndexes.map((index) => `${path}.${index}`),
      })

      if (!response?.state) {
        return false
      }

      const again: string[] = []

      for (const index of rowIndexes) {
        const rowID = rows[index].id
        const now = contextRef.current.fields ?? {}
        const prefix = `${path}.${index}.`

        if (
          now[path]?.rows?.[index]?.id !== rowID ||
          now[path].rows[index].dormant !== true ||
          !sameEntries(before.get(index), rowEntries(now, prefix))
        ) {
          if (now[path]?.rows?.some((row) => row.id === rowID && row.dormant === true)) {
            again.push(rowID)
          }
          continue
        }

        dispatchFieldsWithoutIncrementingFormSequence({
          type: 'WAKE_ROW',
          path,
          rowIndex: index,
          state: Object.fromEntries(
            Object.entries(response.state).filter(([key]) => key.startsWith(prefix)),
          ),
        })
      }

      // Errors of a failed save stay on the fields that now have their components.
      if (submissionErrorsRef.current?.isCurrent()) {
        dispatchFieldsWithoutIncrementingFormSequence({
          type: 'ADD_SERVER_ERRORS',
          errors: Object.entries(submissionErrorsRef.current.fields).flatMap(
            ([errorPath, field]) =>
              field.valid === false && errorPath.startsWith(`${path}.`)
                ? [
                    {
                      message:
                        field.errorMessage || latestRef.current.t('error:correctInvalidFields'),
                      path: errorPath,
                    },
                  ]
                : [],
          ),
        })
      }

      // The rows' conditions read the data as it was when they were asked for.
      if (formSequenceRef.current !== sequence) {
        queueFormStateRefresh({ force: true })
      }

      if (again.length > 0) {
        return attempt < 3 ? (requestWakeRef.current?.(path, again, attempt + 1) ?? false) : false
      }

      return true
    },
    [contextRef, dispatchFieldsWithoutIncrementingFormSequence, queueFormStateRefresh],
  )

  const wakeRows = useCallback(
    (path: string, rowIndexes: number[]): Promise<boolean> => {
      if (!latestRef.current.props.isDocumentForm) {
        return Promise.resolve(false)
      }

      const rows = contextRef.current.fields?.[path]?.rows ?? []
      const waiting: Promise<boolean>[] = []
      const rowIDs: string[] = []

      for (const index of rowIndexes) {
        const row = rows[index]
        if (row?.dormant !== true) {
          continue
        }
        const key = `${path}\u0000${row.id}`
        const pending = wakingRef.current.get(key)
        if (pending !== undefined) {
          waiting.push(pending)
        } else {
          rowIDs.push(row.id)
        }
      }

      if (rowIDs.length > 0) {
        const request = requestWake(path, rowIDs, 0)
          .catch((err) => {
            console.error('Error building rows', err) // eslint-disable-line no-console
            return false
          })
          .finally(() => {
            for (const rowID of rowIDs) {
              wakingRef.current.delete(`${path}\u0000${rowID}`)
            }
          })

        for (const rowID of rowIDs) {
          wakingRef.current.set(`${path}\u0000${rowID}`, request)
        }

        waiting.push(request)
      }

      return Promise.all(waiting).then((results) => results.every(Boolean))
    },
    [contextRef, requestWake],
  )

  requestWakeRef.current = requestWake
  wakeRowsRef.current = wakeRows

  /** Wakes the dormant rows holding any of `fieldPaths` (errors of a save land on their fields). */
  const wakeRowsAt = useCallback(
    (fieldPaths: string[]): Promise<boolean> =>
      Promise.all(
        [...dormantRowsAt(contextRef.current.fields ?? {}, fieldPaths)].map(([path, rowIndexes]) =>
          wakeRows(path, rowIndexes),
        ),
      ).then((results) => results.every(Boolean)),
    [contextRef, wakeRows],
  )

  contextRef.current.wakeRows = wakeRows
  contextRef.current.wakeRowsAt = wakeRowsAt

  const previousSelectRef = useRef<FormProps['select']>(undefined)

  useEffect(() => {
    if (!dequal(previousSelectRef.current, props.select)) {
      previousSelectRef.current = props.select
      abortAndIgnore(abortControllerRef.current)
      abortControllerRef.current = null
      setIsInitializing(true)
      queueFormStateRefresh({ force: true })
    }
  }, [props.select, queueFormStateRefresh])

  contextRef.current.validateForm = validateFields

  return useMemo(
    () => ({
      dispatchFields,
      dispatchFieldsWithoutIncrementingFormSequence,
      formState,
      getFormSequence,
      isInitializing: props.isInitializing || isInitializing,
      isModified,
      isValid,
      prevFormStateRef,
      queueFormStateRefresh,
      queueTask,
      refreshFormState,
      resetFormState,
      resetQueue,
      setIsValid,
      setModified,
      setModifiedWithoutTracking,
      submissionErrorsRef,
      validateForm,
    }),
    [
      dispatchFields,
      dispatchFieldsWithoutIncrementingFormSequence,
      getFormSequence,
      queueTask,
      resetQueue,
      setModifiedWithoutTracking,
      submissionErrorsRef,
      formState,
      prevFormStateRef,
      refreshFormState,
      isInitializing,
      props.isInitializing,
      isValid,
      isModified,
      queueFormStateRefresh,
      resetFormState,
      setIsValid,
      setModified,
      validateForm,
    ],
  )
}
