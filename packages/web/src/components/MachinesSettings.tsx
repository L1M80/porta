import { useState, type FormEvent } from "react";
import { agentsApi } from "../api/threads";
import type { AgentInfo, EnvironmentInfo } from "../contract";
import { useAction } from "../hooks/useAction";
import { usePolling } from "../hooks/usePolling";
import { whyUnavailable } from "../utils/agents";
import { MoreAgentsHint } from "./MoreAgentsHint";

const API_BASE = import.meta.env.VITE_API_BASE ?? "";

/** The machines whose agents Porta can use, and how to add one. */
export function MachinesSettings() {
  const { data, refresh } = usePolling(agentsApi.environments, 5_000);
  const [name, setName] = useState("");
  const [added, setAdded] = useState<{ name: string; token: string }>();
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
  const remove = (id: string) =>
    void run(async () => {
      await agentsApi.removeEnvironment(id);
      refresh();
    });

  return (
    <div className="settings-section">
      <h2 className="settings-section-title">Machines</h2>
      {data?.problem && (
        <div className="thread-notice" role="alert">
          {data.problem}
        </div>
      )}
      {data?.environments.map((environment) => (
        <Machine
          key={environment.id}
          environment={environment}
          onRemove={() => remove(environment.id)}
        />
      ))}
      <form className="settings-row" onSubmit={add}>
        <div className="settings-row-info">
          <label className="settings-row-label" htmlFor="machine-name">
            Add a machine
          </label>
          <span className="settings-row-desc">
            Its agents and their sessions become available here. The machine
            connects to this server, so it needs no open port.
          </span>
        </div>
        <div className="field-row">
          <input
            id="machine-name"
            type="text"
            className="text-field"
            placeholder="Name"
            maxLength={60}
            value={name}
            onChange={({ target }) => setName(target.value)}
          />
          <button
            type="submit"
            className="thread-btn primary"
            disabled={busy || !name.trim()}
          >
            Add
          </button>
        </div>
      </form>
      {problem && (
        <div className="thread-notice" role="alert">
          {problem}
        </div>
      )}
      {added && (
        <div className="machine-setup">
          <span>
            On {added.name}, add these lines to the .env file of Porta and run{" "}
            <code>pnpm connect</code>. The token is shown only once.
          </span>
          <pre>
            {`PORTA_CONNECT_URL=${API_BASE || window.location.origin}\nPORTA_CONNECT_TOKEN=${added.token}`}
          </pre>
          <span className="thread-hint">
            Use an address of this server that {added.name} can reach.
          </span>
        </div>
      )}
    </div>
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
    <div className="settings-row">
      <div className="settings-row-info">
        <span className="settings-row-label">{name}</span>
        {!connected && <span className="settings-row-desc">Not connected</span>}
        {connected &&
          agents.map((agent) => (
            <span key={agent.adapterId} className="settings-row-desc">
              {agent.name}
              {agent.version && ` ${agent.version}`}:{" "}
              {problemOf(agent) ?? "Ready"}
            </span>
          ))}
        {connected && <MoreAgentsHint environments={[environment]} />}
      </div>
      {kind === "remote" && (
        <button
          type="button"
          className="thread-btn danger"
          onClick={() => {
            const question = `Remove ${name}? Its token stops working. Its agents can no longer answer in their threads, even if you add the machine again. You then have to invite them again.`;
            if (window.confirm(question)) onRemove();
          }}
        >
          Remove
        </button>
      )}
    </div>
  );
}
