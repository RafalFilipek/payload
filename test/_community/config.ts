import { lexicalEditor } from '@payloadcms/richtext-lexical'
import { fileURLToPath } from 'node:url'
import path from 'path'

import { mediaSharpTransformer } from '../__helpers/shared/mediaSharpTransformer.js'
import { buildConfigWithDefaults } from '../buildConfigWithDefaults.js'
import { devUser, regularUser } from '../credentials.js'
import { MediaCollection, mediaSlug } from './collections/Media/index.js'
import { PagesCollection, pagesSlug } from './collections/Pages/index.js'
import { PostsCollection, postsSlug } from './collections/Posts/index.js'
import { UsersCollection } from './collections/Users/index.js'
import { MenuGlobal } from './globals/Menu/index.js'

const filename = fileURLToPath(import.meta.url)
const dirname = path.dirname(filename)

export default buildConfigWithDefaults({
  suite: '_community',
  config: {
    // ...extend config here
    admin: {
      user: UsersCollection.slug,
      importMap: {
        baseDir: path.resolve(dirname),
      },
    },
    collections: [UsersCollection, PagesCollection, PostsCollection, MediaCollection],
    editor: lexicalEditor({}),
    globals: [
      // ...add more globals here
      MenuGlobal,
    ],
    typescript: {
      outputFile: path.resolve(dirname, 'payload-types.ts'),
    },
    upload: {
      transformers: [mediaSharpTransformer({ mediaSlug })],
    },
  },
  seed: async (payload) => {
    await payload.create({
      collection: 'users',
      data: {
        email: devUser.email,
        password: devUser.password,
        role: 'admin',
      },
      overrideAccess: true,
    })

    // Read-only user: log in as user@payloadcms.com / test2 and open the page under Pages.
    await payload.create({
      collection: 'users',
      data: {
        email: regularUser.email,
        password: regularUser.password,
        role: 'viewer',
      },
      overrideAccess: true,
    })

    await payload.create({
      collection: pagesSlug,
      data: {
        title: 'example page',
        layout: [
          {
            blockType: 'section-0',
            title: 'Hero',
            content: [{ blockType: 'shared-0', title: 'Text' }],
          },
          {
            blockType: 'section-1',
            title: 'Features',
            content: [{ blockType: 'shared-1', title: 'Item' }],
          },
          {
            blockType: 'section-2',
            title: 'Footer',
            aside: [{ blockType: 'shared-2', title: 'Note' }],
          },
        ],
      },
      overrideAccess: true,
    })

    await payload.create({
      collection: postsSlug,
      data: {
        title: 'example post',
      },
      overrideAccess: true,
    })
  },
})
