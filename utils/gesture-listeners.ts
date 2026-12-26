export interface EventTargetLike {
  addEventListener(
    type: string,
    listener: EventListenerOrEventListenerObject,
    options?: boolean | AddEventListenerOptions,
  ): void;
  removeEventListener(
    type: string,
    listener: EventListenerOrEventListenerObject,
    options?: boolean | EventListenerOptions,
  ): void;
}

export interface GestureListenerHandlers {
  readonly onKeyDown: (event: KeyboardEvent) => void;
  readonly onWheel: (event: WheelEvent) => void;
  readonly onKeyUp: (event: KeyboardEvent) => void;
  readonly onBlur: () => void;
  readonly onPageHide: () => void;
  readonly onVisibilityChange: () => void;
}

export interface GestureListenerState {
  readonly enabled: boolean;
  readonly localOrOutgoingActive: boolean;
  readonly remoteActive: boolean;
}

export interface GestureListenerManagerOptions {
  readonly win?: EventTargetLike;
  readonly doc?: EventTargetLike;
  readonly handlers: GestureListenerHandlers;
}

export interface GestureListenerManager {
  sync(state: GestureListenerState): void;
  dispose(): void;
  isKeyDownAttached(): boolean;
  isLocalOrOutgoingAttached(): boolean;
  isLifecycleAttached(): boolean;
}

const KEYDOWN_OPTIONS = { capture: true } as const;
const WHEEL_ADD_OPTIONS = { capture: true, passive: false } as const;
const WHEEL_REMOVE_OPTIONS = { capture: true } as const;
const KEYUP_OPTIONS = { capture: true } as const;

export function createGestureListenerManager(
  options: GestureListenerManagerOptions,
): GestureListenerManager {
  const win = options.win ?? window;
  const doc = options.doc ?? document;
  const { handlers } = options;

  const keyDownListener: EventListener = (event) => {
    handlers.onKeyDown(event as KeyboardEvent);
  };
  const wheelListener: EventListener = (event) => {
    handlers.onWheel(event as WheelEvent);
  };
  const keyUpListener: EventListener = (event) => {
    handlers.onKeyUp(event as KeyboardEvent);
  };
  const blurListener: EventListener = () => {
    handlers.onBlur();
  };
  const pageHideListener: EventListener = () => {
    handlers.onPageHide();
  };
  const visibilityChangeListener: EventListener = () => {
    handlers.onVisibilityChange();
  };

  let keydownAttached = false;
  let localOrOutgoingAttached = false;
  let lifecycleAttached = false;
  let disposed = false;

  const sync = (state: GestureListenerState) => {
    if (disposed) return;

    const wantKeyDown = state.enabled;
    const wantLocalOrOutgoing = state.enabled && state.localOrOutgoingActive;
    const wantLifecycle = state.enabled && (state.localOrOutgoingActive || state.remoteActive);

    if (wantKeyDown !== keydownAttached) {
      if (wantKeyDown) {
        win.addEventListener("keydown", keyDownListener, KEYDOWN_OPTIONS);
      } else {
        win.removeEventListener("keydown", keyDownListener, KEYDOWN_OPTIONS);
      }
      keydownAttached = wantKeyDown;
    }

    if (wantLocalOrOutgoing !== localOrOutgoingAttached) {
      if (wantLocalOrOutgoing) {
        win.addEventListener("wheel", wheelListener, WHEEL_ADD_OPTIONS);
        win.addEventListener("keyup", keyUpListener, KEYUP_OPTIONS);
        win.addEventListener("blur", blurListener);
      } else {
        win.removeEventListener("wheel", wheelListener, WHEEL_REMOVE_OPTIONS);
        win.removeEventListener("keyup", keyUpListener, KEYUP_OPTIONS);
        win.removeEventListener("blur", blurListener);
      }
      localOrOutgoingAttached = wantLocalOrOutgoing;
    }

    if (wantLifecycle !== lifecycleAttached) {
      if (wantLifecycle) {
        win.addEventListener("pagehide", pageHideListener);
        doc.addEventListener("visibilitychange", visibilityChangeListener);
      } else {
        win.removeEventListener("pagehide", pageHideListener);
        doc.removeEventListener("visibilitychange", visibilityChangeListener);
      }
      lifecycleAttached = wantLifecycle;
    }
  };

  const dispose = () => {
    if (disposed) return;
    sync({ enabled: false, localOrOutgoingActive: false, remoteActive: false });
    disposed = true;
  };

  return {
    sync,
    dispose,
    isKeyDownAttached: () => keydownAttached,
    isLocalOrOutgoingAttached: () => localOrOutgoingAttached,
    isLifecycleAttached: () => lifecycleAttached,
  };
}
