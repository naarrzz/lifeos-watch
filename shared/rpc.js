// Watch -> side service. Always resolves to an object; failures come back as {error}.
export function rpc(page, method, params) {
  return page
    .request({ method, params: params || {} }, { timeout: 15000 })
    .then(
      (res) => (res && typeof res === 'object' ? res : { error: 'empty' }),
      () => ({ error: 'offline' }),
    )
}
