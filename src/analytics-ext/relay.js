/**
 * Isolated-world content script: forwards what hook.js copied to background.js, but only while a
 * run is going (so normal Studio browsing doesn't wake the extension). It forwards only its own
 * fixed message shape, never anything else the page might post.
 * At document_start the page can answer before the storage read below resolves, so messages are
 * queued (at most 50) until it does, then sent if a run is going, else dropped.
 */
(() => {
  const TAG = '__clipper_analytics_ext__';
  const MAX_QUEUE = 50;
  let ready = false;
  let running = false;
  const queue = [];
  const forward = (d) =>
    chrome.runtime.sendMessage({ type: 'captured', kind: d.kind === 'list' ? 'list' : 'analytics', url: d.url, text: d.text }).catch(() => {});
  const flush = () => {
    ready = true;
    if (running) queue.forEach(forward);
    queue.length = 0;
  };
  chrome.storage.local.get('runState').then(
    (s) => {
      running = !!s.runState?.running;
      flush();
    },
    flush,
  );
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes.runState) running = !!changes.runState.newValue?.running;
  });

  window.addEventListener('message', (ev) => {
    if (ev.source !== window || ev.origin !== location.origin) return;
    const d = ev.data;
    if (!d || d.tag !== TAG || typeof d.url !== 'string' || typeof d.text !== 'string') return;
    if (!ready) {
      if (queue.length < MAX_QUEUE) queue.push({ kind: d.kind, url: d.url, text: d.text });
      return;
    }
    if (running) forward(d);
  });
})();
