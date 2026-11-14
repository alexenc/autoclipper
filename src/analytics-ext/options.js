/** Options: the review server's upload token, pasted once and kept in chrome.storage.local. */
const input = document.getElementById('token');
const status = document.getElementById('status');

chrome.storage.local.get('token').then(({ token }) => {
  if (token) status.textContent = 'A token is saved.';
});

document.getElementById('save').addEventListener('click', async () => {
  const token = input.value.trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(token)) {
    status.textContent = 'That is not a token: it should be 64 characters, 0-9 and a-f.';
    return;
  }
  await chrome.storage.local.set({ token });
  input.value = '';
  status.textContent = 'Saved.';
});
