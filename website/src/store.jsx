// store.jsx - React context that exposes the local state and its settings.
// Subscribes to storage changes (this tab + other tabs) and re-renders on change.
import { createContext, useContext, useEffect, useMemo, useState } from "react";
import {
  connectExtension as connectExtensionPort,
  ensureState,
  getExtensionId,
  resetState,
  saveExtensionId,
  saveState,
  subscribe,
  effectiveSettings
} from "./lib/storage.js";
import { scheduleLocalBackupSave, syncExtrasToExtension } from "./lib/backup.js";

const AppCtx = createContext(null);

// JSON round-trip clone: the state is always JSON-serialisable by design.
function clone(obj) {
  try {
    return JSON.parse(JSON.stringify(obj));
  } catch (e) {
    return obj;
  }
}

export function AppProvider({ children }) {
  const [state, setState] = useState(() => ensureState());
  const [extensionId, setExtensionId] = useState(() => getExtensionId());
  const [extensionStatus, setExtensionStatus] = useState("disconnected");

  useEffect(() => {
    const unsub = subscribe((s) => setState(clone(s)));
    return unsub;
  }, []);

  useEffect(() => {
    const onExtensionIdChange = (event) => {
      if (event.key === "tlr_extension_id") setExtensionId(getExtensionId());
    };
    window.addEventListener("storage", onExtensionIdChange);
    return () => window.removeEventListener("storage", onExtensionIdChange);
  }, []);

  useEffect(() => connectExtensionPort(extensionId, {
    onState: (next) => setState(clone(next)),
    onStatus: setExtensionStatus
  }), [extensionId]);

  useEffect(() => {
    syncExtrasToExtension(undefined).catch(() => {});
    const onExtras = () => {
      syncExtrasToExtension(undefined).catch(() => {});
      scheduleLocalBackupSave();
    };
    window.addEventListener("tlr:extras-changed", onExtras);
    return () => window.removeEventListener("tlr:extras-changed", onExtras);
  }, []);

  const value = useMemo(
    () => ({
      state,
      settings: effectiveSettings(state),
      extensionId,
      extensionStatus,
      connectExtension: (id) => {
        const savedId = saveExtensionId(id);
        if (!savedId) return false;
        setExtensionId(savedId);
        setExtensionStatus("connecting");
        return true;
      },
      // Persist a mutated state object and refresh the view.
      commit: (next) => setState(clone(saveState(next || state))),
      reload: () => setState(clone(ensureState())),
      reset: () => setState(clone(resetState()))
    }),
    [state, extensionId, extensionStatus]
  );

  return <AppCtx.Provider value={value}>{children}</AppCtx.Provider>;
}

export function useApp() {
  const ctx = useContext(AppCtx);
  if (!ctx) throw new Error("useApp must be used within AppProvider");
  return ctx;
}
