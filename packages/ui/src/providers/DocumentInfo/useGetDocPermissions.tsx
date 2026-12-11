import type { Data, SanitizedDocumentPermissions, SanitizedPermissions } from 'payload'

import { formatAdminURL } from 'payload/shared'
import * as qs from 'qs-esm'
import React from 'react'

import { hasSavePermission as getHasSavePermission } from '../../utilities/hasSavePermission.js'
import { isEditing as getIsEditing } from '../../utilities/isEditing.js'

export type GetDocPermissions = (
  data?: Data,
  isCurrentRequest?: () => boolean,
) => Promise<SanitizedDocumentPermissions | undefined>

export const useGetDocPermissions = ({
  id,
  api,
  collectionSlug,
  globalSlug,
  i18n,
  locale,
  permissions,
  setDocPermissions,
  setHasPublishPermission,
  setHasSavePermission,
}: {
  api: string
  collectionSlug: string
  globalSlug: string
  i18n: any
  id: string
  locale: string
  permissions: SanitizedPermissions
  setDocPermissions: React.Dispatch<React.SetStateAction<SanitizedDocumentPermissions>>
  setHasPublishPermission: React.Dispatch<React.SetStateAction<boolean>>
  setHasSavePermission: React.Dispatch<React.SetStateAction<boolean>>
}): GetDocPermissions =>
  React.useCallback(
    async (data: Data, isCurrentRequest?: () => boolean) => {
      const params = {
        locale: locale || undefined,
      }

      const idToUse = data?.id || id
      const newIsEditing = getIsEditing({ id: idToUse, collectionSlug, globalSlug })

      if (newIsEditing) {
        const docAccessPath: `/${string}` = collectionSlug
          ? `/${collectionSlug}/access/${idToUse}`
          : globalSlug
            ? `/globals/${globalSlug}/access`
            : null

        if (docAccessPath) {
          // Digit: one request answers both the rights and "may publish" (`publishPermission`, our patch of
          // payload's access endpoint), instead of sending the whole document twice and working out the
          // full rights a second time only to read `.update`.
          const res = await fetch(
            formatAdminURL({
              apiRoute: api,
              path: `${docAccessPath}${qs.stringify(
                { ...params, publishPermission: 'true' },
                { addQueryPrefix: true },
              )}`,
            }),
            {
              body: JSON.stringify({
                ...(data?.doc || data || {}),
                _status: 'draft',
              }),
              credentials: 'include',
              headers: {
                'Accept-Language': i18n.language,
                'Content-Type': 'application/json',
              },
              method: 'post',
            },
          )

          const { hasPublishPermission: canPublish, ...json } = (await res.json()) as {
            hasPublishPermission?: boolean
          } & SanitizedDocumentPermissions

          if (isCurrentRequest?.() === false) {
            return
          }

          setDocPermissions(json)

          setHasSavePermission(
            getHasSavePermission({
              collectionSlug,
              docPermissions: json,
              globalSlug,
              isEditing: newIsEditing,
            }),
          )

          setHasPublishPermission(Boolean(canPublish))

          return json
        }
      } else {
        // when creating new documents, there is no permissions saved for this document yet
        // use the generic entity permissions instead
        const newDocPermissions = collectionSlug
          ? permissions?.collections?.[collectionSlug]
          : permissions?.globals?.[globalSlug]

        if (isCurrentRequest?.() === false) {
          return
        }

        setDocPermissions(newDocPermissions)

        setHasSavePermission(
          getHasSavePermission({
            collectionSlug,
            docPermissions: newDocPermissions,
            globalSlug,
            isEditing: newIsEditing,
          }),
        )

        return newDocPermissions
      }
    },
    [
      locale,
      id,
      collectionSlug,
      globalSlug,
      api,
      i18n.language,
      setDocPermissions,
      setHasSavePermission,
      setHasPublishPermission,
      permissions?.collections,
      permissions?.globals,
    ],
  )
