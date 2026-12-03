export function parse<T>(row: { json?: unknown }): T {
  return JSON.parse(String(row.json)) as T
}
