import { isEditableTarget, type KeyEventTargetLike } from "./editable-target";
import type { FrameGestureToggleResponse, OutgoingGestureRelay } from "./frame-relay";
import type { GestureListenerManager, GestureListenerState } from "./gesture-listeners";
import {
  isKeybindKey,
  isKeybindRelease,
  isStandaloneModifierKeybind,
  type Keybind,
  matchesKeybind,
} from "./keybind";
import type { PlaybackOverrideStartOptions } from "./playback-override";
import type { ActivationMode } from "./settings-schema";
import {
  createWheelStepper,
  getKeyStepDirection,
  type SpeedStepDirection,
  stepSpeed,
  type WheelStepper,
} from "./speed-step";

export type GestureModeState =
  | { readonly kind: "idle" }
  | { readonly kind: "local-hold"; readonly keybind: Keybind; readonly gestureSpeed: number | null }
  | { readonly kind: "outgoing-hold"; readonly keybind: Keybind }
  | { readonly kind: "remote-hold"; readonly gestureSpeed: number | null }
  | { readonly kind: "toggled" };

export type PendingToggleKeyState =
  | { readonly kind: "none" }
  | { readonly kind: "modifier-tap"; readonly keybind: Keybind }
  | { readonly kind: "swallow-release"; readonly code: string };

export interface GestureControllerConfig {
  readonly activationMode: ActivationMode;
  readonly playbackSpeed: number;
  readonly keybind: Keybind | null;
  readonly disabled: boolean;
}

export interface GestureControllerOverride {
  start(options?: PlaybackOverrideStartOptions): boolean;
  stop(): void;
  sync(): void;
}

export interface GestureControllerDeps {
  readonly initialConfig: GestureControllerConfig;
  readonly override: GestureControllerOverride;
  readonly relay: OutgoingGestureRelay;
  readonly listeners: Pick<GestureListenerManager, "sync">;
  readonly canRelayToOtherFrames: () => boolean;
  readonly onSpeedDisplayChange?: (speed: number) => void;
  readonly onStopRemoteHold?: () => void;
  readonly onLocalToggleStarted?: () => void;
  readonly isEditableTarget?: (event: KeyEventTargetLike) => boolean;
  readonly wheelStepper?: WheelStepper;
}

export interface GestureController {
  onKeyDown(event: KeyboardEvent): void;
  onWheel(event: WheelEvent): void;
  onKeyUp(event: KeyboardEvent): void;
  onPointerDown(event: Event): void;
  onBlur(): void;
  onPageHide(): void;
  onVisibilityChange(hidden: boolean): void;
  setActivationMode(mode: ActivationMode): void;
  setKeybind(keybind: Keybind | null): void;
  setPlaybackSpeed(speed: number): void;
  setDisabled(disabled: boolean): void;
  startRemoteHold(options?: { readonly holdDelayMs?: number }): boolean;
  stepRemoteHold(direction: SpeedStepDirection, steps?: number): void;
  stopRemoteHold(): void;
  toggleRemote(options: { readonly onlyStopIfActive: boolean }): FrameGestureToggleResponse;
  stopAll(): void;
  getEffectiveSpeed(): number;
  getPlaybackSpeed(): number;
  getModeState(): GestureModeState;
  getPendingKeyState(): PendingToggleKeyState;
  hasLocalHold(): boolean;
  isToggled(): boolean;
}

export function deriveGestureListenerState(
  disabled: boolean,
  modeState: GestureModeState,
  pendingKey: PendingToggleKeyState,
): GestureListenerState {
  if (disabled) {
    return {
      enabled: false,
      wheelStep: false,
      keyRelease: false,
      pointerCancel: false,
      pageHide: false,
      visibilityHide: false,
    };
  }

  const isHoldOrigin = modeState.kind === "local-hold" || modeState.kind === "outgoing-hold";
  const isHoldAny = isHoldOrigin || modeState.kind === "remote-hold";
  const hasPendingKey = pendingKey.kind !== "none";

  return {
    enabled: true,
    wheelStep: isHoldOrigin,
    keyRelease: isHoldOrigin || hasPendingKey,
    pointerCancel: pendingKey.kind === "modifier-tap",
    pageHide: isHoldAny || modeState.kind === "toggled",
    visibilityHide: isHoldAny || hasPendingKey,
  };
}

function consumeShortcut(event: KeyboardEvent): void {
  event.preventDefault();
  event.stopImmediatePropagation();
}

export function createGestureController(deps: GestureControllerDeps): GestureController {
  const wheelStepper = deps.wheelStepper ?? createWheelStepper();
  const checkEditableTarget = deps.isEditableTarget ?? isEditableTarget;

  let config: GestureControllerConfig = { ...deps.initialConfig };
  let modeState: GestureModeState = { kind: "idle" };
  let pendingKey: PendingToggleKeyState = { kind: "none" };

  const syncListeners = () => {
    deps.listeners.sync(deriveGestureListenerState(config.disabled, modeState, pendingKey));
  };

  const getEffectiveSpeed = (): number => {
    if (
      (modeState.kind === "local-hold" || modeState.kind === "remote-hold") &&
      modeState.gestureSpeed !== null
    ) {
      return modeState.gestureSpeed;
    }
    return config.playbackSpeed;
  };

  const stopLocalAndOutgoingHold = () => {
    const previous = modeState;
    if (previous.kind === "local-hold" || previous.kind === "outgoing-hold") {
      modeState = { kind: "idle" };
    }
    wheelStepper.reset();
    if (previous.kind === "local-hold") {
      deps.override.stop();
    }
    deps.relay.stop();
    syncListeners();
  };

  const stopAllHolds = () => {
    const previous = modeState;
    if (
      previous.kind === "local-hold" ||
      previous.kind === "outgoing-hold" ||
      previous.kind === "remote-hold"
    ) {
      modeState = { kind: "idle" };
    }
    wheelStepper.reset();
    if (previous.kind === "remote-hold") {
      deps.onStopRemoteHold?.();
      deps.override.stop();
    } else if (previous.kind === "local-hold") {
      deps.override.stop();
    }
    deps.relay.stop();
    syncListeners();
  };

  const stopAll = () => {
    modeState = { kind: "idle" };
    pendingKey = { kind: "none" };
    wheelStepper.reset();
    deps.onStopRemoteHold?.();
    deps.override.stop();
    deps.relay.stop();
    syncListeners();
  };

  const handleToggleTrigger = (event: KeyboardEvent, swallowRelease: boolean) => {
    if (modeState.kind === "toggled") {
      deps.override.stop();
      modeState = { kind: "idle" };
      if (swallowRelease) {
        pendingKey = { kind: "swallow-release", code: event.code };
      }
      syncListeners();
      if (swallowRelease) consumeShortcut(event);
      return;
    }

    if (modeState.kind === "idle") {
      if (deps.override.start({ session: "latched" })) {
        modeState = { kind: "toggled" };
        deps.onLocalToggleStarted?.();
        if (swallowRelease) {
          pendingKey = { kind: "swallow-release", code: event.code };
        }
        syncListeners();
        if (swallowRelease) consumeShortcut(event);
        return;
      }

      if (deps.canRelayToOtherFrames()) {
        void deps.relay.toggle();
      }
    }
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (config.disabled) return;

    if (modeState.kind === "local-hold") {
      if (isKeybindKey(event, modeState.keybind)) {
        consumeShortcut(event);
        return;
      }

      const direction = getKeyStepDirection(event.code);
      if (direction !== 0) {
        const nextSpeed = stepSpeed(getEffectiveSpeed(), direction);
        modeState = { ...modeState, gestureSpeed: nextSpeed };
        deps.onSpeedDisplayChange?.(nextSpeed);
        deps.override.sync();
        consumeShortcut(event);
      }
      return;
    }

    if (modeState.kind === "outgoing-hold") {
      if (deps.relay.isActive()) {
        if (isKeybindKey(event, modeState.keybind)) {
          consumeShortcut(event);
          return;
        }

        const direction = getKeyStepDirection(event.code);
        if (direction !== 0) {
          deps.relay.step(direction);
          consumeShortcut(event);
        }
      }
      return;
    }

    if (config.activationMode === "toggle") {
      if (pendingKey.kind === "swallow-release") {
        if (event.code === pendingKey.code && event.repeat) {
          consumeShortcut(event);
          return;
        }
        pendingKey = { kind: "none" };
        syncListeners();
      }

      if (pendingKey.kind === "modifier-tap") {
        if (event.code === pendingKey.keybind.code && event.repeat) {
          return;
        }
        pendingKey = { kind: "none" };
        syncListeners();
        return;
      }

      if (
        !config.keybind ||
        event.repeat ||
        event.isComposing ||
        !matchesKeybind(event, config.keybind) ||
        checkEditableTarget(event)
      ) {
        return;
      }

      if (isStandaloneModifierKeybind(config.keybind)) {
        pendingKey = { kind: "modifier-tap", keybind: config.keybind };
        syncListeners();
        return;
      }

      handleToggleTrigger(event, true);
      return;
    }

    if (
      !config.keybind ||
      event.repeat ||
      event.isComposing ||
      !matchesKeybind(event, config.keybind) ||
      checkEditableTarget(event)
    ) {
      return;
    }

    if (modeState.kind === "remote-hold") {
      deps.onStopRemoteHold?.();
      deps.override.stop();
      modeState = { kind: "idle" };
    }

    if (deps.override.start({ session: "momentary" })) {
      modeState = { kind: "local-hold", keybind: config.keybind, gestureSpeed: null };
      syncListeners();
      consumeShortcut(event);
      return;
    }

    if (deps.canRelayToOtherFrames()) {
      const outgoingState: GestureModeState = {
        kind: "outgoing-hold",
        keybind: config.keybind,
      };
      modeState = outgoingState;
      const relayStart = deps.relay.start(config.keybind);
      syncListeners();
      void relayStart.finally(() => {
        if (modeState === outgoingState && deps.relay.getHeldKeybind() === undefined) {
          modeState = { kind: "idle" };
        }
        syncListeners();
      });
    }
  };

  const onWheel = (event: WheelEvent) => {
    if (config.disabled) return;

    if (modeState.kind === "local-hold") {
      event.preventDefault();
      event.stopImmediatePropagation();

      const direction = wheelStepper.consume(event);
      if (direction !== 0) {
        const nextSpeed = stepSpeed(getEffectiveSpeed(), direction);
        modeState = { ...modeState, gestureSpeed: nextSpeed };
        deps.onSpeedDisplayChange?.(nextSpeed);
        deps.override.sync();
      }
      return;
    }

    if (modeState.kind === "outgoing-hold" && deps.relay.isActive()) {
      event.preventDefault();
      event.stopImmediatePropagation();

      const direction = wheelStepper.consume(event);
      if (direction !== 0) {
        deps.relay.step(direction);
      }
    }
  };

  const onKeyUp = (event: KeyboardEvent) => {
    if (pendingKey.kind === "swallow-release") {
      if (event.code === pendingKey.code) {
        consumeShortcut(event);
        pendingKey = { kind: "none" };
        syncListeners();
      }
      return;
    }

    if (pendingKey.kind === "modifier-tap") {
      if (event.code === pendingKey.keybind.code) {
        pendingKey = { kind: "none" };
        handleToggleTrigger(event, false);
        syncListeners();
      }
      return;
    }

    if (modeState.kind === "local-hold" && isKeybindRelease(event, modeState.keybind)) {
      consumeShortcut(event);
      stopLocalAndOutgoingHold();
      return;
    }

    if (modeState.kind === "outgoing-hold" && isKeybindRelease(event, modeState.keybind)) {
      if (deps.relay.isActive()) consumeShortcut(event);
      stopLocalAndOutgoingHold();
    }
  };

  const onPointerDown = () => {
    if (pendingKey.kind === "modifier-tap") {
      pendingKey = { kind: "none" };
      syncListeners();
    }
  };

  const onBlur = () => {
    let changed = false;
    if (pendingKey.kind !== "none") {
      pendingKey = { kind: "none" };
      changed = true;
    }
    if (modeState.kind === "local-hold" || modeState.kind === "outgoing-hold") {
      stopLocalAndOutgoingHold();
      return;
    }
    if (changed) syncListeners();
  };

  const onVisibilityChange = (hidden: boolean) => {
    if (!hidden) return;
    let changed = false;
    if (pendingKey.kind !== "none") {
      pendingKey = { kind: "none" };
      changed = true;
    }
    if (
      modeState.kind === "local-hold" ||
      modeState.kind === "outgoing-hold" ||
      modeState.kind === "remote-hold"
    ) {
      stopAllHolds();
      return;
    }
    if (changed) syncListeners();
  };

  const setActivationMode = (mode: ActivationMode) => {
    if (mode === config.activationMode) return;
    config = { ...config, activationMode: mode };
    stopAll();
  };

  const setKeybind = (keybind: Keybind | null) => {
    config = { ...config, keybind };
    stopAll();
  };

  const setPlaybackSpeed = (speed: number) => {
    config = { ...config, playbackSpeed: speed };
    deps.onSpeedDisplayChange?.(getEffectiveSpeed());
    deps.override.sync();
  };

  const setDisabled = (disabled: boolean) => {
    config = { ...config, disabled };
    if (disabled) {
      stopAll();
    } else {
      syncListeners();
    }
  };

  const startRemoteHold = (options?: { readonly holdDelayMs?: number }): boolean => {
    if (config.disabled) return false;
    if (modeState.kind === "remote-hold" || modeState.kind === "toggled") {
      deps.override.stop();
      modeState = { kind: "idle" };
      pendingKey = { kind: "none" };
    }

    const startOptions: PlaybackOverrideStartOptions =
      options?.holdDelayMs !== undefined
        ? { session: "momentary", holdDelayMs: options.holdDelayMs }
        : { session: "momentary" };

    if (deps.override.start(startOptions)) {
      modeState = { kind: "remote-hold", gestureSpeed: null };
      syncListeners();
      return true;
    }
    syncListeners();
    return false;
  };

  const stepRemoteHold = (direction: SpeedStepDirection, steps?: number) => {
    if (modeState.kind !== "remote-hold") return;
    const nextSpeed = stepSpeed(getEffectiveSpeed(), direction, steps);
    modeState = { kind: "remote-hold", gestureSpeed: nextSpeed };
    deps.onSpeedDisplayChange?.(nextSpeed);
    deps.override.sync();
  };

  const stopRemoteHold = () => {
    if (modeState.kind !== "remote-hold") return;
    deps.override.stop();
    modeState = { kind: "idle" };
    syncListeners();
  };

  const toggleRemote = (options: {
    readonly onlyStopIfActive: boolean;
  }): FrameGestureToggleResponse => {
    if (
      config.disabled ||
      modeState.kind === "local-hold" ||
      modeState.kind === "outgoing-hold" ||
      modeState.kind === "remote-hold"
    ) {
      return { handled: false };
    }

    if (modeState.kind === "toggled") {
      deps.override.stop();
      modeState = { kind: "idle" };
      pendingKey = { kind: "none" };
      syncListeners();
      return { handled: true, active: false };
    }

    if (options.onlyStopIfActive) {
      return { handled: false };
    }

    if (deps.override.start({ session: "latched" })) {
      modeState = { kind: "toggled" };
      syncListeners();
      return { handled: true, active: true };
    }

    return { handled: false };
  };

  syncListeners();

  return {
    onKeyDown,
    onWheel,
    onKeyUp,
    onPointerDown,
    onBlur,
    onPageHide: stopAll,
    onVisibilityChange,
    setActivationMode,
    setKeybind,
    setPlaybackSpeed,
    setDisabled,
    startRemoteHold,
    stepRemoteHold,
    stopRemoteHold,
    toggleRemote,
    stopAll,
    getEffectiveSpeed,
    getPlaybackSpeed: () => config.playbackSpeed,
    getModeState: () => modeState,
    getPendingKeyState: () => pendingKey,
    hasLocalHold: () => modeState.kind === "local-hold",
    isToggled: () => modeState.kind === "toggled",
  };
}
