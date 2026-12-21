import { BasePage } from '@zeppos/zml/base-page'
import * as ui from '@zos/ui'
import { back } from '@zos/router'
import { setPageBrightTime, resetPageBrightTime } from '@zos/display'
import { group, text, button, setText, errorText, C, W, PAD, fullScreen, short } from '../../shared/ui'
import { rpc } from '../../shared/rpc'

// Flow: amount (number pad) -> category -> account (default lastAcc) + optional note -> Save.
// Rule: never show account balances. The side service only sends account ids + names.

const KEYS = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '.', '0', 'Del']
const KW = 106
const KH = 64
const KGAP = 8
const KX = Math.round((W - (KW * 3 + KGAP * 2)) / 2)
const KY = 96

Page(
  BasePage({
    state: { amt: '', cat: null, acc: null, note: '', cats: [], accs: [], lastAcc: null, loaded: false, alive: true, saving: false },

    onInit() {
      setPageBrightTime({ brightTime: 60000 })
    },

    onDestroy() {
      this.state.alive = false
      resetPageBrightTime()
    },

    build() {
      fullScreen()
      this.g = group()
      this.showAmount()
      // Fetch categories/accounts in the background while typing the amount.
      this.load()
    },

    load() {
      return rpc(this, 'pera.get').then((res) => {
        if (!this.state.alive) return res
        if (!res.error) {
          this.state.cats = res.cats || []
          this.state.accs = res.accs || []
          this.state.lastAcc = res.lastAcc || null
          this.state.loaded = true
        }
        return res
      })
    },

    peso(a) {
      return '₱' + (a || '0')
    },

    // ---- Step 1: amount ----
    showAmount() {
      const g = this.g
      g.clear()
      this.amtText = text(g, { y: 22, h: 64, text: this.peso(this.state.amt), text_size: 48 })
      KEYS.forEach((k, i) => {
        const col = i % 3
        const row = Math.floor(i / 3)
        button(g, {
          x: KX + col * (KW + KGAP), y: KY + row * (KH + KGAP), w: KW, h: KH,
          radius: 16, text: k, text_size: 32,
          click_func: () => this.key(k),
        })
      })
      button(g, {
        x: 105, w: 180, y: KY + 4 * (KH + KGAP) + 2, h: 56, radius: 28,
        text: 'Next', text_size: 28, normal_color: C.green, press_color: C.greenPress,
        click_func: () => this.toCategory(),
      })
    },

    key(k) {
      let a = this.state.amt
      if (k === 'Del') a = a.slice(0, -1)
      else if (k === '.') {
        if (a.indexOf('.') < 0) a = (a || '0') + '.'
      } else {
        const dot = a.indexOf('.')
        if (dot >= 0 && a.length - dot > 2) return // max 2 decimals
        if (a.replace('.', '').length >= 7) return
        a = a === '0' ? k : a + k
      }
      this.state.amt = a
      setText(this.amtText, this.peso(a))
    },

    amount() {
      const n = parseFloat(this.state.amt)
      return isNaN(n) ? 0 : Math.round(n * 100) / 100
    },

    // ---- Step 2: category ----
    toCategory() {
      if (this.amount() <= 0) return
      if (this.state.loaded) return this.showCategories()
      this.showMessage('Loading…')
      this.load().then((res) => {
        if (!this.state.alive) return
        if (res.error) return this.showMessage(errorText(res.error), true)
        this.showCategories()
      })
    },

    showCategories() {
      const g = this.g
      g.clear()
      text(g, { y: 16, h: 50, text: this.peso(this.state.amt), text_size: 36 })
      text(g, { y: 64, h: 30, text: 'What for?', text_size: 22, color: C.dim })
      const cats = this.state.cats
      if (!cats.length) {
        text(g, { y: 140, h: 40, text: 'No categories', text_size: 24, color: C.dim })
      }
      cats.forEach((c, i) => {
        button(g, {
          y: 104 + i * 84, h: 74, text: short(c, 18), text_size: 28,
          click_func: () => {
            this.state.cat = c
            this.state.acc = this.defaultAcc()
            this.showConfirm()
          },
        })
      })
      this.backRow(104 + cats.length * 84, () => this.showAmount())
    },

    defaultAcc() {
      const accs = this.state.accs
      const last = accs.find((a) => a.id === this.state.lastAcc)
      return last ? last.id : accs.length ? accs[0].id : null
    },

    accName(id) {
      const a = this.state.accs.find((x) => x.id === id)
      return a ? a.name : '—'
    },

    // ---- Step 3: account + save ----
    showConfirm() {
      const g = this.g
      g.clear()
      text(g, { y: 16, h: 50, text: this.peso(this.state.amt), text_size: 36 })
      text(g, { y: 62, h: 30, text: this.state.cat, text_size: 24, color: C.dim })
      this.saveBtn = button(g, {
        y: 104, h: 86, text: 'Save · ' + short(this.accName(this.state.acc), 12), text_size: 28,
        normal_color: C.green, press_color: C.greenPress,
        click_func: () => this.save(),
      })
      const note = this.state.note
      button(g, {
        y: 202, h: 64, radius: 32, text: note ? '✎ ' + short(note, 20) : '+ Note (optional)', text_size: 24,
        color: note ? C.text : C.dim,
        click_func: () => this.editNote(),
      })
      text(g, { y: 280, h: 30, text: 'Other account:', text_size: 20, color: C.dim })
      const accs = this.state.accs
      accs.forEach((a, i) => {
        const sel = a.id === this.state.acc
        button(g, {
          y: 318 + i * 80, h: 70, text: (sel ? '✓ ' : '') + short(a.name, 18), text_size: 26,
          normal_color: sel ? C.forest : C.card,
          click_func: () => {
            this.state.acc = a.id
            this.showConfirm()
          },
        })
      })
      this.backRow(318 + accs.length * 80, () => this.showCategories())
    },

    // System keyboard (API 4.0+). Voice first; falls back to the letter keyboard.
    editNote() {
      const done = (ele, res) => {
        try { ui.deleteKeyboard() } catch (e) {}
        if (!this.state.alive) return
        this.state.note = String((res && res.data) || '').trim().slice(0, 200)
        this.showConfirm()
      }
      const cancel = () => {
        try { ui.deleteKeyboard() } catch (e) {}
      }
      const open = (type) => ui.createKeyboard({ inputType: type, text: this.state.note, onComplete: done, onCancel: cancel })
      try {
        open(ui.inputType.VOICE)
      } catch (e) {
        console.log('voice keyboard failed: ' + e)
        try { open(ui.inputType.CHAR) } catch (e2) { console.log('keyboard failed: ' + e2) }
      }
    },

    save() {
      if (this.state.saving || !this.state.acc) return
      this.state.saving = true
      setText(this.saveBtn, 'Saving…')
      rpc(this, 'pera.add', { amt: this.amount(), cat: this.state.cat, acc: this.state.acc, note: this.state.note }).then((res) => {
        this.state.saving = false
        if (!this.state.alive) return
        if (res.error) return this.showMessage(errorText(res.error), true, () => this.showConfirm())
        this.state.lastAcc = this.state.acc
        this.showDone()
      })
    },

    showDone() {
      const g = this.g
      g.clear()
      text(g, { y: 110, h: 80, text: '✓', text_size: 72, color: C.lime })
      text(g, { y: 196, h: 44, text: 'Saved!', text_size: 32 })
      button(g, {
        y: 270, h: 72, text: 'Add another', click_func: () => {
          this.state.amt = ''
          this.state.cat = null
          this.state.note = ''
          this.showAmount()
        },
      })
      button(g, { y: 352, x: 95, w: 200, h: 60, text: 'Done', text_size: 24, click_func: () => back() })
    },

    backRow(y, fn) {
      button(this.g, { y: y + 6, x: 95, w: 200, h: 60, text: '‹ Back', text_size: 24, click_func: fn })
      text(this.g, { y: y + 70, h: 60, text: '' })
    },

    showMessage(msg, retry, onRetry) {
      const g = this.g
      g.clear()
      text(g, { y: 130, h: 120, text: msg, text_size: 28, color: C.dim, text_style: ui.text_style.WRAP })
      if (retry) {
        button(g, {
          y: 280, x: 95, w: 200, h: 70, text: 'Retry',
          click_func: () => (onRetry ? onRetry() : this.toCategory()),
        })
        button(g, { y: 360, x: 95, w: 200, h: 60, text: '‹ Back', text_size: 24, click_func: () => this.showAmount() })
      }
    },
  }),
)
