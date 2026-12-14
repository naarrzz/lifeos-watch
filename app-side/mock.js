// In-memory stand-in for the Worker so the watch UI can run without a live backend.
const cats = [
  { id: 'work', name: 'Work', c: '#4f8cff' },
  { id: 'gym', name: 'Gym', c: '#ff9f0a', subs: ['Push', 'Pull', 'Legs', 'Cardio'] },
  { id: 'content', name: 'Content', c: '#bf5af2' },
  { id: 'coach', name: 'Coaching', c: '#34c759' },
  { id: 'chill', name: 'Chill', c: '#ff375f' },
]
let current = { cat: 'gym', start: Date.now() - (52 * 60 + 13) * 1000 }
let lastAcc = 'gcash'

export function mockApi(method, path, body) {
  const key = method + ' ' + path
  if (key === 'POST /pair/claim') {
    return body && /^\d{6}$/.test(body.code) ? { token: 'mock-token', name: 'Narz' } : { error: 'invalid_code', status: 400 }
  }
  if (key === 'GET /tl') return { cats, current }
  if (key === 'POST /tl/tap') {
    current = current && current.cat === body.cat ? null : { cat: body.cat, start: Date.now() }
    return { current }
  }
  if (key === 'POST /tl/sub') {
    if (!current) return { error: 'not_running', status: 400 }
    if (!body.sub || current.sub === body.sub) delete current.sub
    else current = { cat: current.cat, start: current.sub ? Date.now() : current.start, sub: body.sub }
    return { current }
  }
  if (key === 'GET /pera') {
    return {
      cats: ['Food', 'Transpo', 'Groceries', 'Bills', 'Shopping', 'Others'],
      accs: [{ id: 'cash', name: 'Cash' }, { id: 'gcash', name: 'GCash' }, { id: 'bank', name: 'Bank' }],
      lastAcc,
    }
  }
  if (key === 'POST /pera/add') {
    lastAcc = body.acc
    return { ok: true, id: 'mock' + Date.now() }
  }
  return { error: 'not_found', status: 404 }
}
