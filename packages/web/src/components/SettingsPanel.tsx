/** Settings of this browser, kept in its storage, and the machines of Porta. */

import { useState, useEffect, useCallback } from "react";
import type { ModelList } from "../hooks/useModels";
import type { ClientSettings } from "../types";
import {
  getBrowserNotificationPermission,
  requestBrowserNotificationPermission,
  type BrowserNotificationPermission,
} from "../utils/browserNotifications";
import { IconCheck } from "./Icons";
import { MachinesSettings } from "./MachinesSettings";
import { ModelSelect, ModeSelect } from "./ModelSelect";
import { PageHeader } from "./PageHeader";
import { SettingsRow, SettingsSection } from "./SettingsRow";
import { ConfirmDialog } from "./ui/Dialog";

/** How long the page says that something was saved. */
const SAVED_MS = 1500;

interface Props {
  settings: ClientSettings;
  onUpdate: (patch: Partial<ClientSettings>) => void;
  /** What Antigravity has. */
  models: ModelList;
  onMenuToggle: () => void;
  onBack: () => void;
  /** False for a server that knows no other agents. */
  hasMachines?: boolean;
}

export function SettingsPanel({
  settings,
  onUpdate,
  models,
  onMenuToggle,
  onBack,
  hasMachines = false,
}: Props) {
  const [savedFlash, setSavedFlash] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [notificationPermission, setNotificationPermission] =
    useState<BrowserNotificationPermission>(
      getBrowserNotificationPermission,
    );

  useEffect(() => {
    const syncPermission = () => {
      setNotificationPermission(getBrowserNotificationPermission());
    };

    window.addEventListener("focus", syncPermission);
    return () => window.removeEventListener("focus", syncPermission);
  }, []);

  useEffect(() => {
    if (
      settings.browserNotificationsEnabled &&
      notificationPermission !== "granted"
    ) {
      onUpdate({ browserNotificationsEnabled: false });
    }
  }, [notificationPermission, onUpdate, settings.browserNotificationsEnabled]);

  const save = useCallback(
    (patch: Partial<ClientSettings>) => {
      onUpdate(patch);
      setSavedFlash(true);
      setTimeout(() => setSavedFlash(false), SAVED_MS);
    },
    [onUpdate],
  );

  const handleNotificationsChange = async (checked: boolean) => {
    if (!checked) return save({ browserNotificationsEnabled: false });
    const permission = await requestBrowserNotificationPermission();
    setNotificationPermission(permission);
    save({ browserNotificationsEnabled: permission === "granted" });
  };

  const notificationsChecked =
    settings.browserNotificationsEnabled &&
    notificationPermission === "granted";
  const notificationsDisabled = notificationPermission === "unsupported";
  const notificationStatus =
    notificationPermission === "unsupported"
      ? "Unsupported"
      : notificationPermission === "denied"
        ? "Blocked"
        : notificationsChecked
          ? "On"
          : "Off";

  return (
    <>
      <PageHeader
        title="Settings"
        onMenuToggle={onMenuToggle}
        onBack={onBack}
      >
        <span className={`settings-saved-badge ${savedFlash ? "visible" : ""}`}>
          <IconCheck size={12} /> Saved
        </span>
      </PageHeader>

      <div className="settings-panel">
        <div className="settings-body">
          <SettingsSection title="Antigravity">
            <SettingsRow
              label="Default model"
              description="For messages where you do not choose another one."
            >
              <ModelSelect
                allowsUsual
                list={models}
                value={settings.defaultModel}
                onChange={(defaultModel) => save({ defaultModel })}
              />
            </SettingsRow>
            <SettingsRow
              label="Default mode"
              description="Fast answers in one step. Plan works out the steps of a complex task first."
            >
              <ModeSelect
                value={settings.defaultPlannerType}
                onChange={(defaultPlannerType) => save({ defaultPlannerType })}
              />
            </SettingsRow>
          </SettingsSection>

          <SettingsSection title="Notifications">
            <SettingsRow
              label="Browser Notifications"
              description="Run completion and approval requests."
            >
              <span className="hint">{notificationStatus}</span>
              <label className="settings-switch">
                <input
                  type="checkbox"
                  checked={notificationsChecked}
                  disabled={notificationsDisabled}
                  onChange={(e) => {
                    void handleNotificationsChange(e.target.checked);
                  }}
                  aria-label="Browser Notifications"
                />
                <span className="settings-switch-track" />
              </label>
            </SettingsRow>
          </SettingsSection>

          {hasMachines && <MachinesSettings />}

          <button
            type="button"
            className="btn danger"
            onClick={() => setResetting(true)}
          >
            Reset all settings to defaults
          </button>
        </div>
      </div>

      {resetting && (
        <ConfirmDialog
          question="Reset all settings?"
          action="Reset"
          onConfirm={async () =>
            save({
              defaultModel: null,
              defaultPlannerType: "conversational",
              browserNotificationsEnabled: false,
              newChatAgent: undefined,
            })
          }
          onClose={() => setResetting(false)}
        >
          Only the settings of this browser. Chats and machines stay.
        </ConfirmDialog>
      )}
    </>
  );
}
