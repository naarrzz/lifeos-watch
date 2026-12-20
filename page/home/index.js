import { BasePage } from '@zeppos/zml/base-page'
import { push } from '@zos/router'
import { group, text, button, C, W, fullScreen, short } from '../../shared/ui'

Page(
  BasePage({
    build() {
      fullScreen()
      const g = group()
      text(g, { y: 40, h: 50, text: 'LifeOS', text_size: 36 })
      text(g, { y: 92, h: 34, text: 'What to log?', text_size: 24, color: C.dim })
      button(g, {
        y: 150, h: 120, text: 'Time Log', text_size: 38,
        normal_color: C.accent, press_color: C.accentPress,
        click_func: () => push({ url: 'page/timelog/index' }),
      })
      button(g, {
        y: 290, h: 120, text: 'Punla', text_size: 38,
        normal_color: C.green, press_color: C.greenPress,
        click_func: () => push({ url: 'page/pera/index' }),
      })
    },
  }),
)
