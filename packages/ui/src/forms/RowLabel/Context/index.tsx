'use client'

import type { FormState } from 'payload'

import { getDataByPath, getSiblingDataFromFormState } from 'payload/shared'
import React, { useMemo, useRef } from 'react'

import { useFormFields } from '../../Form/context.js'

type RowLabelType<T = unknown> = {
  readonly data: T
  readonly path: string
  readonly rowNumber?: number
}

const RowLabel = React.createContext<RowLabelType>({
  data: {},
  path: '',
  rowNumber: undefined,
})

type Props<T> = {
  readonly children: React.ReactNode
} & Omit<RowLabelType<T>, 'data'>

/**
 * Digit: the prefix of the form fields a row label can read: the row's own fields for an array or
 * blocks row (`layout.3.`), the siblings for a collapsible (`layout.3.` for `layout.3.group`), the same
 * rule as getSiblingDataFromFormState. Undefined for a top-level path: then the whole form.
 */
const rowFieldsPrefix = (path: string): string | undefined => {
  const lastDot = path.lastIndexOf('.')
  if (lastDot === -1) {
    return undefined
  }
  return Number.isNaN(Number(path.slice(lastDot + 1))) ? path.slice(0, lastDot + 1) : `${path}.`
}

/**
 * Digit: the row's slice of the form fields, the same object while none of its fields changed. Before,
 * every row label turned the WHOLE form into data on every change of any field (rows x fields per
 * keystroke: ~70 ms per key on a page with 20 rows and 3,000 fields), and re-rendered its label.
 */
const useRowFields = (path: string): FormState => {
  const previous = useRef<FormState | undefined>(undefined)
  return useFormFields(([fields]) => {
    const prefix = rowFieldsPrefix(path)
    if (prefix === undefined) {
      return fields
    }
    const last = previous.current
    const slice: FormState = {}
    let count = 0
    let same = last !== undefined
    for (const key in fields) {
      if (key === path || key.startsWith(prefix)) {
        slice[key] = fields[key]
        count++
        if (same && last![key] !== fields[key]) {
          same = false
        }
      }
    }
    if (same && Object.keys(last!).length === count) {
      return last!
    }
    previous.current = slice
    return slice
  })
}

export const RowLabelProvider: React.FC<Props<unknown>> = ({ children, path, rowNumber }) => {
  const fields = useRowFields(path)
  const data = useMemo(
    () => getDataByPath(fields, path) || getSiblingDataFromFormState(fields, path),
    [fields, path],
  )

  const contextValue = useMemo(() => ({ data, path, rowNumber }), [data, path, rowNumber])

  return <RowLabel value={contextValue}>{children}</RowLabel>
}

export const useRowLabel = <T,>() => {
  return React.use(RowLabel) as RowLabelType<T>
}
