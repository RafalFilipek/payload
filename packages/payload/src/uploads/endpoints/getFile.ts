import type { Stats } from 'fs'

import { fileTypeFromFile } from 'file-type'
import fsPromises from 'fs/promises'
import path from 'path'

import type { Collection, TypeWithID } from '../../collections/config/types.js'
import type { PayloadHandler } from '../../config/types.js'
import type { PayloadRequest } from '../../types/index.js'
import type { FileHandlerOperation } from '../types.js'

import { APIError } from '../../errors/APIError.js'
import { NotFound } from '../../errors/NotFound.js'
import { getRequestCollection } from '../../utilities/getRequestEntity.js'
import { headersWithCors } from '../../utilities/headersWithCors.js'
import { httpStatus } from '../../utilities/httpStatus.js'
import { checkFileAccess } from '../checkFileAccess.js'
import { streamFile } from '../fetchAPI-stream-file/index.js'
import { fileSelectionParams } from '../fileSelectionParams.js'
import { resolveHistoricalFile } from '../fileVersioning/resolveHistoricalFile.js'
import { getFileTypeFallback } from '../getFileTypeFallback.js'
import { getFileExtension, isXmlMimeType } from '../getFileTypeIdentity.js'
import { parseRangeHeader } from '../parseRangeHeader.js'
import { handleDynamicFileRequest } from '../transformers/handleDynamicFileRequest.js'
import { resolveUploadDocument } from '../transformers/resolveUploadDocument.js'
import { uploadContentSecurityPolicy } from '../uploadContentSecurityPolicy.js'

// Digit: a file asked for with the panel's cache tag (`?<updatedAt>`, `upload.cacheTags`, on by default)
// can be kept by the browser: the tag changes with every save of the document, so the address of a
// changed file changes too. Without a cache header the browser downloads every thumbnail again on
// every list view, and each download is an authenticated request with a database read.
const CACHE_TAGGED_FILE = 'private, max-age=31536000, immutable'

/** The request carries only the panel's cache tag: one query key that is a date, with no value. */
const isCacheTagRequest = (req: PayloadRequest): boolean => {
  const params = req.searchParams
  if (!params || params.size !== 1) {
    return false
  }
  const [[key, value]] = [...params] as [[string, string]]
  return value === '' && /^\d{4}-\d{2}-\d{2}T/.test(key) && !Number.isNaN(Date.parse(key))
}

export const getFileHandler: PayloadHandler = async (req) => {
  const response = await getFileResponse(req)
  if (response.status !== 200 || response.headers.has('Cache-Control') || !isCacheTagRequest(req)) {
    return response
  }
  const headers = new Headers(response.headers)
  headers.set('Cache-Control', CACHE_TAGGED_FILE)
  return new Response(response.body, {
    headers,
    status: response.status,
    statusText: response.statusText,
  })
}

const getFileResponse = async (req: PayloadRequest): Promise<Response> => {
  const collection = getRequestCollection(req)

  const filename = req.routeParams?.filename as string
  const prefix = req.searchParams?.get(fileSelectionParams.prefix) ?? undefined
  const isOriginal = req.searchParams?.get(fileSelectionParams.original) === 'true'

  if (!collection.config.upload) {
    throw new APIError(
      `This collection is not an upload collection: ${collection.config.slug}`,
      httpStatus.BAD_REQUEST,
    )
  }

  const versionID = req.searchParams?.get(fileSelectionParams.version)

  if (collection.config.versions && versionID) {
    const { document, isBuiltAtRequest } = await resolveHistoricalFile({
      collection,
      filename,
      isOriginal,
      prefix,
      req,
      versionID,
    })

    if (isBuiltAtRequest) {
      return handleDynamicFileRequest({
        collection,
        filename,
        historicalDocument: document,
        isOriginal,
        prefix,
        req,
      })
    }

    return retrieveFileResponse({
      collection,
      doc: document,
      filename,
      isOriginal,
      prefix,
      req,
    })
  }

  if (req.payload.config.upload.transformers.length > 0) {
    return handleDynamicFileRequest({ collection, filename, isOriginal, prefix, req })
  }

  const accessResult = (await checkFileAccess({
    collection,
    filename,
    prefix,
    req,
  }))!

  if (accessResult instanceof Response) {
    return accessResult
  }

  const current = collection.config.versions
    ? (accessResult ?? (await resolveUploadDocument({ collection, filename, prefix, req })))
    : undefined

  if (collection.config.versions && !current) {
    throw new NotFound(req.t)
  }

  return retrieveFileResponse({
    collection,
    doc: accessResult ?? current,
    filename,
    isOriginal,
    prefix,
    req,
  })
}

/**
 * Shared by the ordinary `read` endpoint and, via `operation: 'transform'`, by
 * `getSourceFileResponse` for internal source retrieval. `transform` ignores the
 * `Range` header and skips `modifyResponseHeaders`/CORS wrapping, since those are
 * applied once, later, to the transformer pipeline's final response.
 */
export async function retrieveFileResponse({
  collection,
  doc,
  filename,
  isOriginal,
  operation = 'read',
  prefix,
  req,
}: {
  collection: Collection
  doc?: TypeWithID
  filename: string
  isOriginal?: boolean
  operation?: FileHandlerOperation
  prefix?: string
  req: PayloadRequest
}): Promise<Response> {
  if (collection.config.upload && collection.config.upload.handlers?.length) {
    let customResponse: null | Response | void = null
    const headers = new Headers()

    for (const handler of collection.config.upload.handlers) {
      customResponse = await handler(req, {
        doc: doc!,
        headers,
        params: {
          collection: collection.config.slug,
          filename,
          isOriginal,
          operation,
          prefix,
        },
      })
      if (customResponse && customResponse instanceof Response) {
        break
      }
    }

    if (customResponse instanceof Response) {
      return customResponse
    }
  }

  // Local filesystem fallback — cloud storage handlers return a Response above
  // and have their own filename validation via sanitizeFilename.
  const fileDir = collection.config.upload?.staticDir || collection.config.slug
  const resolvedDir = path.resolve(fileDir)
  const filePath = path.resolve(resolvedDir, filename)

  if (!filePath.startsWith(resolvedDir + path.sep)) {
    throw new APIError('Invalid filename.', httpStatus.BAD_REQUEST)
  }

  let stats: Stats

  try {
    stats = await fsPromises.stat(filePath)
  } catch (err) {
    if ((err as { code?: string }).code === 'ENOENT') {
      req.payload.logger.error(
        `File ${filename} for collection ${collection.config.slug} is missing on the disk. Expected path: ${filePath}`,
      )

      // Omit going to the routeError handler by returning response instead of
      // throwing an error to cut down log noise. The response still matches what you get with APIError to not leak details to the user.
      return Response.json(
        {
          errors: [
            {
              message: 'Something went wrong.',
            },
          ],
        },
        {
          headers: headersWithCors({
            headers: new Headers(),
            req,
          }),
          status: 500,
        },
      )
    }

    throw err
  }

  const fileTypeResult = (await fileTypeFromFile(filePath)) || getFileTypeFallback(filePath)
  let mimeType = fileTypeResult.mime

  if (
    getFileExtension(filePath).toLowerCase() === 'svg' &&
    fileTypeResult.mime === 'application/xml'
  ) {
    mimeType = 'image/svg+xml'
  }

  const isTransformSource = operation === 'transform'

  // The client's Range header must never leak into an internal source retrieval —
  // a transformer needs the complete original bytes to decode.
  const rangeHeader = isTransformSource ? null : req.headers.get('range')
  const rangeResult = parseRangeHeader({
    fileSize: stats.size,
    rangeHeader,
  })

  if (rangeResult.type === 'invalid') {
    let headers = new Headers()
    headers.set('Content-Range', `bytes */${stats.size}`)
    headers = collection.config.upload?.modifyResponseHeaders
      ? collection.config.upload.modifyResponseHeaders({ headers }) || headers
      : headers

    return new Response(null, {
      headers: headersWithCors({
        headers,
        req,
      }),
      status: httpStatus.REQUESTED_RANGE_NOT_SATISFIABLE,
    })
  }

  let headers = new Headers()
  headers.set('Content-Type', mimeType)
  headers.set('Accept-Ranges', 'bytes')

  if (isXmlMimeType(mimeType)) {
    headers.set('Content-Security-Policy', uploadContentSecurityPolicy)
  }

  let data: ReadableStream
  let status: number
  const isPartial = rangeResult.type === 'partial'
  const range = rangeResult.range

  if (isPartial && range) {
    const contentLength = range.end - range.start + 1
    headers.set('Content-Length', String(contentLength))
    headers.set('Content-Range', `bytes ${range.start}-${range.end}/${stats.size}`)
    data = streamFile({ filePath, options: { end: range.end, start: range.start } })
    status = httpStatus.PARTIAL_CONTENT
  } else {
    headers.set('Content-Length', String(stats.size))
    data = streamFile({ filePath })
    status = httpStatus.OK
  }

  if (isTransformSource) {
    return new Response(data, { headers, status })
  }

  headers = collection.config.upload?.modifyResponseHeaders
    ? collection.config.upload.modifyResponseHeaders({ headers }) || headers
    : headers

  return new Response(data, {
    headers: headersWithCors({
      headers,
      req,
    }),
    status,
  })
}
