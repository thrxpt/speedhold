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
  readonly onPointerDown?: (event: Event) => void;
  readonly onBlur: () => void;
  readonly onPageHide: () => void;
  readonly onVisibilityChange: () => void;
}

export interface GestureListenerState {
  readonly enabled: boolean;
  readonly wheelStep: boolean;
  readonly keyRelease: boolean;
  readonly pointerCancel: boolean;
  readonly pageHide: boolean;
  readonly visibilityHide: boolean;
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
  isWheelStepAttached(): boolean;
  isKeyReleaseAttached(): boolean;
  isPointerCancelAttached(): boolean;
  isPageHideAttached(): boolean;
  isVisibilityHideAttached(): boolean;
}

const KEYDOWN_OPTIONS = { capture: true } as const;
const WHEEL_ADD_OPTIONS = { capture: true, passive: false } as const;
const WHEEL_REMOVE_OPTIONS = { capture: true } as const;
const KEYUP_OPTIONS = { capture: true } as const;
const POINTERDOWN_ADD_OPTIONS = { capture: true, passive: true } as const;
const POINTERDOWN_REMOVE_OPTIONS = { capture: true } as const;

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
  const pointerDownListener: EventListener = (event) => {
    handlers.onPointerDown?.(event);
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

  let keyDownAttached = false;
  let wheelStepAttached = false;
  let keyReleaseAttached = false;
  let pointerCancelAttached = false;
  let pageHideAttached = false;
  let visibilityHideAttached = false;
  let disposed = false;

  const sync = (state: GestureListenerState) => {
    if (disposed) return;

    const wantKeyDown = state.enabled;
    const wantWheelStep = state.enabled && state.wheelStep;
    const wantKeyRelease = state.enabled && state.keyRelease;
    const wantPointerCancel =
      state.enabled && state.pointerCancel && handlers.onPointerDown !== undefined;
    const wantPageHide = state.enabled && state.pageHide;
    const wantVisibilityHide = state.enabled && state.visibilityHide;

    if (wantKeyDown !== keyDownAttached) {
      if (wantKeyDown) {
        win.addEventListener("keydown", keyDownListener, KEYDOWN_OPTIONS);
      } else {
        win.removeEventListener("keydown", keyDownListener, KEYDOWN_OPTIONS);
      }
      keyDownAttached = wantKeyDown;
    }

    if (wantWheelStep !== wheelStepAttached) {
      if (wantWheelStep) {
        win.addEventListener("wheel", wheelListener, WHEEL_ADD_OPTIONS);
      } else {
        win.removeEventListener("wheel", wheelListener, WHEEL_REMOVE_OPTIONS);
      }
      wheelStepAttached = wantWheelStep;
    }

    if (wantKeyRelease !== keyReleaseAttached) {
      if (wantKeyRelease) {
        win.addEventListener("keyup", keyUpListener, KEYUP_OPTIONS);
        win.addEventListener("blur", blurListener);
      } else {
        win.removeEventListener("keyup", keyUpListener, KEYUP_OPTIONS);
        win.removeEventListener("blur", blurListener);
      }
      keyReleaseAttached = wantKeyRelease;
    }

    if (wantPointerCancel !== pointerCancelAttached) {
      if (wantPointerCancel) {
        win.addEventListener("pointerdown", pointerDownListener, POINTERDOWN_ADD_OPTIONS);
      } else {
        win.removeEventListener("pointerdown", pointerDownListener, POINTERDOWN_REMOVE_OPTIONS);
      }
      pointerCancelAttached = wantPointerCancel;
    }

    if (wantPageHide !== pageHideAttached) {
      if (wantPageHide) {
        win.addEventListener("pagehide", pageHideListener);
      } else {
        win.removeEventListener("pagehide", pageHideListener);
      }
      pageHideAttached = wantPageHide;
    }

    if (wantVisibilityHide !== visibilityHideAttached) {
      if (wantVisibilityHide) {
        doc.addEventListener("visibilitychange", visibilityChangeListener);
      } else {
        doc.removeEventListener("visibilitychange", visibilityChangeListener);
      }
      visibilityHideAttached = wantVisibilityHide;
    }
  };

  const dispose = () => {
    if (disposed) return;
    sync({
      enabled: false,
      wheelStep: false,
      keyRelease: false,
      pointerCancel: false,
      pageHide: false,
      visibilityHide: false,
    });
    disposed = true;
  };

  return {
    sync,
    dispose,
    isKeyDownAttached: () => keyDownAttached,
    isWheelStepAttached: () => wheelStepAttached,
    isKeyReleaseAttached: () => keyReleaseAttached,
    isPointerCancelAttached: () => pointerCancelAttached,
    isPageHideAttached: () => pageHideAttached,
    isVisibilityHideAttached: () => visibilityHideAttached,
  };
}
