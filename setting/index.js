// Zepp app > device > LifeOS > Settings. The page can't call the network itself:
// it writes the code to settingsStorage and the side service claims it.

function readState(storage) {
  try {
    return JSON.parse(storage.getItem('pairState') || '{}')
  } catch (e) {
    return {}
  }
}

const box = { padding: '12px 20px' }
const note = { fontSize: '14px', color: '#888', marginTop: '8px' }

function sideLine(storage) {
  const t = Number(storage.getItem('sideStart'))
  if (!t) return 'Phone service: not started yet'
  const d = new Date(t)
  const p = (x) => (x < 10 ? '0' + x : '' + x)
  return 'Phone service: started ' + p(d.getHours()) + ':' + p(d.getMinutes())
}

AppSettingsPage({
  build(props) {
    const s = props.settingsStorage
    const side = View({ style: { ...box, ...note } }, [Text({ paragraph: true }, [sideLine(s)])])
    const token = s.getItem('token')
    const name = s.getItem('name')
    const st = readState(s)

    if (token) {
      return Section({}, [
        View({ style: box }, [Text({ bold: true, paragraph: true }, ['Connected' + (name ? ' as ' + name : '') + ' ✓'])]),
        View({ style: { ...box, ...note } }, [
          Text({ paragraph: true }, ['You can now log Time Log and Punla from the watch.']),
        ]),
        View({ style: box }, [
          Button({
            label: 'Disconnect',
            color: 'secondary',
            onClick: () => s.setItem('disconnect', String(Date.now())),
          }),
        ]),
        side,
      ])
    }

    let status = ''
    if (st.state === 'pairing' || s.getItem('pairCode')) status = 'Connecting…'
    else if (st.state === 'error') status = st.msg || 'That didn\'t work, try again'
    else if (st.state === 'revoked') status = 'Disconnected from the web. Get a new code.'

    return Section({}, [
      View({ style: box }, [Text({ bold: true, paragraph: true }, ['Connect your watch'])]),
      View({ style: { ...box, ...note } }, [
        Text({ paragraph: true }, [
          'In Time Log or Punla, open Settings → Connect watch, then enter the 6-digit code here.',
        ]),
      ]),
      View({ style: box }, [
        TextInput({
          label: '6-digit code',
          placeholder: '123456',
          maxLength: 6,
          onChange: (val) => {
            const code = String(val || '').replace(/\D/g, '')
            if (code.length !== 6) {
              s.setItem('pairState', JSON.stringify({ state: 'error', msg: 'Code must be 6 digits', at: Date.now() }))
              return
            }
            s.setItem('pairState', JSON.stringify({ state: 'pairing', at: Date.now() }))
            s.setItem('pairCode', code)
          },
        }),
      ]),
      status ? View({ style: { ...box, ...note } }, [Text({ paragraph: true }, [status])]) : null,
      side,
    ].filter(Boolean))
  },
})
