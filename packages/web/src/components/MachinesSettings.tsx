import { useState, type FormEvent } from "react";
import { agentsApi } from "../api/threads";
import type { AgentInfo, EnvironmentInfo } from "../contract";
import { useAction } from "../hooks/useAction";
import { usePolling } from "../hooks/usePolling";
import { whyUnavailable } from "../utils/agents";
import { MoreAgentsHint } from "./MoreAgentsHint";
import { SettingsRow, SettingsSection } from "./SettingsRow";
import { ConfirmDialog } from "./ui/Dialog";
import { TextField } from "./ui/Field";
import { Problem } from "./ui/Problem";

const API_BASE = import.meta.env.VITE_API_BASE ?? "";

/** The machines whose agents Porta can use, and how to add one. */
export function MachinesSettings() {
  const { data, refresh } = usePolling(agentsApi.environments, 5_000);
  const [name, setName] = useState("");
  const [added, setAdded] = useState<{ name: string; token: string }>();
  const [removing, setRemoving] = useState<EnvironmentInfo>();
  const { problem, busy, run } = useAction();

  const add = (event: FormEvent) => {
    event.preventDefault();
    void run(async () => {
      const { environment, token } = await agentsApi.addEnvironment({ name });
      setAdded({ name: environment.name, token });
      setName("");
      refresh();
    });
  };
  const remove = async ({ id }: EnvironmentInfo) => {
    await agentsApi.removeEnvironment(id);
    refresh();
  };

  return (
    <SettingsSection title="Machines">
      {data?.problem && <Problem>{data.problem}</Problem>}
      {data?.environments.map((environment) => (
        <Machine
          key={environment.id}
          environment={environment}
          onRemove={() => setRemoving(environment)}
        />
      ))}
      <SettingsRow
        label="Add a machine"
        description="Its agents and their sessions become available here. The machine connects to this server, so it needs no open port."
      >
        <form className="field-row" onSubmit={add}>
          <TextField
            label="Name of the machine"
            placeholder="Name"
            maxLength={60}
            value={name}
            onChange={({ target }) => setName(target.value)}
          />
          <button
            type="submit"
            className="btn primary"
            disabled={busy || !name.trim()}
          >
            Add
          </button>
        </form>
      </SettingsRow>
      {problem && <Problem>{problem}</Problem>}
      {added && (
        <div className="machine-setup">
          <span>
            On {added.name}, add these lines to the .env file of Porta and run{" "}
            <code>pnpm connect</code>. The token is shown only once.
          </span>
          <pre>
            {`PORTA_CONNECT_URL=${API_BASE || window.location.origin}\nPORTA_CONNECT_TOKEN=${added.token}`}
          </pre>
          <span className="hint">
            Use an address of this server that {added.name} can reach.
          </span>
        </div>
      )}
      {removing && (
        <ConfirmDialog
          question={`Remove ${removing.name}?`}
          action="Remove"
          onConfirm={() => remove(removing)}
          onClose={() => setRemoving(undefined)}
        >
          Its token stops working. Its agents can no longer answer in their
          threads, even if you add the machine again. You then have to invite
          them again.
        </ConfirmDialog>
      )}
    </SettingsSection>
  );
}

interface MachineProps {
  environment: EnvironmentInfo;
  onRemove: () => void;
}

function Machine({ environment, onRemove }: MachineProps) {
  const { id: environmentId, name, kind, connected, agents } = environment;
  const problemOf = ({ adapterId }: AgentInfo) =>
    whyUnavailable([environment], { environmentId, adapterId });
  return (
    <SettingsRow
      label={name}
      description={
        connected ? (
          <>
            {agents.map((agent) => (
              <span key={agent.adapterId}>
                {agent.name}
                {agent.version && ` ${agent.version}`}:{" "}
                {problemOf(agent) ?? "Ready"}
              </span>
            ))}
            <MoreAgentsHint environments={[environment]} />
          </>
        ) : (
          "Not connected"
        )
      }
    >
      {kind === "remote" && (
        <button type="button" className="btn danger" onClick={onRemove}>
          Remove
        </button>
      )}
    </SettingsRow>
  );
}
