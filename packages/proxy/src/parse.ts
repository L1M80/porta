/**
 * Checks data that came from a client, another machine or a file.
 *
 * A parser returns a copy with the fields it knows and leaves out the rest. A
 * newer Porta may add optional fields, and nothing unexpected gets any further.
 * `path` says where in the data the value is. It is empty for the data itself.
 */

/** Says where the data is wrong, but never quotes it: it can be private. */
export class ParseError extends Error {}

export type Parser<T> = (value: unknown, path: string) => T;

export type Parsed<P> = P extends Parser<infer T> ? T : never;

export function reject(path: string, expected: string): never {
  throw new ParseError(`${path || "The data"} must be ${expected}`);
}

const inside = (path: string, key: string) => (path ? `${path}.${key}` : key);

/** The engine's own message would quote the text. */
export function parseJson(json: string, name: string): unknown {
  try {
    return JSON.parse(json);
  } catch {
    return reject(name, "JSON");
  }
}

export const anything: Parser<unknown> = (value) => value;

export const text: Parser<string> = (value, path) =>
  typeof value === "string" ? value : reject(path, "text");

export const limitedText =
  (maxLength: number): Parser<string> =>
  (value, path) =>
    typeof value === "string" && value.length <= maxLength
      ? value
      : reject(path, `text of at most ${maxLength} characters`);

export const matching =
  (pattern: RegExp, description: string): Parser<string> =>
  (value, path) =>
    typeof value === "string" && pattern.test(value)
      ? value
      : reject(path, description);

export const timestamp: Parser<string> = (value, path) =>
  typeof value === "string" && !Number.isNaN(Date.parse(value))
    ? value
    : reject(path, "a time");

export const flag: Parser<boolean> = (value, path) =>
  typeof value === "boolean" ? value : reject(path, "true or false");

export const number: Parser<number> = (value, path) =>
  typeof value === "number" && Number.isFinite(value)
    ? value
    : reject(path, "a number");

export const count: Parser<number> = (value, path) =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0
    ? value
    : reject(path, "a whole number");

/** Takes a record, so the compiler asks for every value of the type. */
export const oneOf =
  <T extends string>(values: Record<T, true>): Parser<T> =>
  (value, path) =>
    typeof value === "string" && Object.hasOwn(values, value)
      ? (value as T)
      : reject(path, `one of: ${Object.keys(values).join(", ")}`);

export const list =
  <T>(item: Parser<T>, limit = Infinity): Parser<T[]> =>
  (value, path) =>
    Array.isArray(value) && value.length <= limit
      ? value.map((entry, index) => item(entry, `${path}[${index}]`))
      : reject(
          path,
          limit === Infinity ? "a list" : `a list of at most ${limit}`,
        );

export const optional =
  <T>(parser: Parser<T>): Parser<T | undefined> =>
  (value, path) =>
    value === undefined ? undefined : parser(value, path);

export const nullable =
  <T>(parser: Parser<T>): Parser<T | null> =>
  (value, path) =>
    value === null ? null : parser(value, path);

/**
 * `NoInfer` makes the compiler take `T` from where the parser is used. A field
 * that is missing here is then an error instead of a smaller type.
 */
export const object =
  <T extends object>(
    fields: NoInfer<{ [K in keyof T]-?: Parser<T[K]> }>,
  ): Parser<T> =>
  (value, path) => {
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
      return reject(path, "an object");
    }
    const source = value as Record<string, unknown>;
    const result: Partial<T> = {};
    for (const key of Object.keys(fields) as (keyof T & string)[]) {
      const parsed = fields[key](source[key], inside(path, key));
      if (parsed !== undefined) result[key] = parsed;
    }
    return result as T;
  };

/** An object whose `key` decides which other fields it has. */
export const variant =
  <K extends string, T extends Record<K, string>>(
    key: K,
    kinds: { [V in T[K]]: Parser<Omit<Extract<T, Record<K, V>>, K>> },
  ): Parser<T> =>
  (value, path) => {
    const kind = (value as Record<string, unknown> | null | undefined)?.[key];
    if (typeof kind !== "string" || !Object.hasOwn(kinds, kind)) {
      return reject(
        inside(path, key),
        `one of: ${Object.keys(kinds).join(", ")}`,
      );
    }
    const rest = kinds[kind as T[K]](value, path);
    return { [key]: kind, ...rest } as unknown as T;
  };
