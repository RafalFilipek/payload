import type { SelectType, TypeWithVersion } from 'payload'

// Kiji: what the version screens show of a version (its date, status, autosave mark, locale and
// author) without its content. Payload read whole versions for the list of versions and for the
// comparison options and sent them to the browser, so a long page made the list megabytes heavy.

/** The `select` of a version read only for its label, date and author. */
export const VERSION_SUMMARY_SELECT: SelectType = {
  autosave: true,
  createdAt: true,
  publishedLocale: true,
  updatedAt: true,
  version: {
    _status: true,
    updatedAt: true,
    updatedBy: true,
  },
}

/** The fields of a version that VersionPillLabel reads (getVersionLabel and the date). */
export const versionSummary = (version: TypeWithVersion<any>): TypeWithVersion<any> =>
  ({
    id: version.id,
    createdAt: version.createdAt,
    publishedLocale: version.publishedLocale,
    updatedAt: version.updatedAt,
    version: {
      _status: version.version?._status,
    },
  }) as TypeWithVersion<any>
