import { useCallback, useEffect, useRef, useState } from "react";
import type { Voice } from "../hooks/useVoice";
import { appVersion } from "../lib/appVersion";
import { DEFAULT_CHAT_FONT_SIZE, DEFAULT_COMPOSER_FONT_SIZE } from "../lib/fontSize";
import type { Settings } from "../types";
import { CogIcon } from "./CogIcon";
import { CostRates } from "./CostRates";
import { FontFamilySelect } from "./FontFamilySelect";
import { FontSizeStepper } from "./FontSizeStepper";
import { OpenLogsButton } from "./OpenLogsButton";
import { SegmentedChoice } from "./SegmentedChoice";
import { ShortcutsDialog } from "./ShortcutsDialog";
import { VoiceSetting } from "./VoiceSetting";

/** Props for {@link SettingsMenu}. */
export type SettingsMenuProps = {
  settings: Settings;
  onChange: (settings: Settings) => void;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The voice session, for the dictation setting and the model's state. */
  voice: Voice;
};

/**
 * Renders the settings dropdown.
 *
 * Closes on Escape or on a click outside the panel. The open state is owned by
 * the caller so the slash menu can open it too.
 *
 * @param props - The current settings, a change handler, and the open state.
 * @returns The rendered menu.
 */
export function SettingsMenu({ settings, onChange, open, onOpenChange, voice }: SettingsMenuProps) {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [version, setVersion] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    void appVersion()
      .then((value) => {
        if (!cancelled) setVersion(value);
      })
      .catch(() => setVersion(null));
    return () => {
      cancelled = true;
    };
  }, []);

  /**
   * Shows the shortcut list, and puts the panel away behind it.
   *
   * The panel closes because its own keyboard handling is registered while it
   * is open, and a focus trap inside a focus trap fights itself.
   */
  const showShortcuts = useCallback(() => {
    setShortcutsOpen(true);
    onOpenChange(false);
  }, [onOpenChange]);

  /** Puts the shortcut list away, and the keyboard back on the cog. */
  const hideShortcuts = useCallback(() => {
    setShortcutsOpen(false);
    triggerRef.current?.focus();
  }, []);

  useEffect(() => {
    if (!open) return;

    const controls = (): HTMLElement[] => {
      const panel = panelRef.current;
      if (!panel) return [];
      return Array.from(
        panel.querySelectorAll<HTMLElement>("button:not([disabled]), select:not([disabled])"),
      );
    };

    controls()[0]?.focus();

    const closeOnOutsideClick = (event: PointerEvent): void => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) onOpenChange(false);
    };

    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === "Escape") {
        onOpenChange(false);
        return;
      }
      if (event.key !== "Tab") return;

      const focusable = controls();
      if (focusable.length === 0) return;
      const current = focusable.indexOf(document.activeElement as HTMLElement);
      const step = event.shiftKey ? -1 : 1;
      const next = (current + step + focusable.length) % focusable.length;
      focusable[next]?.focus();
      event.preventDefault();
      event.stopPropagation();
    };

    document.addEventListener("pointerdown", closeOnOutsideClick);
    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("pointerdown", closeOnOutsideClick);
      document.removeEventListener("keydown", onKeyDown, true);
    };
  }, [open, onOpenChange]);

  return (
    <div className="settings" ref={rootRef}>
      <button
        type="button"
        className={open ? "settings-trigger active" : "settings-trigger"}
        ref={triggerRef}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label="Settings"
        title="Settings"
        onClick={() => onOpenChange(!open)}
      >
        <CogIcon />
      </button>
      {open && (
        <div
          className="settings-panel"
          role="dialog"
          aria-label="Settings"
          ref={panelRef}
          tabIndex={-1}
        >
          <SegmentedChoice
            label="Enter key"
            value={settings.enterBehaviour}
            options={[
              { value: "send", label: "Sends" },
              { value: "newline", label: "New line" },
            ]}
            onSelect={(enterBehaviour) => onChange({ ...settings, enterBehaviour })}
          />
          <SegmentedChoice
            label="Theme"
            value={settings.theme}
            options={[
              { value: "dark", label: "Dark" },
              { value: "light", label: "Light" },
            ]}
            onSelect={(theme) => onChange({ ...settings, theme })}
          />
          <SegmentedChoice
            label="Startup service"
            value={settings.defaultBackend}
            options={[
              { value: "ask", label: "Ask" },
              { value: "claude", label: "Claude Code" },
              { value: "opencode", label: "OpenCode" },
            ]}
            onSelect={(defaultBackend) => onChange({ ...settings, defaultBackend })}
          />
          <FontSizeStepper
            label="Composer text"
            value={settings.composerFontSize}
            defaultValue={DEFAULT_COMPOSER_FONT_SIZE}
            onChange={(composerFontSize) => onChange({ ...settings, composerFontSize })}
          />
          <FontSizeStepper
            label="Chat text"
            value={settings.chatFontSize}
            defaultValue={DEFAULT_CHAT_FONT_SIZE}
            onChange={(chatFontSize) => onChange({ ...settings, chatFontSize })}
          />
          <FontFamilySelect
            kind="code"
            label="Code font"
            value={settings.fontFamily}
            onChange={(fontFamily) => onChange({ ...settings, fontFamily })}
          />
          <FontFamilySelect
            kind="app"
            label="App font"
            value={settings.appFontFamily}
            onChange={(appFontFamily) => onChange({ ...settings, appFontFamily })}
          />
          <SegmentedChoice
            label="Edit diffs"
            value={settings.diffSideBySide ? "side-by-side" : "unified"}
            options={[
              { value: "side-by-side", label: "Side by side" },
              { value: "unified", label: "One column" },
            ]}
            onSelect={(choice) =>
              onChange({ ...settings, diffSideBySide: choice === "side-by-side" })
            }
          />
          <p className="settings-note">
            Two columns are used only where there is room for them. A card too narrow for this
            patch, or lines too long to give a column to, is drawn as one column whatever this says.
          </p>
          <CostRates settings={settings} onChange={onChange} />
          <p className="settings-note">
            Claude Code prices Anthropic's own models itself, and that figure is the one shown. A
            model served through something else has no published price, so it is costed here from
            the tokens spent — at these rates, and shown as an estimate. Left blank, such a session
            reports its cost as unknown.
          </p>
          <VoiceSetting
            enabled={settings.voiceEnabled}
            onEnabledChange={(voiceEnabled) => onChange({ ...settings, voiceEnabled })}
            voice={voice}
          />
          <SegmentedChoice
            label="Node lookup"
            value={settings.nodeVersionManager ? "on" : "off"}
            options={[
              { value: "off", label: "PATH only" },
              { value: "on", label: "Ask fnm/nvm" },
            ]}
            onSelect={(choice) => onChange({ ...settings, nodeVersionManager: choice === "on" })}
          />
          <p className="settings-note">
            Started from the Start menu, the app inherits Windows' environment rather than your
            shell profile, so node can be missing even when fnm or nvm is installed. This asks that
            manager where node is, and does nothing when node is already on PATH.
          </p>
          <button type="button" className="settings-open" onClick={showShortcuts}>
            Keyboard shortcuts
          </button>
          <OpenLogsButton className="settings-open" label="View logs" />
          {version !== null && <p className="settings-version">terminice {version}</p>}
          <p className="settings-note">Settings are stored in ~/.config/terminice-settings.json.</p>
        </div>
      )}
      {shortcutsOpen && <ShortcutsDialog onClose={hideShortcuts} />}
    </div>
  );
}
