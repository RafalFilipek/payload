import type { ClientTab } from '../admin/types.js'
import type { ClientField, Field, Tab, TabAsFieldClient } from './config/types.js'

type Args = {
  field: ClientField | ClientTab | Field | Tab | TabAsFieldClient
  index: number
  parentIndexPath: string
  /**
   * Needed to generate data paths. Omit if you only need schema paths, e.g. within field schema maps.
   */
  parentPath?: string
  parentSchemaPath: string
}

type FieldPaths = {
  /**
   * A string of '-' separated indexes representing where
   * to find this field in a given field schema array.
   * It will always be complete and accurate.
   */
  indexPath: string
  /**
   * Path for this field relative to its position in the data.
   */
  path: string
  /**
   * Path for this field relative to its position in the schema.
   */
  schemaPath: string
}

const lastSegmentIsUnnamed = (path: string): boolean =>
  path.startsWith('_index-', path.lastIndexOf('.') + 1)

export function getFieldPaths({
  field,
  index,
  parentIndexPath,
  parentPath = '',
  parentSchemaPath,
}: Args): FieldPaths {
  // Digit: the last segment is checked in place instead of splitting the whole path for every field.
  const parentPathIsUnnamed = parentPath !== '' && lastSegmentIsUnnamed(parentPath)

  const parentPathToUse = parentPathIsUnnamed
    ? parentPath.slice(0, Math.max(parentPath.lastIndexOf('.'), 0))
    : parentPath

  if ('name' in field) {
    return {
      indexPath: '',
      path: `${parentPathToUse ? parentPathToUse + '.' : ''}${field.name}`,
      schemaPath: `${parentSchemaPath ? parentSchemaPath + '.' : ''}${field.name}`,
    }
  }

  const indexSuffix = `_index-${`${parentIndexPath ? parentIndexPath + '-' : ''}${index}`}`

  const parentSchemaPathIsUnnamed =
    Boolean(parentSchemaPath) && lastSegmentIsUnnamed(parentSchemaPath)

  return {
    indexPath: `${parentIndexPath ? parentIndexPath + '-' : ''}${index}`,
    path: `${parentPathToUse ? parentPathToUse + '.' : ''}${indexSuffix}`,
    schemaPath: parentSchemaPathIsUnnamed
      ? `${parentSchemaPath}-${index}`
      : `${parentSchemaPath ? parentSchemaPath + '.' : ''}${indexSuffix}`,
  }
}
