import {
  Activity,
  useCallback,
  useId,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import type { WorkPanel } from "../hooks/useWorkPanel";
import { IconX } from "./Icons";
import { PanelDivider } from "./PanelDivider";
import { Modal } from "./ui/Dialog";
import { IconButton } from "./ui/IconButton";

export interface WorkTab {
  id: string;
  label: string;
  /** Preserve unsent edits while inspecting a different tab. */
  keepMounted?: boolean;
  /** Fills the panel and scrolls itself. */
  content: ReactNode;
}

interface Props {
  work: WorkPanel;
  /** In their order. The activity is open until the human takes another one. */
  tabs: [WorkTab, ...WorkTab[]];
  /** The conversation, with its header and the field to write. */
  children: ReactNode;
}

/** A conversation, and the panel with the work of its agents. */
export function WorkLayout({ work, tabs, children }: Props) {
  const { isOpen, isModal, close } = work;
  // Move the same panel between the drawer and the dock. Remounting it
  // when the viewport crosses the breakpoint would discard unsent edits.
  const [panel] = useState(() => {
    const node = document.createElement("div");
    node.style.display = "contents";
    return node;
  });
  const attach = useCallback(
    (parent: HTMLElement | null) => {
      parent?.append(panel);
    },
    [panel],
  );
  // A fold is not a cancellation of an edit. Wait for the first visit before
  // mounting a tab that can have a draft.
  const [keep, setKeep] = useState(false);
  if (
    !keep &&
    isOpen &&
    tabs.some((tab) => tab.id === work.tab && tab.keepMounted)
  )
    setKeep(true);
  return (
    <div className="work-layout">
      <div className="work-main">{children}</div>
      {(isOpen || keep) && (
        <Activity mode={isOpen ? "visible" : "hidden"}>
          {isModal ? (
            <Modal className="work-drawer" label="Work" onClose={close}>
              <div className="work-panel" ref={attach} />
            </Modal>
          ) : (
            <>
              <PanelDivider panel="work-panel" />
              <aside
                className="work-panel"
                id="work-panel"
                aria-label="Work"
                ref={attach}
              />
            </>
          )}
          {createPortal(<Panel work={work} tabs={tabs} />, panel)}
        </Activity>
      )}
    </div>
  );
}

const STEPS: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1 };

function Panel({ work, tabs }: Omit<Props, "children">) {
  const id = useId();
  const open = tabs.find((tab) => tab.id === work.tab) ?? tabs[0];

  const handleKeyDown = ({ key, currentTarget }: KeyboardEvent) => {
    if (!(key in STEPS)) return;
    const next = (tabs.indexOf(open) + STEPS[key] + tabs.length) % tabs.length;
    work.selectTab(tabs[next].id);
    (currentTarget.children[next] as HTMLElement).focus();
  };

  return (
    <>
      <div className="work-header">
        {tabs.length === 1 ? (
          <h2 className="work-title">{open.label}</h2>
        ) : (
          <div
            role="tablist"
            className="work-tabs"
            aria-label="Work"
            onKeyDown={handleKeyDown}
          >
            {tabs.map((tab) => (
              <button
                key={tab.id}
                type="button"
                role="tab"
                className={`work-tab ${tab === open ? "active" : ""}`}
                aria-selected={tab === open}
                aria-controls={id + tab.id}
                tabIndex={tab === open ? undefined : -1}
                onClick={() => work.selectTab(tab.id)}
              >
                {tab.label}
              </button>
            ))}
          </div>
        )}
        <IconButton
          className="sidebar-icon-btn"
          icon={<IconX size={14} />}
          label="Close work"
          onClick={work.close}
        />
      </div>
      {tabs.map(
        (tab) =>
          (tab === open || tab.keepMounted) && (
            <Activity key={tab.id} mode={tab === open ? "visible" : "hidden"}>
              <div
                id={id + tab.id}
                className="work-body"
                role={tabs.length === 1 ? undefined : "tabpanel"}
                aria-label={tabs.length === 1 ? undefined : tab.label}
              >
                {tab.content}
              </div>
            </Activity>
          ),
      )}
    </>
  );
}
