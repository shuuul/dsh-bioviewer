/**
 * The MolStudio workspace surface: one DSH sidebar tab whose body is
 * `<StudioWorkspace>`.
 *
 * Spec 012 replaces "one sidebar tab per molecule" with "one sidebar tab, N
 * MolStudio tabs". The tab bar, the grid, split view and canvas hibernation all
 * belong to MolStudio; this component only owns the wiring the plugin needs:
 *
 * - **the registry** (`./workspaces.ts`) — the created tab's studio, the active
 *   tab's studio, and the `addTab()` handle agent opens drive;
 * - **engines** — every tab gets `studioOptions={STUDIO_OPTIONS}`, so a tab
 *   opened by the agent has the same embedded wasm as a per-file viewer
 *   (contract 13);
 * - **theme and locale** — the MolStudio tab bar must follow the shell.
 *
 * Loads do **not** use `WorkspaceTabSpec.source` / `initialTabs`. A tab is
 * created empty through the registry and then loaded through `loadIntoStudio`,
 * which keeps payload routing, the label+kind replacement rule and the engine
 * wiring in exactly one place (contracts 9 and 13).
 *
 * Layout contract: the DSH native tab body is a *fixed-height block scroller*,
 * not a flex container (AGENTS contract 5), so the root declares
 * `height: 100%; min-height: 0` and the workspace fills it.
 *
 * @module dsh-bioviewer/client/workspace
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties, ReactElement } from "react";
import { StudioWorkspace } from "@molstudio/react";
import type { StudioWorkspaceHandle, WorkspaceTabSpec } from "@molstudio/react";
import type { MolStudio } from "@molstudio/core";
import { STUDIO_OPTIONS } from "./engines";
import { createDshFileProvider } from "./file-provider";
import { createDshSaveFile } from "./save-file";
import { CloseIcon, ErrorIcon } from "./icons";
import { installStudioLoadGuard } from "./load";
import { useViewerLocale } from "./use-locale";
import { useViewerTheme } from "./use-theme";
import {
  registerWorkspace,
  type WorkspaceHandle,
  type WorkspaceRegistration,
  type WorkspaceTabInfo,
} from "./workspaces";

export interface BioWorkspaceProps {
  /** Session this tab belongs to, so agent opens land in the right workspace. */
  readonly sessionId: string;
}

/**
 * Unique seed-tab ids. `StudioWorkspace` keys its own tabs with `tab-<n>` per
 * mount, so a prefix keeps our id from ever colliding with one it mints.
 */
let initialTabSeq = 0;

/** A `WorkspaceTabSpec` reduced to what the registry mirrors. */
function tabInfo(tab: WorkspaceTabSpec): WorkspaceTabInfo {
  return { id: tab.id, title: tab.title };
}

/**
 * Render the workspace tab and register it for this session.
 *
 * Mounting registers, unmounting disposes (dispatching `bio_open` at an
 * unmounted workspace is what makes it recreate itself).
 */
export function BioWorkspace({ sessionId }: BioWorkspaceProps): ReactElement {
  const workspaceRef = useRef<StudioWorkspaceHandle>(null);
  const registrationRef = useRef<WorkspaceRegistration | null>(null);
  const { locale, onLocaleChange, t: translate } = useViewerLocale();
  const theme = useViewerTheme();
  const [error, setError] = useState<string | null>(null);
  const fileProvider = useMemo(() => createDshFileProvider({ sessionId }), [sessionId]);
  const saveFile = useMemo(() => createDshSaveFile({ sessionId }), [sessionId]);
  // The seeded tab exists only until the first object arrives; it is closed by
  // the registry's first `addTab`, which keeps "one object, one tab" true for
  // agent opens without leaving a blank tab beside the first one.
  const [initialTab] = useState(() => {
    initialTabSeq += 1;
    return { id: `dsh-bioviewer-initial-${initialTabSeq}`, title: translate("workspace.initialTab") };
  });

  useEffect(() => {
    const handle: WorkspaceHandle = {
      addTab: (spec) => {
        const current = workspaceRef.current;
        if (current === null) {
          throw new Error("dsh-bioviewer: the BioViewer workspace is not mounted yet");
        }
        return current.addTab(spec);
      },
      closeTab: (id) => {
        workspaceRef.current?.closeTab(id);
      },
    };
    const registration = registerWorkspace(sessionId, handle, {
      initialTabId: initialTab.id,
      onError: (cause) => {
        setError(cause instanceof Error ? cause.message : String(cause));
      },
    });
    registrationRef.current = registration;
    return () => {
      registrationRef.current = null;
      registration.dispose();
    };
  }, [sessionId, initialTab.id]);

  const handleTabReady = useCallback((tab: WorkspaceTabSpec, studio: MolStudio): void => {
    // The built-in file picker calls studio.loadStructure/loadVolume directly;
    // the guard makes those reloads replace instead of stacking duplicates.
    installStudioLoadGuard(studio);
    registrationRef.current?.tabReady(tabInfo(tab), studio);
  }, []);
  const handleTabClosed = useCallback((tab: WorkspaceTabSpec): void => {
    registrationRef.current?.tabClosed(tabInfo(tab));
  }, []);
  const handleActiveStudioChange = useCallback(
    (studio: MolStudio | null, tab: WorkspaceTabSpec | null): void => {
      registrationRef.current?.activeChange(studio, tab === null ? null : tabInfo(tab));
    },
    [],
  );
  const handleError = useCallback((cause: Error): void => {
    const registration = registrationRef.current;
    if (registration === null) setError(cause.message);
    else registration.reportError(cause);
  }, []);

  return (
    <div style={ROOT_STYLE} data-dsh-bioviewer-root="" data-dsh-bioviewer-surface="workspace">
      <StudioWorkspace
        ref={workspaceRef}
        initialTabs={[initialTab]}
        theme={theme}
        locale={locale}
        onLocaleChange={onLocaleChange}
        fileProvider={fileProvider}
        saveFile={saveFile}
        studioOptions={STUDIO_OPTIONS}
        onTabReady={handleTabReady}
        onTabClosed={handleTabClosed}
        onActiveStudioChange={handleActiveStudioChange}
        onError={handleError}
      />
      {error !== null && (
        <div style={BANNER_STYLE} role="alert">
          <ErrorIcon size={14} />
          <span style={BANNER_TEXT_STYLE}>{error}</span>
          <button
            type="button"
            style={ICON_BUTTON_STYLE}
            aria-label={translate("error.dismiss")}
            title={translate("error.dismiss")}
            onClick={() => setError(null)}
          >
            <CloseIcon size={12} />
          </button>
        </div>
      )}
    </div>
  );
}

/** `StudioWorkspace` fills the tab body; the banner floats above it. */
const ROOT_STYLE: CSSProperties = {
  position: "relative",
  height: "100%",
  minHeight: 0,
  overflow: "hidden",
  background: "var(--dsw-alias-bg-base)",
};

const BANNER_STYLE: CSSProperties = {
  position: "absolute",
  top: 8,
  left: 8,
  right: 8,
  zIndex: 1,
  display: "flex",
  alignItems: "flex-start",
  gap: 8,
  padding: "8px 10px",
  borderRadius: 8,
  border: "1px solid var(--dsw-alias-state-error-primary)",
  background: "var(--dsw-alias-bg-layer-1)",
  color: "var(--dsw-alias-state-error-primary)",
  font: "inherit",
  lineHeight: 1.4,
};

const BANNER_TEXT_STYLE: CSSProperties = {
  flex: "1 1 auto",
  overflowWrap: "anywhere",
};

const ICON_BUTTON_STYLE: CSSProperties = {
  display: "inline-flex",
  alignItems: "center",
  padding: 2,
  border: "none",
  background: "transparent",
  color: "inherit",
  cursor: "pointer",
};
