import { createContext, useContext, useState, type ReactNode } from "react";
import {
  activityResult,
  quoteResult,
  sameSource,
} from "../../../../proxy/src/artifacts.js";
import type {
  Artifact,
  ArtifactSource,
  RunActivity,
  WorkTask,
} from "../../contract";
import type { ThreadState } from "../../transforms/threadState";
import { activeAgents } from "../../transforms/threadTimeline";
import { threadsApi } from "../../api/threads";
import { useAction } from "../../hooks/useAction";
import { useIsMounted } from "../../hooks/useIsMounted";
import { IconFileText } from "../Icons";
import { Dialog } from "../ui/Dialog";
import { Field, TextField } from "../ui/Field";
import { IconButton } from "../ui/IconButton";
import { Problem } from "../ui/Problem";
import { Select } from "../ui/Select";
import { CopyButton } from "../ui/CopyButton";

interface Result {
  source: ArtifactSource;
  kind: Artifact["kind"];
  text: string;
  pin?: Artifact;
}

interface Actions {
  state: ThreadState;
  onQuote: (id: string, quote: string) => void;
  onPinned: (pin: Artifact) => void;
}

const openResult = createContext<((result: Result) => void) | null>(null);
const names = { answer: "Answer", child: "Child result", file: "File change" };

export function ThreadResults({
  children,
  state,
  onQuote,
  onPinned,
}: {
  state: ThreadState | null;
  onQuote?: Actions["onQuote"];
  onPinned: Actions["onPinned"];
  children: ReactNode;
}) {
  const [result, show] = useState<Result>();
  return (
    <openResult.Provider value={state?.artifacts ? show : null}>
      {children}
      {result && state && onQuote && (
        <ResultDialog
          state={state}
          onQuote={onQuote}
          onPinned={onPinned}
          result={result}
          onClose={() => show(undefined)}
        />
      )}
    </openResult.Provider>
  );
}

export function AnswerActions({
  runId,
  text,
}: {
  runId: string;
  text: string;
}) {
  const open = useContext(openResult);
  return (
    open && (
      <IconButton
        icon={<IconFileText size={14} />}
        label="Use answer"
        onClick={() => open({ source: { runId }, text, kind: "answer" })}
      />
    )
  );
}

/** No automatic posts. Only finished file changes and actual child reports have actions. */
export function ActivityActions({ entry }: { entry: RunActivity }) {
  const open = useContext(openResult);
  if (!open) return null;
  const { id: itemId, runId, item } = entry;
  const indices =
    item.kind === "subagent" ? item.agents.map((_, i) => i) : [undefined];
  return indices.map((agentIndex) => {
    const result = activityResult(item, agentIndex);
    if (!result) return null;
    const { childId } = result;
    const label =
      agentIndex !== undefined && item.kind === "subagent"
        ? indices.length === 1
          ? "Use child result"
          : "Use result · " + item.agents[agentIndex].role
        : "Use file change";
    return (
      <button
        key={agentIndex ?? "file"}
        type="button"
        className="text-btn use-result"
        onClick={() =>
          open({ ...result, source: { runId, itemId, agentIndex, childId } })
        }
      >
        <IconFileText size={14} />
        {label}
      </button>
    );
  });
}

function ResultDialog({
  result,
  state,
  onClose,
  onQuote,
  onPinned,
}: Actions & { result: Result; onClose: () => void }) {
  const { source, kind, text, pin } = result;
  const run = state.runs[source.runId];
  const parent = pin?.participantId ?? run?.participantId;
  const agents = activeAgents(state.thread.participants);
  const tasks = state.tasks ?? [];
  const [recipient, choose] = useState(
    agents.find((p) => p.id === parent)?.id ?? "",
  );
  const [target, setTarget] = useState(
    pin?.taskId ?? tasks.find((t) => t.id === run?.taskId)?.id ?? "",
  );
  const [title, setTitle] = useState("");
  const isMounted = useIsMounted();
  const { run: act, busy, problem } = useAction();
  const isNew = target === "new";
  const pinned = state.artifacts?.find(
    (p) => sameSource(p, source) && (p.taskId ?? "") === target,
  );
  const save = () =>
    void act(async () => {
      const { artifact } = await threadsApi.pin(state.thread.id, {
        runId: source.runId,
        itemId: source.itemId,
        agentIndex: source.agentIndex,
        childId: source.childId,
        ...(isNew
          ? { newTask: title.trim() }
          : { taskId: target || undefined }),
      });
      if (!isMounted()) return;
      onClose();
      onPinned(artifact);
    });
  const quote = () => {
    onClose();
    onQuote(recipient, quoteResult(text));
  };
  return (
    <Dialog title={names[kind]} isForm onClose={onClose}>
      <div className="result-preview">
        <pre>{text}</pre>
        <CopyButton text={text} />
      </div>
      <div className="result-options">
        <Field label="Quote in chat">
          <Select
            label="Quote to"
            value={recipient}
            onChange={choose}
            placeholder="Choose an agent"
            options={agents.map((p) => ({
              value: p.id,
              label: p.name,
              note: p.id === parent && kind === "child" ? "Parent" : undefined,
            }))}
          />
        </Field>
        <button
          className="modal-btn modal-btn-secondary"
          disabled={!agents.some((p) => p.id === recipient) || busy}
          onClick={quote}
        >
          Quote
        </button>
      </div>
      <div className="result-options">
        <Field label="Save as artifact">
          <Select
            label="Pin to"
            value={target}
            onChange={setTarget}
            options={[
              { value: "", label: "Thread" },
              { value: "new", label: "New task…" },
              ...tasks.map((task) => ({
                value: task.id,
                label: task.id + " · " + task.title,
              })),
            ]}
          />
        </Field>
        <button
          className="modal-btn modal-btn-primary"
          disabled={
            busy ||
            !!pinned ||
            (isNew
              ? !title.trim()
              : !!target && !tasks.some((t) => t.id === target))
          }
          onClick={save}
        >
          {pinned ? "Pinned" : isNew ? "Create & pin" : "Pin"}
        </button>
      </div>
      {isNew && (
        <TextField
          label="Task title"
          placeholder="Task title"
          maxLength={200}
          value={title}
          onChange={(e) => setTitle(e.target.value)}
        />
      )}
      {problem && <Problem>{problem}</Problem>}
      <div className="modal-actions">
        <button
          type="button"
          className="modal-btn modal-btn-secondary"
          onClick={onClose}
        >
          Close
        </button>
      </div>
    </Dialog>
  );
}

interface ArtifactListProps {
  state: ThreadState;
  onTask: (id: string) => void;
  onRun: (id: string) => void;
}

function ArtifactTitle({ pin, threadId }: { pin: Artifact; threadId: string }) {
  const isMounted = useIsMounted();
  const open = useContext(openResult);
  const { run: act, busy, problem } = useAction();
  return (
    <>
      <button
        type="button"
        className="artifact-title"
        disabled={busy}
        onClick={() =>
          void act(async () => {
            const { text } = await threadsApi.artifact(threadId, pin.id);
            if (isMounted()) open?.({ source: pin, kind: pin.kind, text, pin });
          })
        }
      >
        {pin.title}
      </button>
      {problem && <Problem>{problem}</Problem>}
    </>
  );
}

export function TaskResults({
  state,
  task,
  onInsert,
  busy,
}: {
  state: ThreadState;
  task: WorkTask;
  onInsert?: (id: string) => void;
  busy?: boolean;
}) {
  const pins = state.artifacts?.filter(
    ({ taskId }) =>
      taskId === task.id ||
      (onInsert && taskId && task.dependsOn.includes(taskId)),
  );
  if (!pins?.length) return null;
  return (
    <Field label={onInsert ? "Quote an artifact" : "Artifacts"}>
      {pins.map((pin) =>
        onInsert ? (
          <button
            key={pin.id}
            type="button"
            className="text-btn use-result"
            disabled={busy}
            onClick={() => onInsert(pin.id)}
          >
            {pin.taskId} · {pin.title}
          </button>
        ) : (
          <ArtifactTitle key={pin.id} threadId={state.thread.id} pin={pin} />
        ),
      )}
    </Field>
  );
}

export function ArtifactList({ state, onRun, onTask }: ArtifactListProps) {
  const pins = state.artifacts ?? [];
  const { run: act, busy, problem } = useAction();
  return (
    <div className="artifact-list">
      {problem && <Problem>{problem}</Problem>}
      {!pins.length && (
        <p>Pin an answer, file change or child result to see it here.</p>
      )}
      {pins
        .slice()
        .reverse()
        .map((pin) => {
          const { id, participantId, runId, kind, taskId } = pin;
          const agent = state.thread.participants.find(
            (p) => p.id === participantId,
          );
          const task = state.tasks?.find((t) => t.id === taskId);
          return (
            <article className="artifact" key={id}>
              <div>
                {agent?.name} · {names[kind]}
              </div>
              <ArtifactTitle pin={pin} threadId={state.thread.id} />
              {task && (
                <button className="text-btn" onClick={() => onTask(task.id)}>
                  {task.id} · {task.title}
                </button>
              )}
              <div className="artifact-actions">
                {state.runs[runId] && (
                  <button className="text-btn" onClick={() => onRun(runId)}>
                    View run
                  </button>
                )}
                <button
                  className="text-btn"
                  disabled={busy}
                  onClick={() =>
                    void act(() => threadsApi.unpin(state.thread.id, id))
                  }
                >
                  Unpin
                </button>
              </div>
            </article>
          );
        })}
    </div>
  );
}
