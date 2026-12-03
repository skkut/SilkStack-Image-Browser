import React, { useCallback, useEffect, useState } from 'react';
import { Columns2 } from 'lucide-react';
import type { CompareWindowPayload } from '../types';
import { useAiFeaturesEnabled } from '../services/aiFeatureAccess';
import { useSettingsStore } from '../store/useSettingsStore';
import { safeLazy } from '../utils/safeLazy';

/**
 * CompareWindowShell — the host half of the popped-out comparison window
 * (`?compareWindow=true`).
 *
 * The window itself (chrome, overlay, hover split) lives in the closed-source
 * ai-intelligence module, exactly as AlbumsView does. This shell only:
 *  - receives the two-image payload over the `compare-window-ready` handshake,
 *  - applies the theme in this renderer,
 *  - gates the surface on the module + licence,
 *  - routes the window's close request back to the main process.
 *
 * The child renderer has an empty image store, so nothing here reads the
 * library: the payload already carries resolved media URLs.
 */

interface CompareWindowModuleProps {
  left: { name: string; src: string; dimensions?: string };
  right: { name: string; src: string; dimensions?: string };
  onClose?: () => void;
  /** The module asks for the frame its current zoom needs. */
  onRequestWindowSize?: (width: number, height: number) => void;
  /** Last layout used, from the persisted settings. */
  initialMode?: 'overlay' | 'side-by-side';
  /** Persist the layout for the next compare window. */
  onModeChange?: (mode: 'overlay' | 'side-by-side') => void;
}

// Compile-time guarded so an open-source build (no module directory) resolves
// to null and the dynamic import is dead-code eliminated.
const CompareWindowInner = import.meta.env.VITE_AI_FEATURES_AVAILABLE
  ? safeLazy(
      () => import('@ai-images-browser/ai-intelligence'),
      'CompareWindow',
      (mod) =>
        (mod as { CompareWindow?: React.ComponentType<CompareWindowModuleProps> })
          .CompareWindow as React.ComponentType<CompareWindowModuleProps>,
    )
  : null;

/**
 * False until the persisted settings — and with them the licence state — have
 * loaded. Without this the licence gate would flash "not available" for a
 * licensed user while the async Electron settings read is still in flight.
 */
function useSettingsHydrated(): boolean {
  const [hydrated, setHydrated] = useState(() =>
    useSettingsStore.persist.hasHydrated(),
  );

  useEffect(() => {
    if (useSettingsStore.persist.hasHydrated()) {
      setHydrated(true);
      return;
    }
    return useSettingsStore.persist.onFinishHydration(() => setHydrated(true));
  }, []);

  return hydrated;
}

const LoadingState: React.FC<{ label: string }> = ({ label }) => (
  <div className="flex items-center justify-center h-screen bg-gray-950 text-gray-400">
    <div className="flex flex-col items-center gap-3">
      <div className="w-8 h-8 border-2 border-gray-600 border-t-blue-500 rounded-full animate-spin" />
      <span className="text-sm">{label}</span>
    </div>
  </div>
);

const CompareWindowShell: React.FC = () => {
  const [payload, setPayload] = useState<CompareWindowPayload | null>(null);
  const aiFeaturesEnabled = useAiFeaturesEnabled();
  const settingsHydrated = useSettingsHydrated();
  const compareViewMode = useSettingsStore((state) => state.compareViewMode);
  const setCompareViewMode = useSettingsStore((state) => state.setCompareViewMode);

  // Apply theme on mount (same pattern as the viewer and stack windows).
  useEffect(() => {
    const applyTheme = (systemShouldUseDark: boolean) => {
      if (systemShouldUseDark) {
        document.documentElement.classList.add('dark');
        document.documentElement.setAttribute('data-theme', 'dark');
      } else {
        document.documentElement.classList.remove('dark');
        document.documentElement.setAttribute('data-theme', 'light');
      }
    };

    if (window.electronAPI) {
      window.electronAPI.getTheme().then(({ shouldUseDarkColors }) => {
        applyTheme(shouldUseDarkColors);
      });

      const unsubscribe = window.electronAPI.onThemeUpdated(
        ({ shouldUseDarkColors }) => {
          applyTheme(shouldUseDarkColors);
        },
      );

      return () => {
        if (unsubscribe) unsubscribe();
      };
    }

    applyTheme(window.matchMedia('(prefers-color-scheme: dark)').matches);
  }, []);

  // Listen for the payload before asking for it: the reply is a `send` back to
  // this window, so a request made in the same tick as the subscription could
  // otherwise be missed.
  useEffect(() => {
    if (!window.electronAPI?.onCompareWindowUpdate) return;
    const unsubscribe = window.electronAPI.onCompareWindowUpdate((data) => {
      if (data && data.left?.src && data.right?.src) {
        setPayload(data);
      }
    });
    return () => unsubscribe();
  }, []);

  useEffect(() => {
    window.electronAPI?.compareWindowReady?.();
  }, []);

  const handleClose = useCallback(() => {
    if (window.electronAPI?.compareWindowClose) {
      window.electronAPI.compareWindowClose();
    }
    window.close();
  }, []);

  // The module owns the picture geometry and its chrome constants; the host
  // only carries the requested content size to the main process, which grows
  // or shrinks the window around its centre (as the viewer's compact mode
  // does). Stable so the module's request effect is not re-run every render.
  const handleRequestWindowSize = useCallback((width: number, height: number) => {
    window.electronAPI?.setCompareWindowContentSize?.({ width, height });
  }, []);

  if (!payload || !settingsHydrated) {
    return <LoadingState label="Loading comparison…" />;
  }

  if (!aiFeaturesEnabled || !CompareWindowInner) {
    return (
      <div className="flex items-center justify-center h-screen bg-gray-950">
        <div className="flex flex-col items-center gap-2 text-center px-6">
          <Columns2 size={22} className="text-gray-600" />
          <p className="text-sm text-gray-400">Image compare is not available</p>
          <p className="text-xs text-gray-500 max-w-sm">
            Comparing images needs an active licence and the AI features module.
          </p>
        </div>
      </div>
    );
  }

  const Inner = CompareWindowInner;
  return (
    <Inner
      left={payload.left}
      right={payload.right}
      onClose={handleClose}
      onRequestWindowSize={handleRequestWindowSize}
      initialMode={compareViewMode}
      onModeChange={setCompareViewMode}
    />
  );
};

export default CompareWindowShell;
