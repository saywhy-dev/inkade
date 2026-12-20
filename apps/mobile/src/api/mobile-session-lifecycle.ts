import {
  registerMobileLifecycleGenerationProvider,
  registerMobileSessionExpiredHandler,
  registerMobileTokenRevokedHandler,
} from "./mobile-client-factory.ts";
import {
  getMobileLifecycleGeneration,
  getMobileSessionLifecycleController,
  hasMobileUnsyncedLocalWork,
  isMobileLifecycleWriteAllowed,
  reconcileMobileSessionFenceOnStartup,
  resetMobileSessionLifecycleForTesting,
} from "./mobile-session-controller.ts";
import {
  executeSignOutWithLifecycle,
  handleMobileAuthLifecycleEvent,
  handleMobileBootstrapAuthError,
  handleMobileOfflineRecoveryAuthError,
  purgeMobileSessionLocalDataWithLifecycle,
  resumeMobileSessionAfterRelogin,
  switchMobileWorkspaceWithLifecycle,
  type MobileSignOutExecutionOptions,
} from "./mobile-session-transitions.ts";
import {
  registerMobileLifecycleRuntimeHooks,
  type MobileLifecycleRuntimeHooks,
} from "./mobile-session-adapter.ts";

export {
  executeSignOutWithLifecycle,
  getMobileLifecycleGeneration,
  getMobileSessionLifecycleController,
  handleMobileAuthLifecycleEvent,
  handleMobileBootstrapAuthError,
  handleMobileOfflineRecoveryAuthError,
  hasMobileUnsyncedLocalWork,
  isMobileLifecycleWriteAllowed,
  purgeMobileSessionLocalDataWithLifecycle,
  reconcileMobileSessionFenceOnStartup,
  registerMobileLifecycleRuntimeHooks,
  resetMobileSessionLifecycleForTesting,
  resumeMobileSessionAfterRelogin,
  switchMobileWorkspaceWithLifecycle,
  type MobileLifecycleRuntimeHooks,
  type MobileSignOutExecutionOptions,
};

registerMobileLifecycleGenerationProvider(() => getMobileLifecycleGeneration());

registerMobileTokenRevokedHandler(async (context) => {
  if (!context) {
    await purgeMobileSessionLocalDataWithLifecycle();
    return true;
  }
  const outcome = await handleMobileAuthLifecycleEvent(context);
  return outcome.handled;
});

registerMobileSessionExpiredHandler(async (context) => {
  if (!context) return;
  await handleMobileAuthLifecycleEvent(context);
});
