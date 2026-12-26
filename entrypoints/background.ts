import {
  type BackgroundToFrameMessage,
  type BadgeActionApi,
  createBackgroundRelayState,
  handleBackgroundMessage,
} from "@/utils/frame-relay";
import { ensureSettingsMigrated } from "@/utils/storage";

const VIDEO_FRAMES_SESSION_KEY = "speedhold:videoFrames";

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

function getSessionStorage() {
  const session = (
    browser.storage as unknown as {
      session?: {
        get(key: string): Promise<Record<string, unknown>>;
        set(items: Record<string, unknown>): Promise<void>;
      };
    }
  )?.session;
  return session && typeof session.get === "function" && typeof session.set === "function"
    ? session
    : undefined;
}

export default defineBackground(() => {
  const action: BadgeActionApi | undefined = browser.action ?? browser.browserAction;
  const state = createBackgroundRelayState();
  const sessionStorage = getSessionStorage();

  const persistVideoFrames = (snapshot: Record<string, number[]>) => {
    if (!sessionStorage) return;
    void Promise.resolve(sessionStorage.set({ [VIDEO_FRAMES_SESSION_KEY]: snapshot })).catch(
      () => {},
    );
  };

  const loadVideoFramesSnapshot = async (): Promise<unknown> => {
    if (!sessionStorage) return undefined;
    try {
      const stored = await sessionStorage.get(VIDEO_FRAMES_SESSION_KEY);
      return stored?.[VIDEO_FRAMES_SESSION_KEY];
    } catch {
      return undefined;
    }
  };

  const deps = {
    action,
    sendToTab,
    state,
    onVideoFramesChanged: persistVideoFrames,
    loadVideoFramesSnapshot,
  };

  browser.tabs?.onRemoved?.addListener((tabId) => {
    if (state.clearTab(tabId)) {
      persistVideoFrames(state.exportVideoFramesSnapshot());
    }
  });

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
