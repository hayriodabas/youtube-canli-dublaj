(async () => {
  const [{ MSG }, { createBadgeView }] = await Promise.all([
    import(chrome.runtime.getURL('src/shared/constants.js')),
    import(chrome.runtime.getURL('src/content/badge-view.js')),
  ]);

  const badge = createBadgeView(document);
  let lastPayload = { status: 'idle', error: null };

  function refresh() {
    badge.update(lastPayload);
  }

  chrome.runtime.onMessage.addListener((message) => {
    if (message?.type === MSG.BADGE_STATUS) {
      lastPayload = { status: message.status, error: message.error ?? null };
      refresh();
    }
  });

  document.addEventListener('yt-navigate-finish', refresh);
  document.addEventListener('volumechange', refresh, true);

  try {
    const state = await chrome.runtime.sendMessage({ type: MSG.GET_STATE });
    if (state?.status) {
      lastPayload = { status: state.status, error: state.error ?? null };
      refresh();
    }
  } catch {
    // Background worker may not be active yet.
  }
})();
