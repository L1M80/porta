import type { ProjectRef } from "./contract/index.js";

interface Named {
  title: string;
  project?: ProjectRef;
}

/** Whether a thread or session has this text in its title or project name. */
export function hasInName({ title, project }: Named, text: string): boolean {
  const wanted = text.toLowerCase();
  return [title, project?.name ?? ""].some((name) =>
    name.toLowerCase().includes(wanted),
  );
}
