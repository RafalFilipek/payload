import { createIntConfig } from './utilities/int-matrix.ts'

createIntConfig({
  databases: [
    // Kiji: we run only on MongoDB.
    'mongodb',
  ],
  limitedFiles: [
    // Doesn't use the database, so it only needs to run on one. It packs the packages, which needs
    // `pnpm build:all` output.
    // Kiji: not run (it packs packages and needs no database we use).
    { glob: 'test/create-payload-app/**', databases: [] },
    // Spawns a CLI process per test, which takes about 3 minutes per database. Its
    // database-specific tests split by adapter family (`db: 'mongo'` and `db: 'drizzle'`),
    // so one database per family covers them.
    { glob: 'test/cli/**', databases: ['mongodb'] },
  ],
  // Every D1 query goes through the workerd binding, so the same files take almost twice as long
  // as on SQLite.
  shards: ({ db }) => (db === 'd1' ? 5 : 3),
})
