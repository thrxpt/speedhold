import { type ActivationMode, SCALAR_SETTINGS } from "./settings-schema";

export const DEFAULT_CONFIG = {
  playbackSpeed: SCALAR_SETTINGS.playbackSpeed.fallback,
  keybind: SCALAR_SETTINGS.keybind.fallback,
  showIndicator: SCALAR_SETTINGS.showIndicator.fallback,
  activationMode: SCALAR_SETTINGS.activationMode.fallback as ActivationMode,
  disabledHosts: [] as string[],
};
