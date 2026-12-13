// Must be the first import in app-side/index.js.
// @zeppos/zml 0.0.43 reads some phone-runtime globals directly while the bundle loads
// (transferFile, Logger) and others when it starts (messaging, sideService). If the Zepp
// phone app doesn't provide one of them, the whole side service throws before
// AppSideService() is registered, so it never starts. Declare the missing ones here
// so zml falls back instead of crashing. (zml 0.0.50 guards these itself.)
console.log('[LifeOS side] bundle loaded')
const g = typeof globalThis !== 'undefined' ? globalThis : Function('return this')()

if (typeof transferFile === 'undefined') g.transferFile = undefined
if (typeof messaging === 'undefined') g.messaging = undefined
// zml's logger plugin reads sideService.appInfo.app.appName in onInit.
if (typeof sideService === 'undefined') {
  g.sideService = { appInfo: { app: { appId: 1141277, appName: 'LifeOS' } }, launchReasons: {}, launchArgs: undefined }
} else {
  try {
    if (!sideService.appInfo) sideService.appInfo = {}
    if (!sideService.appInfo.app) sideService.appInfo.app = { appId: 1141277, appName: 'LifeOS' }
    if (!sideService.launchReasons) sideService.launchReasons = {}
  } catch (e) {}
}
if (typeof Logger === 'undefined') {
  const make = (name) => ({
    log: (...a) => console.log('[' + name + ']', ...a),
    info: (...a) => console.log('[' + name + ']', ...a),
    debug: (...a) => console.log('[' + name + ']', ...a),
    warn: (...a) => console.log('[' + name + ']', ...a),
    error: (...a) => console.log('[' + name + ']', ...a),
  })
  g.Logger = { getLogger: make }
}
