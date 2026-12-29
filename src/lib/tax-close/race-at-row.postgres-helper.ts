import pg from 'pg'

/** Disposable Postgres only. Queue both service calls before releasing the
 * row. A second waiter may be behind the first on a row or an advisory lock. */
export async function raceAtRow(
  url: string, table: 'Transaction' | 'TaxClose' | 'Account', id: string,
  first: () => Promise<unknown>, second: () => Promise<unknown>,
) {
  const holder = new pg.Client({ connectionString: url })
  const results: Promise<PromiseSettledResult<unknown>>[] = []
  await holder.connect()
  try {
    await holder.query('BEGIN')
    const locked = await holder.query(`SELECT id FROM "${table}" WHERE id = $1 FOR UPDATE`, [id])
    if (locked.rowCount !== 1) throw new Error('Missing race fixture')
    for (const start of [first, second]) {
      let finished: PromiseSettledResult<unknown> | undefined
      const result = Promise.allSettled([start()]).then(([outcome]) => {
        finished = outcome
        return outcome
      })
      results.push(result)
      const deadline = Date.now() + 5000
      for (;;) {
        const { rows } = await holder.query(`
          WITH waiting AS (
            SELECT DISTINCT pid, pg_blocking_pids(pid) AS blockers FROM pg_locks WHERE NOT granted
          )
          SELECT pid FROM waiting WHERE pg_backend_pid() = ANY(blockers)
            OR blockers && ARRAY(SELECT pid FROM waiting WHERE pg_backend_pid() = ANY(blockers))`)
        if (finished?.status === 'rejected') throw finished.reason
        if (finished) throw new Error(`Operation ${results.length} bypassed the ${table} barrier`)
        if (rows.length >= results.length) break
        if (Date.now() > deadline) throw new Error(`Operation ${results.length} never queued on ${table}`)
      }
    }
  } finally {
    // Disconnect rolls back the holder and releases the row even on test failure.
    await holder.end()
    await Promise.all(results)
  }
  return Promise.all(results)
}
