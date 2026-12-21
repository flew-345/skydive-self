const caption = document.querySelector('#caption')
const heard = document.querySelector('#heard')
const cursor = document.querySelector('#cursor')

function line(node, value) {
  node.hidden = !value
  node.textContent = value || ''
  node.scrollTop = node.scrollHeight
}

window.onDisplay(({ text, heard: speech, point, final, reset }) => {
  if (reset) {
    line(heard, '')
    line(caption, '')
    cursor.hidden = true
    return
  }
  if (speech !== undefined) line(heard, speech)
  if (text !== undefined) line(caption, text)
  if (point) {
    cursor.hidden = false
    cursor.classList.remove('tap')
    cursor.style.transform = 'translate(' + point.x + 'px,' + point.y + 'px)'
    if (point.click) {
      void cursor.offsetWidth
      cursor.classList.add('tap')
    }
  } else if (final || text) cursor.hidden = true
})
