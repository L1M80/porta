/** Settings of this browser, kept in its storage, and the machines of Porta. */

import { useEffect, useState } from "react";
import type { ModelList } from "../hooks/useModels";
import { useNotifications } from "../hooks/useNotifications";
import type { ClientSettings } from "../types";
import { IconCheck } from "./Icons";
import { MachinesSettings } from "./MachinesSettings";
import { ModelSelect, ModeSelect } from "./ModelSelect";
import { PageHeader } from "./PageHeader";
import { SettingsRow, SettingsSection } from "./SettingsRow";
import { ConfirmDialog } from "./ui/Dialog";
import { Problem } from "./ui/Problem";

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
  const notifications = useNotifications();

  useEffect(() => {
    if (!savedFlash) return;
    const timer = setTimeout(() => setSavedFlash(false), SAVED_MS);
    return () => clearTimeout(timer);
  }, [savedFlash]);

  const save = (patch: Partial<ClientSettings>) => {
    onUpdate(patch);
    setSavedFlash(true);
  };
  const changeNotifications = async (isOn: boolean) => {
    if (await notifications.change(isOn)) setSavedFlash(true);
  };

  return (
    <>
      <PageHeader title="Settings" onMenuToggle={onMenuToggle} onBack={onBack}>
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
              label="On this device"
              description={
                notifications.hint ??
                "When an agent asks something or has finished, also while Porta is closed."
              }
            >
              <span className="hint">{notifications.status}</span>
              <label className="settings-switch">
                <input
                  type="checkbox"
                  checked={notifications.isOn}
                  disabled={!notifications.canChange}
                  onChange={(e) => void changeNotifications(e.target.checked)}
                  aria-label="Notifications on this device"
                />
                <span className="settings-switch-track" />
              </label>
            </SettingsRow>
            {notifications.problem && (
              <Problem>{notifications.problem}</Problem>
            )}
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
          onConfirm={async () => {
            if (notifications.isOn) await notifications.change(false);
            save({
              defaultModel: null,
              defaultPlannerType: "conversational",
              newChatAgent: undefined,
            });
          }}
          onClose={() => setResetting(false)}
        >
          Only the settings of this browser, including its notifications. Chats
          and machines stay.
        </ConfirmDialog>
      )}
    </>
  );
}
