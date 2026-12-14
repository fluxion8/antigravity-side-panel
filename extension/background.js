// Service worker: opens the side panel and offers a context-menu shortcut.

chrome.runtime.onInstalled.addListener(() => {
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(console.error);
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({ id: 'agy-ask-selection', title: 'Antigravity\'ye sor: "%s"', contexts: ['selection'] });
    chrome.contextMenus.create({ id: 'agy-summarize-page', title: 'Antigravity ile bu sayfayı özetle', contexts: ['page'] });
  });
});

chrome.runtime.onStartup.addListener(() => {
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(console.error);
});

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  // Must be called synchronously in response to the user gesture.
  chrome.sidePanel.open({ windowId: tab.windowId }).catch(console.error);
  const prompt = info.menuItemId === 'agy-ask-selection'
    ? `Seçili metni açıkla:\n\n"${info.selectionText}"`
    : 'Bu sayfayı özetle.';
  // Hand the prompt to the panel (it may still be loading, so also persist it).
  await chrome.storage.session.set({ pendingPrompt: { prompt, windowId: tab.windowId, at: Date.now() } });
  chrome.runtime.sendMessage({ type: 'pending_prompt' }).catch(() => { /* panel not open yet */ });
});
