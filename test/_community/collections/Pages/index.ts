import type { Access, Block, CollectionConfig, Field } from 'payload'

export const pagesSlug = 'pages'

// A "viewer" may read pages but not change them. Its field permissions are `{ read: true }`
// instead of `true`, so sanitizePermissions keeps one entry per field, recursively through
// every block, and the admin serializes that tree into the document view.

const isAdmin: Access = ({ req }) => req.user?.role === 'admin'

const leafFields = (): Field[] => [
  { name: 'title', type: 'text' },
  { name: 'subtitle', type: 'text' },
  { name: 'body', type: 'textarea' },
  { name: 'align', type: 'select', options: ['left', 'center', 'right'] },
  {
    name: 'link',
    type: 'group',
    fields: [
      { name: 'label', type: 'text' },
      { name: 'url', type: 'text' },
      { name: 'newTab', type: 'checkbox' },
    ],
  },
  {
    name: 'items',
    type: 'array',
    fields: [
      { name: 'label', type: 'text' },
      { name: 'value', type: 'text' },
    ],
  },
]

// Ten shared blocks, each defined once and reused inside every section.
const sharedBlocks: Block[] = Array.from({ length: 10 }, (_, index) => ({
  slug: `shared-${index}`,
  fields: leafFields(),
}))

// Twenty sections, each with its own fields and two nested blocks fields.
const sections: Block[] = Array.from({ length: 20 }, (_, index) => ({
  slug: `section-${index}`,
  fields: [
    ...leafFields(),
    {
      type: 'tabs',
      tabs: [
        {
          label: 'Content',
          fields: [{ name: 'content', type: 'blocks', blocks: sharedBlocks }],
        },
        {
          label: 'Aside',
          fields: [{ name: 'aside', type: 'blocks', blocks: sharedBlocks }],
        },
      ],
    },
  ],
}))

export const PagesCollection: CollectionConfig = {
  slug: pagesSlug,
  admin: { useAsTitle: 'title' },
  access: {
    read: ({ req }) => Boolean(req.user),
    create: isAdmin,
    update: isAdmin,
    delete: isAdmin,
  },
  fields: [
    { name: 'title', type: 'text', required: true },
    { name: 'layout', type: 'blocks', blocks: sections },
  ],
}
