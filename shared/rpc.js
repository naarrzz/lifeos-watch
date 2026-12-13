// Watch -> side service. Always resolves to an object; failures come back as {error}.
//   no_ble    watch has no Bluetooth link to the phone
//   no_side   link is up but the Zepp phone app's side service never answered the handshake
//   no_reply  handshake worked but the reply took too long
// Errors from the side service itself (offline, not_paired, ...) pass through as-is.
import { connectStatus } from '@zos/ble'

// zml's default handshake wait is 5 s. A cold-starting side service on iOS can take longer.
const SHAKE_MS = 20000
const REQUEST_MS = 30000

export function rpc(page, method, params) {
  try {
    if (!connectStatus()) return Promise.resolve({ error: 'no_ble' })
  } catch (e) {}
  const m = page.messaging
  if (m && typeof m.shakeTimeout === 'number' && m.shakeTimeout < SHAKE_MS) m.shakeTimeout = SHAKE_MS

  return page.request({ method, params: params || {} }, { timeout: REQUEST_MS }).then(
    (res) => (res && typeof res === 'object' ? res : { error: 'empty' }),
    (err) => {
      const msg = String((err && (err.message || err.msg)) || err || '')
      console.log('rpc ' + method + ' failed: ' + msg)
      if (/ble disconnect/i.test(msg)) return { error: 'no_ble' }
      if (/shake/i.test(msg)) return { error: 'no_side' }
      if (/time ?out/i.test(msg)) return { error: 'no_reply' }
      return { error: 'no_side' }
    },
  )
}
