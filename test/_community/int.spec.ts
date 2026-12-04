import { expect } from 'vitest'

import { test } from '../__helpers/int/vitest.js'
import { devUser, regularUser } from '../credentials.js'
import { postsSlug } from './collections/Posts/index.js'

let token: string

const { email, password } = devUser

test.suite('_Community Tests', { config: './config.ts' }, () => {
  // --__--__--__--__--__--__--__--__--__
  // Boilerplate test setup/teardown
  // --__--__--__--__--__--__--__--__--__
  test.beforeEach(async ({ restClient }) => {
    const data = await restClient
      .POST('/users/login', {
        body: JSON.stringify({
          email,
          password,
        }),
      })
      .then((res) => res.json())

    token = data.token
  })

  // --__--__--__--__--__--__--__--__--__
  // You can run tests against the local API or the REST API
  // use the tests below as a guide
  // --__--__--__--__--__--__--__--__--__

  test('local API example', async ({ payload }) => {
    const newPost = await payload.create({
      collection: postsSlug,
      data: {
        title: 'LOCAL API EXAMPLE',
      },
      context: {},
      overrideAccess: true,
    })

    expect(newPost.title).toEqual('LOCAL API EXAMPLE')
  })

  test('rest API example', async ({ restClient }) => {
    const data = await restClient
      .POST(`/${postsSlug}`, {
        body: JSON.stringify({
          title: 'REST API EXAMPLE',
        }),
        headers: {
          Authorization: `JWT ${token}`,
        },
      })
      .then((res) => res.json())

    expect(data.doc.title).toEqual('REST API EXAMPLE')
  })

  // Reproduction: a read-only user (role "viewer", may read pages but not change them) gets
  // a field permission tree about 30 times larger than an admin, because `{ read: true }` does
  // not collapse to `true`. The admin serializes that tree into the document view several
  // times, so the page is hundreds of KB to MBs heavier for every read-only user.
  test('read-only user gets a permission tree about as small as an admin', async ({
    restClient,
  }) => {
    const accessSize = async (user: { email: string; password: string }) => {
      const { token: userToken } = await restClient
        .POST('/users/login', {
          body: JSON.stringify({ email: user.email, password: user.password }),
        })
        .then((res) => res.json())
      const access = await restClient
        .GET('/access', { headers: { Authorization: `JWT ${userToken}` } })
        .then((res) => res.text())
      return access.length
    }

    const admin = await accessSize(devUser)
    const viewer = await accessSize(regularUser)

    // Today: admin about 5 KB, viewer about 155 KB.
    expect(viewer, `/api/access: admin ${admin} B, read-only user ${viewer} B`).toBeLessThan(
      admin * 3,
    )
  })
})
