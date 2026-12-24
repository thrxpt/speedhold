import {
  type BackgroundToFrameMessage,
  type BadgeActionApi,
  handleBackgroundMessage,
} from "@/utils/frame-relay";

function sendToTab(
  tabId: number,
  message: BackgroundToFrameMessage,
  frameId?: number,
): Promise<unknown> {
  try {
    const promise =
      frameId === undefined
        ? browser.tabs.sendMessage(tabId, message)
        : browser.tabs.sendMessage(tabId, message, { frameId });
    return Promise.resolve(promise).catch(() => undefined);
  } catch {
    return Promise.resolve(undefined);
  }
}

export default defineBackground(() => {
  const action: BadgeActionApi | undefined = browser.action ?? browser.browserAction;
  const deps = { action, sendToTab };

  browser.runtime.onMessage.addListener((message, sender, sendResponse) => {
    const result = handleBackgroundMessage(message, sender, deps);
    if (!result) return;

    void result.then(sendResponse, () => sendResponse(undefined));
    return true;
  });
});
