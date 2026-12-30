import { describe, expect, it } from "vitest";
import type { WorkTask } from "../contract";
import {
  layOutTasks,
  NODE_HEIGHT,
  NODE_WIDTH,
  type GraphLayout,
} from "../transforms/taskGraph";

const task = (id: string, ...dependsOn: string[]): WorkTask => ({
  id,
  revision: 1,
  title: id,
  done: false,
  dependsOn,
  paths: [],
});

/** The tasks in each row, from the top. */
const rowsOf = ({ nodes }: GraphLayout<WorkTask>) =>
  [...new Set(nodes.map(({ y }) => y))].map((top) =>
    nodes.filter(({ y }) => y === top).map(({ task }) => task.id),
  );

/** 30 tasks that need up to three earlier ones, always the same for a seed. */
function someTasks(seed: number): WorkTask[] {
  let last = seed;
  const random = (below: number) => {
    last = (last * 16_807) % 2_147_483_647;
    return last % below;
  };
  return Array.from({ length: 30 }, (_, index) => {
    const needs = Array.from(
      { length: index && random(4) },
      () => `T${random(index) + 1}`,
    );
    return task(`T${index + 1}`, ...new Set(needs));
  });
}

describe("layOutTasks", () => {
  it("puts a task below everything that it depends on", () => {
    const layout = layOutTasks([
      task("T1", "T4"),
      task("T2"),
      task("T3", "T1", "T2"),
      task("T4"),
    ]);
    expect(rowsOf(layout).map((row) => row.sort())).toEqual([
      ["T2", "T4"],
      ["T1"],
      ["T3"],
    ]);
  });

  it("only links what depends on each other, not what belongs together", () => {
    const { nodes, links, alone } = layOutTasks([
      task("T1"),
      task("T2", "T1"),
      { ...task("T3"), parentId: "T1" },
    ]);
    expect(links).toMatchObject([{ from: "T1", to: "T2" }]);
    expect(nodes.map(({ task }) => task.id)).toEqual(["T1", "T2"]);
    expect(alone.map(({ id }) => id)).toEqual(["T3"]);
  });

  it.each([1, 2, 3, 4, 5, 6])(
    "covers no task with a link or with another task (graph %i)",
    (seed) => {
      const { width, height, nodes, links } = layOutTasks(someTasks(seed));
      const find = (id: string) => nodes.find(({ task }) => task.id === id)!;
      expect(links.length).toBeGreaterThan(20);

      for (const { task, x, y } of nodes) {
        expect(x).toBeGreaterThanOrEqual(NODE_WIDTH / 2);
        expect(x).toBeLessThanOrEqual(width - NODE_WIDTH / 2);
        expect(y + NODE_HEIGHT).toBeLessThanOrEqual(height);
        for (const other of nodes)
          if (other.task !== task && other.y === y)
            expect(Math.abs(other.x - x)).toBeGreaterThan(NODE_WIDTH);
      }

      for (const { from, to, path } of links) {
        const [start, end] = [find(from), find(to)];
        expect(end.y).toBeGreaterThan(start.y);
        expect(path).toMatch(
          new RegExp(`^M${start.x} ${start.y + NODE_HEIGHT}C`),
        );
        expect(path).toMatch(new RegExp(` ${end.x} ${end.y - 6}$`));
        // Where it goes straight down, it passes a row.
        const passed = [...path.matchAll(/ (\S+) (\d+)V/g)].map(([, x, y]) => ({
          x: Number(x),
          y: Number(y),
        }));
        const between = nodes.filter(({ y }) => y > start.y && y < end.y);
        expect(passed.map(({ y }) => y)).toEqual(
          [...new Set(between.map(({ y }) => y))].sort((a, b) => a - b),
        );
        for (const { x, y } of passed)
          for (const node of between)
            if (node.y === y)
              expect(Math.abs(node.x - x)).toBeGreaterThan(NODE_WIDTH / 2);
      }
    },
  );

  it("comes to an end even with a circle", () => {
    const { nodes, links } = layOutTasks([task("T1", "T2"), task("T2", "T1")]);
    expect(nodes).toHaveLength(2);
    expect(links).toHaveLength(2);
  });
});
