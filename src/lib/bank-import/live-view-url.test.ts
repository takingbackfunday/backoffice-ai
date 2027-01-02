import { describe, expect, it } from 'vitest'
import { embeddableLiveViewUrl } from './live-view-url'

describe('embeddableLiveViewUrl', () => {
  it.each(['cloud.browser-use.com', 'cloud.eu.browser-use.com'])('converts %s dashboard views without changing connection credentials', (host) => {
    const connection = 'wss://browser.eu.browser-use.com/devtools/browser/test?token=fake-token&region=eu'
    const original = new URL(`https://${host}/live`)
    original.searchParams.set('wss', connection)
    original.searchParams.set('ui', 'false')

    const result = new URL(embeddableLiveViewUrl(original.toString())!)
    expect(result.origin).toBe('https://live.browser-use.com')
    expect(result.pathname).toBe('/')
    expect(result.searchParams.get('wss')).toBe(connection)
    expect(result.searchParams.get('ui')).toBe('false')
    expect(embeddableLiveViewUrl(result.href)).toBe(result.href)
  })

  it.each(['https', 'wss'])('keeps a %s endpoint in the fragment through both server and client validation', protocol => {
    const endpoint = `${protocol}://example.test/?token=mock%2Bvalue&region=eu`
    const fragment = `#wss=${encodeURIComponent(endpoint)}&fit=1`
    const expected = `https://live.browser-use.com/?ui=false${fragment}`
    for (const host of ['cloud.eu.browser-use.com', 'cloud.browser-use.com']) {
      const result = embeddableLiveViewUrl(`https://${host}/live?ui=false${fragment}`)
      expect(result).toBe(expected)
      expect(embeddableLiveViewUrl(result!)).toBe(expected)
      expect(new URL(result!).searchParams.has('wss')).toBe(false)
    }
  })

  it.each(['https://cloud.eu.browser-use.com/live', 'https://live.browser-use.com/'])(
    'rejects ambiguous or unsafe connection fragments on %s', base => {
      for (const suffix of [
        '#wss=',
        '#wss=wss://example.test/&wss=https://other.test/',
        '?wss=wss://example.test/#wss=https://other.test/',
        '?wss=#wss=https://example.test/',
        '#wss=ws://example.test/',
        '#wss=javascript:alert(1)',
        '#wss=https%3A%2F%2Fuser%3Apass%40example.test',
        '#wss=https%253A%252F%252Fexample.test',
        '#wss=https:///test',
        '#wss=wss://example.test/%23other',
      ]) expect(embeddableLiveViewUrl(base + suffix), suffix).toBeNull()
    },
  )

  it('preserves standalone viewer URLs', () => {
    const url = 'https://live.browser-use.com/?wss=wss%3A%2F%2Fbrowser.eu.browser-use.com%2Ftest'
    expect(embeddableLiveViewUrl(url)).toBe(url)
  })

  it.each([
    'not a url',
    'https://live.browser-use.com.evil.test/#wss=wss://example.test',
    'https://live.browser-use.com:444/#wss=wss://example.test',
    'https://cloud.eu.browser-use.com/dashboard#wss=https://example.test',
    'http://cloud.eu.browser-use.com/live?wss=wss://browser.eu.browser-use.com/test',
    'https://cloud.eu.browser-use.com.evil.test/live?wss=wss://browser.eu.browser-use.com/test',
    'https://cloud.eu.browser-use.com:444/live?wss=wss://browser.eu.browser-use.com/test',
    'https://user:password@cloud.eu.browser-use.com/live?wss=wss://browser.eu.browser-use.com/test',
    'https://cloud.eu.browser-use.com/dashboard?wss=wss://browser.eu.browser-use.com/test',
    'https://cloud.eu.browser-use.com/live',
    'https://cloud.eu.browser-use.com/live?wss=',
    'https://cloud.eu.browser-use.com/live?wss=invalid',
    'https://cloud.eu.browser-use.com/live?wss=javascript:alert(1)',
    'https://cloud.eu.browser-use.com/live?wss=ws://browser.eu.browser-use.com/test',
    'https://cloud.eu.browser-use.com/live?wss=wss://user:password@browser.eu.browser-use.com/test',
    'https://cloud.eu.browser-use.com/live?wss=wss://browser.eu.browser-use.com/a&wss=wss://browser.eu.browser-use.com/b',
  ])('rejects unsupported or unsafe URLs', (url) => {
    expect(embeddableLiveViewUrl(url)).toBeNull()
  })
})
