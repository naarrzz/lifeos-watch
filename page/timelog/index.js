import { BasePage } from '@zeppos/zml/base-page'
import { widget, text_style } from '@zos/ui'
import { setPageBrightTime, resetPageBrightTime } from '@zos/display'
import { group, text, button, setText, hex, darker, clock, errorText, C, W, PAD, fullScreen, short } from '../../shared/ui'
import { rpc } from '../../shared/rpc'

const CARD_Y = 70
const CARD_H = 120
const LIST_Y = 210
const SUB_Y = 200
const SUB_H = 64
const ROW_H = 76
const GAP = 10

Page(
  BasePage({
    state: { cats: [], current: null, busy: false, timer: null, alive: true },

    build() {
      fullScreen()
      this.top = group()
      this.body = group()
      text(this.top, { y: 16, h: 44, text: 'Time Log', text_size: 30 })
      this.showMessage('Loading…')
      this.load()
    },

    onInit() {
      setPageBrightTime({ brightTime: 60000 })
    },

    onDestroy() {
      this.state.alive = false
      if (this.state.timer) clearInterval(this.state.timer)
      resetPageBrightTime()
    },

    load() {
      rpc(this, 'tl.get').then((res) => {
        if (!this.state.alive) return
        if (res.error) return this.showMessage(errorText(res.error), true)
        this.state.cats = res.cats || []
        this.state.current = res.current || null
        this.render()
      })
    },

    tap(catId) {
      if (this.state.busy) return
      this.state.busy = true
      if (this.status) setText(this.status, 'One sec…')
      rpc(this, 'tl.tap', { cat: catId }).then((res) => {
        this.state.busy = false
        if (!this.state.alive) return
        if (res.error) return this.showMessage(errorText(res.error), true)
        this.state.current = res.current || null
        this.render()
      })
    },

    pickSub(sub) {
      if (this.state.busy) return
      this.state.busy = true
      this.showMessage('One sec…')
      rpc(this, 'tl.sub', { sub }).then((res) => {
        this.state.busy = false
        if (!this.state.alive) return
        if (res.error) return this.showMessage(errorText(res.error), true)
        this.state.current = res.current || null
        this.render()
      })
    },

    // Specifically picker for the running tile: tap a label to set it, tap the set one again to clear it.
    renderSubs() {
      this.stopTimer()
      this.body.clear()
      const b = this.body
      const cur = this.state.current
      const curCat = cur ? this.catById(cur.cat) : null
      const subs = (curCat && curCat.subs) || []
      if (!cur || !subs.length) return this.render()
      const col = hex(curCat.c)
      text(b, { y: 66, h: 36, text: 'Specifically · ' + short(curCat.name, 12), text_size: 24, color: C.dim })
      subs.forEach((s, i) => {
        const y = 110 + i * (ROW_H + GAP)
        const on = cur.sub === s
        button(b, {
          y, h: ROW_H, text: (on ? '■ ' : '') + short(s, 16), text_size: 28,
          normal_color: on ? darker(col, 0.45) : C.card,
          press_color: darker(col, 0.35),
          click_func: () => this.pickSub(s),
        })
      })
      const by = 110 + subs.length * (ROW_H + GAP)
      button(b, { y: by, h: ROW_H, text: 'Back', text_size: 26, click_func: () => this.render() })
      text(b, { y: by + ROW_H + GAP, h: 60, text: '' })
    },

    catById(id) {
      return this.state.cats.find((c) => c.id === id)
    },

    showMessage(msg, retry) {
      this.stopTimer()
      this.body.clear()
      text(this.body, {
        y: 150, h: 120, text: msg, text_size: 28, color: C.dim,
        text_style: text_style.WRAP,
      })
      if (retry) {
        button(this.body, {
          y: 300, x: 95, w: 200, h: 70, text: 'Retry',
          click_func: () => {
            this.showMessage('Loading…')
            this.load()
          },
        })
      }
    },

    stopTimer() {
      if (this.state.timer) clearInterval(this.state.timer)
      this.state.timer = null
    },

    render() {
      this.stopTimer()
      this.body.clear()
      const b = this.body
      const cur = this.state.current
      const curCat = cur ? this.catById(cur.cat) : null

      // Running card: tap it to stop.
      if (cur) {
        const col = hex(curCat && curCat.c)
        button(b, {
          y: CARD_Y, h: CARD_H, radius: 24, text: '',
          normal_color: darker(col, 0.45), press_color: darker(col, 0.3),
          click_func: () => this.tap(cur.cat),
        })
        text(b, { x: PAD + 20, w: W - PAD * 2 - 40, y: CARD_Y + 12, h: 40, text: curCat ? curCat.name : 'Tile', text_size: 30 })
        this.timerText = text(b, { x: PAD + 20, w: W - PAD * 2 - 40, y: CARD_Y + 50, h: 44, text: clock(Date.now() - cur.start), text_size: 36, color: col })
        this.status = text(b, { y: CARD_Y + CARD_H - 30, h: 26, text: 'tap to stop', text_size: 18, color: C.dim })
        this.state.timer = setInterval(() => {
          if (this.timerText) setText(this.timerText, clock(Date.now() - cur.start))
        }, 1000)
      } else {
        button(b, { y: CARD_Y, h: CARD_H, radius: 24, text: '', normal_color: C.card, press_color: C.card })
        text(b, { y: CARD_Y + 22, h: 40, text: 'Nothing running', text_size: 30 })
        this.status = text(b, { y: CARD_Y + 64, h: 30, text: 'pick a tile below', text_size: 20, color: C.dim })
        this.timerText = null
      }

      // Specifically row, only when the running tile has labels.
      let listY = LIST_Y
      const subs = (curCat && curCat.subs) || []
      if (cur && subs.length) {
        const col = hex(curCat.c)
        button(b, {
          y: SUB_Y, h: SUB_H, radius: 20, text: cur.sub ? 'Specifically: ' + short(cur.sub, 12) : '+ Specifically', text_size: 24,
          normal_color: cur.sub ? darker(col, 0.45) : C.card, press_color: darker(col, 0.35),
          click_func: () => this.renderSubs(),
        })
        listY = SUB_Y + SUB_H + 16
      }

      // Tile list. The page scrolls on its own once it is taller than the screen.
      const cats = this.state.cats
      if (!cats.length) {
        text(b, { y: listY + 20, h: 40, text: 'No tiles yet', text_size: 24, color: C.dim })
        return
      }
      cats.forEach((c, i) => {
        const y = listY + i * (ROW_H + GAP)
        const running = cur && cur.cat === c.id
        const col = hex(c.c)
        button(b, {
          y, h: ROW_H, text: (running ? '■ ' : '') + short(c.name, 15), text_size: 28,
          normal_color: running ? darker(col, 0.45) : C.card,
          press_color: darker(col, 0.35),
          click_func: () => this.tap(c.id),
        })
        b.add(widget.CIRCLE, { center_x: PAD + 30, center_y: y + ROW_H / 2, radius: 10, color: col })
      })
      // Bottom spacer so the last row clears the rounded corners.
      text(b, { y: listY + cats.length * (ROW_H + GAP), h: 60, text: '' })
    },
  }),
)
