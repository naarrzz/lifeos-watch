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

AppSettingsPage({
  build(props) {
    const s = props.settingsStorage
    const token = s.getItem('token')
    const name = s.getItem('name')
    const st = readState(s)

    if (token) {
      return Section({}, [
        View({ style: box }, [Text({ bold: true, paragraph: true }, ['Connected' + (name ? ' bilang ' + name : '') + ' ✓'])]),
        View({ style: { ...box, ...note } }, [
          Text({ paragraph: true }, ['Pwede ka na mag-log ng Time Log at Pera sa relo.']),
        ]),
        View({ style: box }, [
          Button({
            label: 'Disconnect',
            color: 'secondary',
            onClick: () => s.setItem('disconnect', String(Date.now())),
          }),
        ]),
      ])
    }

    let status = ''
    if (st.state === 'pairing' || s.getItem('pairCode')) status = 'Kino-connect…'
    else if (st.state === 'error') status = st.msg || 'Di gumana, try ulit'
    else if (st.state === 'revoked') status = 'Na-disconnect sa web. Gawa ng bagong code.'

    return Section({}, [
      View({ style: box }, [Text({ bold: true, paragraph: true }, ['I-connect ang relo'])]),
      View({ style: { ...box, ...note } }, [
        Text({ paragraph: true }, [
          'Sa Time Log o Pera: Settings → Connect watch. I-type dito yung 6-digit code.',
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
              s.setItem('pairState', JSON.stringify({ state: 'error', msg: '6 digits dapat', at: Date.now() }))
              return
            }
            s.setItem('pairState', JSON.stringify({ state: 'pairing', at: Date.now() }))
            s.setItem('pairCode', code)
          },
        }),
      ]),
      status ? View({ style: { ...box, ...note } }, [Text({ paragraph: true }, [status])]) : null,
    ].filter(Boolean))
  },
})
