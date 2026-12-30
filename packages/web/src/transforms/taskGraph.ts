/**
 * Puts every task below all that it depends on, and finds a way for each link.
 * Tasks in the same row do not wait for each other.
 */

import type { WorkTask } from "../contract";

export const NODE_WIDTH = 108;
export const NODE_HEIGHT = 58;
const ROW_GAP = 36;
const GAP = 10;
/** A link that passes a row has a place of its own there, beside the tasks. */
const LANE_WIDTH = 8;
/** What the tip of a link needs above a task. */
const TIP = 6;
/** Each pass brings tasks nearer to what they are linked with. */
const PASSES = 4;

export interface GraphLayout<T extends WorkTask> {
  width: number;
  height: number;
  /** Row by row. `x` is the middle of a task, and `y` its top. */
  nodes: { task: T; x: number; y: number }[];
  /** `to` depends on `from`. The path is for an SVG. */
  links: { from: string; to: string; path: string }[];
  /** Tasks without any link. */
  alone: T[];
}

/** A place in a row, for a task or for a link that only passes. */
interface Cell<T> {
  task?: T;
  width: number;
  x: number;
  above: Set<Cell<T>>;
  below: Set<Cell<T>>;
}

const middle = <T>(cells: Set<Cell<T>>): number =>
  [...cells].reduce((sum, { x }) => sum + x, 0) / cells.size;

const widthOf = <T>(row: Cell<T>[]): number =>
  row.reduce((sum, { width }) => sum + width + GAP, -GAP);

/** Puts the cells of a row beside each other, around 0. */
function place<T>(row: Cell<T>[]): void {
  let left = -widthOf(row) / 2;
  for (const cell of row) {
    cell.x = left + cell.width / 2;
    left += cell.width + GAP;
  }
}

export function layOutTasks<T extends WorkTask>(tasks: T[]): GraphLayout<T> {
  const byId = new Map(tasks.map((task) => [task.id, task]));
  const needsOf = ({ dependsOn }: WorkTask) =>
    dependsOn.filter((id) => byId.has(id));
  const linked = new Set(
    tasks.flatMap((task) => {
      const needs = needsOf(task);
      return needs.length > 0 ? [task.id, ...needs] : [];
    }),
  );

  const rowById = new Map<string, number>();
  const rowOf = (id: string): number => {
    const known = rowById.get(id);
    if (known !== undefined) return known;
    // The server lets in no circle. This only keeps one from going on forever.
    rowById.set(id, 0);
    const needs = needsOf(byId.get(id)!);
    const row = Math.max(0, ...needs.map((need) => rowOf(need) + 1));
    rowById.set(id, row);
    return row;
  };

  const rows: Cell<T>[][] = [];
  const cells = new Map<string, Cell<T>>();
  const cellAt = (row: number, key: string, task?: T): Cell<T> => {
    let cell = cells.get(key);
    if (!cell) {
      const width = task ? NODE_WIDTH : LANE_WIDTH;
      cell = { task, width, x: 0, above: new Set(), below: new Set() };
      cells.set(key, cell);
      while (rows.length <= row) rows.push([]);
      rows[row].push(cell);
    }
    return cell;
  };
  for (const task of tasks)
    if (linked.has(task.id)) cellAt(rowOf(task.id), task.id, task);

  const ways = tasks.flatMap((task) =>
    needsOf(task).map((from) => {
      const way = [cells.get(from)!];
      const add = (cell: Cell<T>) => {
        const last = way.at(-1)!;
        last.below.add(cell);
        cell.above.add(last);
        way.push(cell);
      };
      // Links from the same task share their way for as long as they can.
      for (let row = rowOf(from) + 1; row < rowOf(task.id); row++)
        add(cellAt(row, `${from}/${row}`));
      add(cells.get(task.id)!);
      return { from, to: task.id, way };
    }),
  );

  const arrange = (row: Cell<T>[], side: "above" | "below") => {
    const wishes = new Map(
      row.map((cell) => [cell, cell[side].size ? middle(cell[side]) : cell.x]),
    );
    row.sort((a, b) => wishes.get(a)! - wishes.get(b)!);
    place(row);
  };
  rows.forEach(place);
  for (let pass = 0; pass < PASSES; pass++) {
    [...rows].reverse().forEach((row) => arrange(row, "below"));
    rows.forEach((row) => arrange(row, "above"));
  }

  const width = Math.max(0, ...rows.map(widthOf));
  const xOf = (cell: Cell<T>) => Math.round(cell.x + width / 2);
  const topOf = (row: number) => row * (NODE_HEIGHT + ROW_GAP);
  const draw = (way: Cell<T>[], firstRow: number) =>
    way
      .map((cell, index) => {
        const x = xOf(cell);
        const top = topOf(firstRow + index);
        const bottom = top + NODE_HEIGHT;
        if (index === 0) return `M${x} ${bottom}`;
        const bend = top - ROW_GAP / 2;
        const end = cell.task ? top - TIP : top;
        const curve = `C${xOf(way[index - 1])} ${bend} ${x} ${bend} ${x} ${end}`;
        return cell.task ? curve : `${curve}V${bottom}`;
      })
      .join("");

  return {
    width,
    height: Math.max(0, topOf(rows.length) - ROW_GAP),
    nodes: rows.flatMap((row, index) =>
      row.flatMap((cell) =>
        cell.task ? { task: cell.task, x: xOf(cell), y: topOf(index) } : [],
      ),
    ),
    links: ways.map(({ from, to, way }) => ({
      from,
      to,
      path: draw(way, rowOf(from)),
    })),
    alone: tasks.filter(({ id }) => !linked.has(id)),
  };
}
