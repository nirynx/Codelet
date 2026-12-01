chrome.action.onClicked.addListener(async () => {
  const appUrl = chrome.runtime.getURL('app.html');
  const existingTabs = await chrome.tabs.query({ url: appUrl });
  if (existingTabs.length > 0 && existingTabs[0].id !== undefined) {
    await chrome.tabs.update(existingTabs[0].id, { active: true });
    if (existingTabs[0].windowId !== undefined) {
      await chrome.windows.update(existingTabs[0].windowId, { focused: true });
    }
    return;
  }
  await chrome.tabs.create({ url: appUrl });
});
