import type { SerializedLexicalNode } from 'lexical'
import type {
  ClientComponentProps,
  FieldPaths,
  RichTextFieldClient,
  RichTextField as RichTextFieldType,
  ServerComponentProps,
} from 'payload'

import { getTranslation } from '@payloadcms/translations'
import { RenderServerComponent } from '@payloadcms/ui/elements/RenderServerComponent'
import { renderField } from '@payloadcms/ui/forms/renderField'
import { getFromImportMap } from 'payload/shared'
import React from 'react'

import type { SanitizedServerEditorConfig } from '../lexical/config/types.js'
import type {
  LexicalEditorArgs,
  LexicalEditorViewMap,
  LexicalFieldAdminClientProps,
  LexicalRichTextFieldProps,
} from '../types/index.js'

// eslint-disable-next-line payload/no-imports-from-exports-dir
import { RichTextField } from '../exports/client/index.js'
import { buildInitialState } from '../utilities/buildInitialState.js'
import { initLexicalFeatures } from '../utilities/initLexicalFeatures.js'

type AdminFromArgs = LexicalEditorArgs['admin']

const buildClientAdmin = (
  adminFromArgs: AdminFromArgs,
  i18n: Parameters<typeof getTranslation>[1],
): LexicalFieldAdminClientProps => {
  const placeholderFromArgs = adminFromArgs?.placeholder
  const placeholder = placeholderFromArgs ? getTranslation(placeholderFromArgs, i18n) : undefined
  const admin: LexicalFieldAdminClientProps = {}
  if (placeholder) {
    admin.placeholder = placeholder
  }
  if (adminFromArgs?.hideGutter) {
    admin.hideGutter = true
  }
  if (adminFromArgs?.hideInsertParagraphAtEnd) {
    admin.hideInsertParagraphAtEnd = true
  }
  if (adminFromArgs?.hideAddBlockButton) {
    admin.hideAddBlockButton = true
  }
  if (adminFromArgs?.hideDraggableBlockElement) {
    admin.hideDraggableBlockElement = true
  }
  return admin
}

// Digit: every rich text field of one editor gets the same `admin` object in one language, built once
// (cached by the editor's admin config and the language of the panel). React Flight sends an object it
// has already sent as a short reference, so a page with hundreds of rich text fields carries it once
// instead of once per field. Frozen: it is shared, nobody may change it.
const clientAdminCache = new WeakMap<
  object,
  Map<string | undefined, LexicalFieldAdminClientProps>
>()

const clientAdmin = (
  adminFromArgs: AdminFromArgs,
  i18n: Parameters<typeof getTranslation>[1],
): LexicalFieldAdminClientProps => {
  if (!adminFromArgs || typeof adminFromArgs !== 'object') {
    return buildClientAdmin(adminFromArgs, i18n)
  }
  let byLanguage = clientAdminCache.get(adminFromArgs)
  if (!byLanguage) {
    byLanguage = new Map()
    clientAdminCache.set(adminFromArgs, byLanguage)
  }
  const language = i18n?.language
  let admin = byLanguage.get(language)
  if (!admin) {
    admin = Object.freeze(buildClientAdmin(adminFromArgs, i18n))
    byLanguage.set(language, admin)
  }
  return admin
}

export const RscEntryLexicalField: React.FC<
  {
    sanitizedEditorConfig: SanitizedServerEditorConfig
  } & ClientComponentProps &
    Pick<FieldPaths, 'path'> &
    Pick<LexicalEditorArgs, 'admin' | 'views'> &
    ServerComponentProps
> = async (args) => {
  const field: RichTextFieldType = args.field as RichTextFieldType
  const path = args.path ?? (args.clientField as RichTextFieldClient).name
  const schemaPath = args.schemaPath ?? path

  const disabled = args?.readOnly || field?.admin?.readOnly

  if (!(args?.clientField as RichTextFieldClient)?.name) {
    throw new Error('Initialized lexical RSC field without a field name')
  }

  const { clientFeatures, featureClientImportMap, featureClientSchemaMap } = initLexicalFeatures({
    clientFieldSchemaMap: args.clientFieldSchemaMap,
    fieldSchemaMap: args.fieldSchemaMap,
    i18n: args.i18n,
    path,
    payload: args.payload,
    sanitizedEditorConfig: args.sanitizedEditorConfig,
    schemaPath,
  })

  let initialLexicalFormState = {}
  if (args.siblingData?.[field.name]?.root?.children?.length) {
    initialLexicalFormState = await buildInitialState({
      context: {
        id: args.id,
        clientFieldSchemaMap: args.clientFieldSchemaMap,
        collectionSlug: args.collectionSlug,
        disabled,
        documentData: args.data,
        field,
        fieldSchemaMap: args.fieldSchemaMap,
        lexicalFieldSchemaPath: schemaPath,
        operation: args.operation,
        permissions: args.permissions,
        preferences: args.preferences,
        renderComponent: args.renderComponent || RenderServerComponent,
        renderFieldFn: renderField,
        req: args.req,
      },
      nodeData: args.siblingData?.[field.name]?.root?.children as SerializedLexicalNode[],
    })
  }

  const admin = clientAdmin(args.admin, args.i18n)

  const props: LexicalRichTextFieldProps = {
    clientFeatures,
    featureClientSchemaMap, // TODO: Does client need this? Why cant this just live in the server
    field: args.clientField as RichTextFieldClient,
    forceRender: args.forceRender,
    initialLexicalFormState,
    lexicalEditorConfig: args.sanitizedEditorConfig.lexical,
    path,
    permissions: args.permissions,
    readOnly: args.readOnly,
    renderedBlocks: args.renderedBlocks,
    schemaPath,
  }
  if (args?.views) {
    const viewMap = getFromImportMap<LexicalEditorViewMap>({
      importMap: args.payload.importMap,
      PayloadComponent: args.views,
      schemaPath: 'lexical-viewMap',
      silent: true,
    })
    if (viewMap) {
      props.views = viewMap
    }
  }

  if (Object.keys(admin).length) {
    props.admin = admin
  }
  if (Object.keys(featureClientImportMap).length) {
    props.featureClientImportMap = featureClientImportMap
  }

  for (const key in props) {
    if (props[key as keyof LexicalRichTextFieldProps] === undefined) {
      delete props[key as keyof LexicalRichTextFieldProps]
    }
  }

  return <RichTextField {...props} />
}
