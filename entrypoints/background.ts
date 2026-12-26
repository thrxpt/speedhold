import {
  type BackgroundToFrameMessage,
  type BadgeActionApi,
  handleBackgroundMessage,
} from "@/utils/frame-relay";
import { ensureSettingsMigrated } from "@/utils/storage";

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

  browser.runtime.onInstalled.addListener(() => {
    void ensureSettingsMigrated();
  });

  browser.runtime.onStartup?.addListener(() => {
    void ensureSettingsMigrated();
  });

  browser.runtime.onMessage.addListener((message, sender, sendResponse) => {
    const result = handleBackgroundMessage(message, sender, deps);
    if (!result) return;

    void result.then(sendResponse, () => sendResponse(undefined));
    return true;
  });
});
