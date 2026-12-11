import type {
  Data,
  Field,
  FlattenedBlock,
  PayloadRequest,
  SelectMode,
  SelectType,
  TabAsField,
  User,
} from 'payload'

import { getBlockSelect, stripUnselectedFields } from 'payload'
import { deepCopyObjectSimple, fieldAffectsData, tabHasName } from 'payload/shared'

import { defaultValuePromise } from './promise.js'

type Args<T> = {
  data: T
  fields: (Field | TabAsField)[]
  id?: number | string
  locale: string | undefined
  req: PayloadRequest
  select?: SelectType
  selectMode?: SelectMode
  siblingData: Data
  user: User
}

// Digit: default values are filled by one synchronous walk. The walk used to be asynchronous all the
// way down (a promise per field and `Promise.all` per level) and runs on every form-state request,
// also on every pause in typing, where nearly every value is already there. Only a field whose
// default is a function and whose value is missing still goes through the asynchronous
// `defaultValuePromise` (it awaits the function, then its own subfields), so the order of a default
// before its subfields stays as it was.
export const iterateFields = async <T>(args: Args<T>): Promise<void> => {
  const pending: Promise<void>[] = []
  walkFields(args, pending)
  await Promise.all(pending)
}

const walkFields = <T>(args: Args<T>, pending: Promise<void>[]): void => {
  for (const field of args.fields) {
    walkField({ ...args, field }, pending)
  }
}

const walkField = <T>(
  args: { field: Field | TabAsField } & Args<T>,
  pending: Promise<void>[],
): void => {
  const { field, select, selectMode, siblingData } = args

  if (
    fieldAffectsData(field) &&
    typeof siblingData[field.name] === 'undefined' &&
    typeof field.defaultValue === 'function'
  ) {
    pending.push(defaultValuePromise(args))
    return
  }

  const shouldContinue = stripUnselectedFields({
    field,
    select,
    selectMode,
    siblingDoc: siblingData,
  })

  if (!shouldContinue) {
    return
  }

  if (
    fieldAffectsData(field) &&
    typeof siblingData[field.name] === 'undefined' &&
    typeof field.defaultValue !== 'undefined'
  ) {
    // As getDefaultValue does for a value that is not a function.
    siblingData[field.name] =
      typeof field.defaultValue === 'object'
        ? deepCopyObjectSimple(field.defaultValue)
        : field.defaultValue
  }

  const sub = (
    fields: (Field | TabAsField)[],
    subSiblingData: Data,
    subSelect: SelectType | undefined,
    subSelectMode: SelectMode | undefined = selectMode,
  ) =>
    walkFields(
      {
        ...args,
        fields,
        select: subSelect,
        selectMode: subSelectMode,
        siblingData: subSiblingData,
      },
      pending,
    )

  switch (field.type) {
    case 'array': {
      const rows = siblingData[field.name]
      if (Array.isArray(rows)) {
        const arraySelect = select?.[field.name]
        for (const row of rows) {
          sub(field.fields, row, typeof arraySelect === 'object' ? arraySelect : undefined)
        }
      }
      break
    }
    case 'blocks': {
      const rows = siblingData[field.name]
      if (Array.isArray(rows)) {
        for (const row of rows) {
          const blockTypeToMatch: string = row.blockType
          const block =
            args.req.payload.blocks[blockTypeToMatch] ??
            (field.blocks.find(
              (blockType) => typeof blockType !== 'string' && blockType.slug === blockTypeToMatch,
            ) as FlattenedBlock | undefined)
          const { blockSelect, blockSelectMode } = getBlockSelect({
            block,
            select: select?.[field.name],
            selectMode,
          })
          if (block) {
            row.blockType = blockTypeToMatch
            sub(
              block.fields,
              row,
              typeof blockSelect === 'object' ? blockSelect : undefined,
              blockSelectMode,
            )
          }
        }
      }
      break
    }
    case 'collapsible':
    case 'row': {
      sub(field.fields, siblingData, select)
      break
    }
    case 'group': {
      if (fieldAffectsData(field)) {
        if (typeof siblingData[field.name] !== 'object') {
          siblingData[field.name] = {}
        }
        const groupSelect = select?.[field.name]
        sub(
          field.fields,
          siblingData[field.name],
          typeof groupSelect === 'object' ? groupSelect : undefined,
        )
      } else {
        sub(field.fields, siblingData, select)
      }
      break
    }
    case 'tab': {
      if (tabHasName(field)) {
        if (typeof siblingData[field.name] !== 'object') {
          siblingData[field.name] = {}
        }
        const tabSelect = select?.[field.name]
        sub(
          field.fields,
          siblingData[field.name],
          typeof tabSelect === 'object' ? tabSelect : undefined,
        )
      } else {
        sub(field.fields, siblingData, select)
      }
      break
    }
    case 'tabs': {
      sub(
        field.tabs.map((tab) => ({ ...tab, type: 'tab' }) as TabAsField),
        siblingData,
        select,
      )
      break
    }
    default: {
      break
    }
  }
}
