const messages = JSON.parse(document.getElementById('messages').textContent);
for (const node of document.querySelectorAll('[data-i18n]')) node.textContent = messages[`web-editor.ui.${node.dataset.i18n}`];

const input = document.getElementById('token');
input.focus();
document.getElementById('login').addEventListener('submit', async event => {
  event.preventDefault();
  const error = document.getElementById('login-error');
  error.textContent = '';
  const response = await fetch('/editor/login', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token: input.value }),
  }).catch(() => null);
  if (response?.ok) { location.reload(); return; }
  error.textContent = (await response?.json().catch(() => null))?.error ?? messages['web-editor.ui.error.connection'];
  input.select();
});
