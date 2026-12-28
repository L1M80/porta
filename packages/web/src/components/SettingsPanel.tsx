/** Settings of this browser, kept in its storage, and the machines of Porta. */

import { useEffect, useState } from "react";
import type { ModelList } from "../hooks/useModels";
import { useNotifications } from "../hooks/useNotifications";
import type { ClientSettings, PlannerType } from "../types";
import { IconCheck, IconChevronLeft } from "./Icons";
import { MachinesSettings } from "./MachinesSettings";
import { SettingsRow, SettingsSection } from "./SettingsRow";
import { IconButton } from "./ui/IconButton";
import { Problem } from "./ui/Problem";

/** How long the page says that something was saved. */
const SAVED_MS = 1500;

/** The value of the choice that leaves the model to Antigravity. */
const NO_MODEL = "__none__";

interface Props {
  settings: ClientSettings;
  onUpdate: (patch: Partial<ClientSettings>) => void;
  /** What Antigravity has. */
  models: ModelList;
  onBack: () => void;
  /** Whether other agents or machines take part. */
  hasMachines?: boolean;
}

export function SettingsPanel({
  settings,
  onUpdate,
  models: { models, failed },
  onBack,
  hasMachines = false,
}: Props) {
  const [savedFlash, setSavedFlash] = useState(false);
  const notifications = useNotifications(settings, onUpdate);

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
  const reset = () => {
    save({ defaultModel: null, defaultPlannerType: "conversational" });
    if (notifications.isOn) void notifications.change(false);
  };

  return (
    <div className="settings-panel">
      <div className="settings-header">
        <IconButton
          className="settings-back-btn"
          icon={<IconChevronLeft size={18} />}
          label="Back to chat"
          onClick={onBack}
        />
        <h1 className="settings-title">Settings</h1>
        <span className={`settings-saved-badge ${savedFlash ? "visible" : ""}`}>
          <IconCheck size={12} /> Saved
        </span>
      </div>

      <div className="settings-body">
        <SettingsSection title="Model">
          <SettingsRow
            label="Default Model"
            description="The model used when you haven't explicitly selected one per-message. Changes apply to new messages only."
          >
            <select
              className="settings-select"
              aria-label="Default Model"
              value={settings.defaultModel ?? NO_MODEL}
              onChange={({ target: { value } }) =>
                save({ defaultModel: value === NO_MODEL ? null : value })
              }
            >
              <option value={NO_MODEL}>Server default</option>
              {failed && <option disabled>⚠ Failed to load models</option>}
              {models.map(
                ({ label, modelOrAlias, supportsImages, isRecommended }) => (
                  <option key={modelOrAlias.model} value={modelOrAlias.model}>
                    {label}
                    {supportsImages ? " [Vision]" : ""}
                    {isRecommended ? " (Recommended)" : ""}
                  </option>
                ),
              )}
            </select>
          </SettingsRow>
        </SettingsSection>

        <SettingsSection title="Planner">
          <SettingsRow
            label="Default Mode"
            description="Fast gives direct single-step responses. Plan uses a multi-step structured approach for complex tasks."
          >
            <select
              className="settings-select"
              aria-label="Default Mode"
              value={settings.defaultPlannerType}
              onChange={({ target }) =>
                save({ defaultPlannerType: target.value as PlannerType })
              }
            >
              <option value="conversational">Fast</option>
              <option value="planning">Plan</option>
            </select>
          </SettingsRow>
        </SettingsSection>

        <SettingsSection title="Notifications">
          <SettingsRow
            label="Browser Notifications"
            description={
              notifications.hint ?? "Run completion and approval requests."
            }
          >
            <div className="settings-notification-control">
              <span className="settings-permission-status">
                {notifications.status}
              </span>
              <label className="settings-switch">
                <input
                  type="checkbox"
                  checked={notifications.isOn}
                  disabled={!notifications.canChange}
                  onChange={(e) => void changeNotifications(e.target.checked)}
                  aria-label="Browser Notifications"
                />
                <span className="settings-switch-track" />
              </label>
            </div>
          </SettingsRow>
          {notifications.problem && <Problem>{notifications.problem}</Problem>}
        </SettingsSection>

        {hasMachines && <MachinesSettings />}

        <button type="button" className="settings-reset-btn" onClick={reset}>
          Reset all settings to defaults
        </button>
      </div>
    </div>
  );
}
