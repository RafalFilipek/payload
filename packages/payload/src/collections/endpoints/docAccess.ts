import type { PayloadHandler } from '../../config/types.js'
import type { WhereQueryCache } from '../../utilities/getEntityPermissions/getEntityPermissions.js'

import { getRequestCollectionWithID } from '../../utilities/getRequestEntity.js'
import { headersWithCors } from '../../utilities/headersWithCors.js'
import { httpStatus } from '../../utilities/httpStatus.js'
import { docAccessOperation } from '../operations/docAccess.js'

export const docAccessHandler: PayloadHandler = async (req) => {
  const { id, collection } = getRequestCollectionWithID(req, { optionalID: true })

  // Digit: the panel asks, after every save, for the document's rights and for "may publish" (the
  // same data with `_status: 'published'`). It sent the whole document twice and the second request
  // worked out the full rights again to read `.update`. With `?publishPermission=true` one request
  // answers both: the full rights, plus `hasPublishPermission` from the update rule alone, sharing the
  // existence query of a rule that returned a `where`.
  const whereQueryCache: WhereQueryCache = []

  const result: { hasPublishPermission?: boolean } & Awaited<
    ReturnType<typeof docAccessOperation>
  > = await docAccessOperation({
    id,
    collection,
    data: req.data,
    req,
    whereQueryCache,
  })

  if (req.searchParams?.get('publishPermission') === 'true') {
    const publish = await docAccessOperation({
      id,
      collection,
      data: { ...req.data, _status: 'published' },
      operations: ['update'],
      req,
      topLevelOnly: true,
      whereQueryCache,
    })
    result.hasPublishPermission = Boolean(publish.update)
  }

  return Response.json(result, {
    headers: headersWithCors({
      headers: new Headers(),
      req,
    }),
    status: httpStatus.OK,
  })
}
