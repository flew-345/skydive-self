const caption = document.querySelector('#caption')
const heard = document.querySelector('#heard')
const cursor = document.querySelector('#cursor')
const lines = document.querySelector('#lines')

function line(node, value) {
  node.hidden = !value
  node.textContent = value || ''
  node.scrollTop = node.scrollHeight
}

window.onDisplay(({ text, heard: speech, point, final, reset }) => {
  if (reset) {
    line(heard, '')
    line(caption, '')
    lines.hidden = true
    cursor.hidden = true
    return
  }
  if (speech !== undefined) { line(heard, speech); if (speech) lines.hidden = false }
  if (text !== undefined) { line(caption, text); if (text) lines.hidden = false }
  if (point) {
    // Keep the pointer visible but clear the subtitle boxes while acting, so
    // captions never sit on top of the control being clicked.
    lines.hidden = true
    cursor.hidden = false
    cursor.classList.remove('tap')
    cursor.style.transform = 'translate(' + point.x + 'px,' + point.y + 'px)'
    if (point.click) {
      void cursor.offsetWidth
      cursor.classList.add('tap')
    }
  } else if (final || text) cursor.hidden = true
})
