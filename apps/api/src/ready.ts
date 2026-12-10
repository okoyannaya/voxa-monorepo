import type { ApiConfig } from "./config/types.js";

export interface ReadinessSnapshot {
  configValid: boolean;
  providerConfigValid: boolean;
  canAcceptConnections: boolean;
}

export type ProviderConfigCheck = (config: ApiConfig) => boolean | Promise<boolean>;

export interface ReadinessController {
  initialize: () => Promise<void>;
  snapshot: () => ReadinessSnapshot;
  isReady: () => boolean;
}

export function createReadiness(
  config: ApiConfig,
  providerConfigCheck: ProviderConfigCheck = () => false,
): ReadinessController {
  let providerConfigValid = false;
  let canAcceptConnections = false;

  return {
    initialize: async () => {
      try {
        providerConfigValid = await providerConfigCheck(config);
      } catch {
        providerConfigValid = false;
      }
      canAcceptConnections = providerConfigValid;
    },
    snapshot: () => ({
      configValid: true,
      providerConfigValid,
      canAcceptConnections,
    }),
    isReady: () => canAcceptConnections,
  };
}
