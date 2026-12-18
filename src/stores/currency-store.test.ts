import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DashboardCurrency } from '@/lib/currency'
import { useCurrencyStore } from './currency-store'

const fetchMock = vi.fn<typeof fetch>()

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => { resolve = done })
  return { promise, resolve }
}

function preferencesResponse(currency: DashboardCurrency) {
  return new Response(JSON.stringify({ data: { dashboardCurrency: currency } }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  })
}

function postedCurrencies() {
  return fetchMock.mock.calls.map(([, init]) =>
    (JSON.parse(String(init?.body)) as { dashboardCurrency: DashboardCurrency }).dashboardCurrency,
  )
}

async function flushPostQueue() {
  await new Promise<void>((resolve) => setTimeout(resolve, 0))
}

beforeEach(() => {
  fetchMock.mockReset()
  vi.stubGlobal('fetch', fetchMock)
  useCurrencyStore.setState(useCurrencyStore.getInitialState(), true)
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  useCurrencyStore.setState(useCurrencyStore.getInitialState(), true)
})

describe('currency store request coordination', () => {
  it('ignores a stale hydrate GET that resolves after setCurrency', async () => {
    const getResponse = deferred<Response>()
    fetchMock.mockImplementation((_input, init) =>
      init?.method === 'POST'
        ? Promise.resolve(new Response(null, { status: 200 }))
        : getResponse.promise,
    )

    const hydration = useCurrencyStore.getState().hydrate()
    useCurrencyStore.getState().setCurrency('GBP')
    getResponse.resolve(preferencesResponse('EUR'))
    await hydration
    await flushPostQueue()

    expect(useCurrencyStore.getState()).toMatchObject({ currency: 'GBP', hydrated: true })
  })

  it('serializes rapid currency POSTs and sends the latest currency last', async () => {
    const firstPost = deferred<Response>()
    const secondPost = deferred<Response>()
    let postIndex = 0
    let activePosts = 0
    let maxActivePosts = 0
    fetchMock.mockImplementation(() => {
      const request = postIndex++ === 0 ? firstPost : secondPost
      activePosts += 1
      maxActivePosts = Math.max(maxActivePosts, activePosts)
      return request.promise.finally(() => { activePosts -= 1 })
    })

    useCurrencyStore.getState().setCurrency('EUR')
    useCurrencyStore.getState().setCurrency('GBP')

    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(postedCurrencies()).toEqual(['EUR'])
    expect(useCurrencyStore.getState().currency).toBe('GBP')
    expect(maxActivePosts).toBe(1)

    firstPost.resolve(new Response(null, { status: 200 }))
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2))

    expect(postedCurrencies()).toEqual(['EUR', 'GBP'])
    expect(activePosts).toBe(1)
    expect(maxActivePosts).toBe(1)

    secondPost.resolve(new Response(null, { status: 200 }))
    await flushPostQueue()

    expect(activePosts).toBe(0)
    expect(maxActivePosts).toBe(1)
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(useCurrencyStore.getState().currency).toBe('GBP')
  })

  it('hydrates an explicit currency synchronously, even when already hydrated, without a GET', async () => {
    await useCurrencyStore.getState().hydrate('GBP')

    const hydration = useCurrencyStore.getState().hydrate('EUR')

    expect(useCurrencyStore.getState()).toMatchObject({ currency: 'EUR', hydrated: true })
    expect(fetchMock).not.toHaveBeenCalled()
    await hydration
  })

  it('does not reconcile an explicit currency over an in-flight user POST', async () => {
    const post = deferred<Response>()
    fetchMock.mockReturnValue(post.promise)
    useCurrencyStore.getState().setCurrency('GBP')

    const hydration = useCurrencyStore.getState().hydrate('EUR')

    expect(useCurrencyStore.getState()).toMatchObject({ currency: 'GBP', hydrated: true })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(fetchMock).toHaveBeenCalledWith('/api/preferences', expect.objectContaining({ method: 'POST' }))
    await hydration

    post.resolve(new Response(null, { status: 200 }))
    await flushPostQueue()
    expect(useCurrencyStore.getState().currency).toBe('GBP')
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('deduplicates concurrent hydrate calls to one GET', async () => {
    const getResponse = deferred<Response>()
    fetchMock.mockReturnValue(getResponse.promise)

    const first = useCurrencyStore.getState().hydrate()
    const second = useCurrencyStore.getState().hydrate()
    const third = useCurrencyStore.getState().hydrate()

    expect(second).toBe(first)
    expect(third).toBe(first)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(fetchMock).toHaveBeenCalledWith('/api/preferences')

    getResponse.resolve(preferencesResponse('EUR'))
    await Promise.all([first, second, third])

    expect(useCurrencyStore.getState()).toMatchObject({ currency: 'EUR', hydrated: true })
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })
})
