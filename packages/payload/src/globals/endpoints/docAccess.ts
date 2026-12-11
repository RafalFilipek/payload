import type { PayloadHandler } from '../../config/types.js'
import type { WhereQueryCache } from '../../utilities/getEntityPermissions/getEntityPermissions.js'

import { getRequestGlobal } from '../../utilities/getRequestEntity.js'
import { headersWithCors } from '../../utilities/headersWithCors.js'
import { httpStatus } from '../../utilities/httpStatus.js'
import { docAccessOperation } from '../operations/docAccess.js'

export const docAccessHandler: PayloadHandler = async (req) => {
  const globalConfig = getRequestGlobal(req)
  // Digit: as in collections/endpoints/docAccess.ts, `?publishPermission=true` answers "may publish"
  // in the same request.
  const whereQueryCache: WhereQueryCache = []

  const result: { hasPublishPermission?: boolean } & Awaited<
    ReturnType<typeof docAccessOperation>
  > = await docAccessOperation({
    data: req.data,
    globalConfig,
    req,
    whereQueryCache,
  })

  if (req.searchParams?.get('publishPermission') === 'true') {
    const publish = await docAccessOperation({
      data: { ...req.data, _status: 'published' },
      globalConfig,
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
