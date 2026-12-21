import './guard'
import { BaseSideService } from '@zeppos/zml/base-side'
import { API_BASE, MOCK } from './config'
import { mockApi } from './mock'

// Settings keys shared with setting/index.js
//   token      watch token from /pair/claim (never shown)
//   name       display name of the paired account
//   pairCode   6-digit code typed in settings; the side service claims it
//   pairState  JSON {state: 'idle'|'pairing'|'connected'|'error'|'revoked', msg?, at}

function parse(body) {
  if (body == null || body === '') return {}
  if (typeof body === 'object') return body
  try {
    return JSON.parse(body)
  } catch (e) {
    return { error: 'bad_response' }
  }
}

AppSideService(
  BaseSideService({
    onInit() {
      console.log('[LifeOS side] onInit')
      // Lets the settings page show that the phone side service actually started.
      if (this.settings) this.settings.setItem('sideStart', String(Date.now()))
      // Settings may have changed while the service was asleep.
      this.claimPending()
    },

    onRun() {},

    onDestroy() {},

    setPairState(state, msg) {
      this.settings.setItem('pairState', JSON.stringify({ state, msg: msg || '', at: Date.now() }))
    },

    async api(method, path, body, auth = true) {
      const token = this.settings.getItem('token')
      if (auth && !token) return { error: 'not_paired' }
      if (MOCK) return mockApi(method, path, body)

      const headers = { 'Content-Type': 'application/json' }
      if (auth) headers.Authorization = 'Bearer ' + token
      let res
      try {
        res = await this.fetch({
          url: API_BASE + path,
          method,
          headers,
          body: body ? JSON.stringify(body) : undefined,
        })
      } catch (e) {
        this.error('fetch failed %s', e && e.message)
        return { error: 'offline' }
      }
      const data = parse(res.body)
      if (res.status === 401 && auth) {
        // Token revoked from the web app: forget it so settings shows "not connected".
        this.settings.removeItem('token')
        this.settings.removeItem('name')
        this.setPairState('revoked')
        return { error: 'unauthorized' }
      }
      if (res.status < 200 || res.status >= 300) {
        return { error: data.error || 'http_' + res.status, status: res.status }
      }
      return data
    },

    async claim(code) {
      this.setPairState('pairing')
      const res = await this.api('POST', '/pair/claim', { code }, false)
      this.settings.removeItem('pairCode')
      if (res.error || !res.token) {
        const msg = res.error === 'offline' ? 'No internet on phone' : res.status === 429 ? 'Too many tries, wait a minute' : 'Wrong or expired code'
        this.setPairState('error', msg)
        return
      }
      this.settings.setItem('token', res.token)
      this.settings.setItem('name', res.name || '')
      this.setPairState('connected')
    },

    claimPending() {
      if (!this.settings) return
      const code = this.settings.getItem('pairCode')
      if (code && !this.settings.getItem('token')) this.claim(String(code))
    },

    onSettingsChange(e) {
      const { key, newValue } = e || {}
      if (key === 'pairCode' && newValue) this.claim(String(newValue))
      if (key === 'disconnect' && newValue) {
        this.settings.removeItem('token')
        this.settings.removeItem('name')
        this.settings.removeItem('disconnect')
        this.setPairState('idle')
      }
    },

    onRequest(req, reply) {
      console.log('[LifeOS side] request ' + (req && req.method))
      const p = (req && req.params) || {}
      let job
      try {
        job = this.route(req && req.method, p)
      } catch (e) {
        job = Promise.resolve({ error: 'side_error' })
      }
      if (!job) return // not ours; leave it for zml's built-in handlers
      job.then(
        (r) => reply(null, r),
        (e) => reply(null, { error: (e && e.message) || 'side_error' }),
      )
    },

    route(method, p) {
      let job
      switch (method) {
        case 'tl.get':
          job = this.api('GET', '/tl').then((r) => (r.error ? r : { cats: r.cats || [], current: r.current || null }))
          break
        case 'tl.tap':
          job = this.api('POST', '/tl/tap', { cat: p.cat }).then((r) => (r.error ? r : { current: r.current || null }))
          break
        case 'tl.sub':
          job = this.api('POST', '/tl/sub', { sub: p.sub || null }).then((r) => (r.error ? r : { current: r.current || null }))
          break
        case 'pera.get':
          // Only names and ids go to the watch. No balances, ever.
          job = this.api('GET', '/pera').then((r) =>
            r.error
              ? r
              : {
                  cats: (r.cats || []).map(String),
                  accs: (r.accs || []).map((a) => ({ id: a.id, name: a.name })),
                  lastAcc: r.lastAcc || null,
                },
          )
          break
        case 'pera.add':
          job = this.api('POST', '/pera/add', { amt: Number(p.amt), cat: p.cat, acc: p.acc, note: p.note || '' }).then((r) =>
            r.error ? r : { ok: true, id: r.id },
          )
          break
        default:
          return null
      }
      return job
    },
  }),
)
