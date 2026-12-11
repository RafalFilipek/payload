import type { PaginateOptions } from 'mongoose'
import type { Init, SanitizedCollectionConfig } from 'payload'

import mongoose from 'mongoose'
import paginate from 'mongoose-paginate-v2'
import {
  buildVersionCollectionFields,
  buildVersionCompoundIndexes,
  buildVersionGlobalFields,
} from 'payload'

import type { MongooseAdapter } from './index.js'
import type { CollectionModel, GlobalModel } from './types.js'

import { buildCollectionSchema } from './models/buildCollectionSchema.js'
import { buildGlobalModel } from './models/buildGlobalModel.js'
import { buildSchema } from './models/buildSchema.js'
import { createMongoSchemaBuildContext } from './models/schemaBuildContext.js'
import { getBuildQueryPlugin } from './queries/getBuildQueryPlugin.js'
import { addIndexWithinLimit } from './utilities/addIndexWithinLimit.js'
import { getDBName } from './utilities/getDBName.js'

export const init: Init = async function init(this: MongooseAdapter) {
  // Always create a scoped, **unopened** connection object
  // (no URI here; models compile per-connection and do not require an open socket)
  this.connection ??= mongoose.createConnection()

  if (this.afterCreateConnection) {
    await this.afterCreateConnection(this)
  }

  const schemaBuildContext = createMongoSchemaBuildContext({ connection: this.connection })

  try {
    this.payload.config.collections.forEach((collection: SanitizedCollectionConfig) => {
      const schemaOptions = this.collectionsSchemaOptions?.[collection.slug]

      const schema = buildCollectionSchema({
        collection,
        payload: this.payload,
        schemaBuildContext,
        schemaOptions,
      })
      if (collection.versions) {
        const versionModelName = getDBName({ config: collection, versions: true })

        const versionCollectionFields = buildVersionCollectionFields(
          this.payload.config,
          collection,
        )

        const versionSchema = buildSchema({
          buildSchemaOptions: {
            disableUnique: true,
            draftsEnabled: true,
            indexSortableFields: this.payload.config.indexSortableFields,
            options: {
              minimize: false,
              timestamps: false,
              ...schemaOptions,
            },
          },
          compoundIndexes: buildVersionCompoundIndexes({ indexes: collection.sanitizedIndexes }),
          configFields: versionCollectionFields,
          isVersion: true,
          payload: this.payload,
          schemaBuildContext,
          schemaPath: `collection:${collection.slug}`,
        })

        // Digit: every read of a document's versions filters on `parent` (and `latest`) and sorts by
        // `updatedAt` then `createdAt`, but the version collection had single-field indexes only, so
        // MongoDB read every version of the document and sorted them in memory to return one (the
        // latest version on every save, trimming to `maxPerDoc`, the versions list). The drafts list
        // reads only latest versions sorted by the collection's default sort (`-createdAt` without one,
        // as the adapter sorts): a partial index over latest versions serves it without reading and
        // sorting every latest version.
        //
        // MongoDB refuses a 65th index on a collection and Payload then does not start, so these are added
        // only while the collection has room for them, most useful first (`addIndexWithinLimit`).
        // The order of an index's keys is its meaning (equality first, then the sort), so these keys
        // stay in this order.
        // oxlint-disable-next-line perfectionist/sort-objects
        addIndexWithinLimit(versionSchema, { parent: 1, latest: 1, updatedAt: -1, createdAt: -1 })
        // oxlint-disable-next-line perfectionist/sort-objects
        addIndexWithinLimit(versionSchema, { parent: 1, updatedAt: -1, createdAt: -1 })
        if (collection.versions.drafts) {
          const defaultSort =
            typeof collection.defaultSort === 'string' && collection.defaultSort !== ''
              ? collection.defaultSort
              : '-createdAt'
          const descending = defaultSort.startsWith('-')
          addIndexWithinLimit(
            versionSchema,
            {
              [`version.${descending ? defaultSort.slice(1) : defaultSort}`]: descending ? -1 : 1,
              createdAt: -1,
            },
            { partialFilterExpression: { latest: true } },
          )
          // Digit: a collection with a trash counts its drafts list with `latest` and "not in the
          // trash" (`version.deletedAt` missing or null). With this index MongoDB counts from the
          // index alone instead of reading every latest version.
          if (collection.trash) {
            addIndexWithinLimit(versionSchema, { latest: 1, 'version.deletedAt': 1 })
          }
        }

        versionSchema.plugin<any, PaginateOptions>(paginate, { useEstimatedCount: true }).plugin(
          getBuildQueryPlugin({
            collectionSlug: collection.slug,
            versionsFields: buildVersionCollectionFields(this.payload.config, collection, true),
          }),
        )

        const versionCollectionName =
          this.autoPluralization === true && !collection.dbName ? undefined : versionModelName

        this.versions[collection.slug] = this.connection.model(
          versionModelName,
          versionSchema,
          versionCollectionName,
        ) as unknown as CollectionModel
      }

      const modelName = getDBName({ config: collection })
      const collectionName =
        this.autoPluralization === true && !collection.dbName ? undefined : modelName

      this.collections[collection.slug] = this.connection.model<any>(
        modelName,
        schema,
        collectionName,
      ) as CollectionModel
    })

    this.globals = buildGlobalModel({ adapter: this, schemaBuildContext }) as GlobalModel

    this.payload.config.globals.forEach((global) => {
      if (global.versions) {
        const versionModelName = getDBName({ config: global, versions: true })

        const versionGlobalFields = buildVersionGlobalFields(this.payload.config, global)

        const versionSchema = buildSchema({
          buildSchemaOptions: {
            disableUnique: true,
            draftsEnabled: true,
            indexSortableFields: this.payload.config.indexSortableFields,
            options: {
              minimize: false,
              timestamps: false,
            },
          },
          configFields: versionGlobalFields,
          isVersion: true,
          payload: this.payload,
          schemaBuildContext,
          schemaPath: `global:${global.slug}`,
        })

        versionSchema.plugin<any, PaginateOptions>(paginate, { useEstimatedCount: true }).plugin(
          getBuildQueryPlugin({
            versionsFields: buildVersionGlobalFields(this.payload.config, global, true),
          }),
        )

        this.versions[global.slug] = this.connection.model<any>(
          versionModelName,
          versionSchema,
          versionModelName,
        ) as CollectionModel
      }
    })
  } finally {
    schemaBuildContext.clear()
  }
}
