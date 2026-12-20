// Small UI helpers for the Bip 6 (390 x 450, square, corner radius 86).
import { createWidget, deleteWidget, widget, align, prop, text_style, setStatusBarVisible } from '@zos/ui'
import { scrollTo } from '@zos/page'

export const W = 390
export const H = 450
export const PAD = 24

export const C = {
  bg: 0x000000,
  card: 0x1c1c1e,
  cardPress: 0x2c2c2e,
  text: 0xffffff,
  dim: 0x9a9aa0,
  accent: 0x4f8cff,
  accentPress: 0x3a6fd6,
  // Punla brand: green, forest, lime
  green: 0x1e7f4b,
  greenPress: 0x155c36,
  forest: 0x0d2b1f,
  lime: 0xa9e57c,
  red: 0xff453a,
}

// The Bip 6 system status bar (app name + clock) sits on top of page content.
// Hide it so the layout below can use the whole 390 x 450 screen.
export function fullScreen() {
  try {
    setStatusBarVisible(false)
  } catch (e) {}
}

// Shorten a label so it fits on one line of a button.
export function short(s, n = 16) {
  s = String(s == null ? '' : s)
  return s.length > n ? s.slice(0, n - 1) + '…' : s
}

// Keeps track of widgets so a page can wipe and redraw a section.
export function group() {
  const items = []
  return {
    add(type, opts) {
      const w = createWidget(type, opts)
      items.push(w)
      return w
    },
    clear() {
      while (items.length) {
        try { deleteWidget(items.pop()) } catch (e) {}
      }
      try { scrollTo({ y: 0 }) } catch (e) {}
    },
  }
}

export function text(g, opts) {
  return g.add(widget.TEXT, {
    x: PAD, w: W - PAD * 2, h: 40,
    color: C.text, text_size: 28,
    align_h: align.CENTER_H, align_v: align.CENTER_V,
    text_style: text_style.ELLIPSIS,
    ...opts,
  })
}

export function button(g, opts) {
  return g.add(widget.BUTTON, {
    x: PAD, w: W - PAD * 2, h: 76,
    radius: 20, text_size: 30,
    color: C.text, normal_color: C.card, press_color: C.cardPress,
    ...opts,
  })
}

export function setText(w, value) {
  w.setProperty(prop.TEXT, value)
}

// "#4f8cff" / "4f8cff" / number -> 0xRRGGBB
export function hex(c, fallback = C.accent) {
  if (typeof c === 'number') return c
  if (typeof c !== 'string') return fallback
  const s = c.replace('#', '')
  const full = s.length === 3 ? s.split('').map((x) => x + x).join('') : s
  const n = parseInt(full, 16)
  return isNaN(n) ? fallback : n
}

export function darker(n, f = 0.55) {
  const r = Math.round(((n >> 16) & 255) * f)
  const g = Math.round(((n >> 8) & 255) * f)
  const b = Math.round((n & 255) * f)
  return (r << 16) | (g << 8) | b
}

export function clock(ms) {
  const s = Math.max(0, Math.floor(ms / 1000))
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const sec = s % 60
  const p = (x) => (x < 10 ? '0' + x : '' + x)
  return h + ':' + p(m) + ':' + p(sec)
}

// Maps a side-service error code to UI copy.
export function errorText(err) {
  if (err === 'not_paired' || err === 'unauthorized') return 'Not connected.\nPair in Zepp app settings'
  if (err === 'no_ble') return "Watch isn't connected\nto your phone"
  if (err === 'no_side') return 'Phone app not responding.\nOpen Zepp on your phone,\nthen retry'
  if (err === 'no_reply') return 'Phone took too long.\nTry again'
  if (err === 'offline') return 'Your phone has\nno internet'
  if (err === 'not_running') return 'Nothing running.\nStart a tile first'
  if (err === 'sub') return "That label isn't\non this tile anymore"
  return 'Error: ' + err
}
