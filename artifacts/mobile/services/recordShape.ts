/**
 * Records come from other devices through the server, which stores whatever
 * JSON object it is sent. One incomplete record must not break every screen
 * that lists it, so each one is checked before it is kept: lists and texts the
 * screens rely on are filled in when missing, and a record without an id or
 * with a value the screens cannot show (`allowed`) is left out.
 */
export function repairRecord<T>(
  payload: unknown,
  shape: {
    lists?: readonly string[];
    texts?: readonly string[];
    allowed?: Readonly<Record<string, readonly string[]>>;
  },
): T | null {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return null;
  const record: Record<string, unknown> = { ...(payload as Record<string, unknown>) };
  if (typeof record.id !== "string" || !record.id) return null;
  for (const [key, values] of Object.entries(shape.allowed ?? {})) {
    if (!values.includes(record[key] as string)) return null;
  }
  for (const key of shape.lists ?? []) if (!Array.isArray(record[key])) record[key] = [];
  for (const key of shape.texts ?? []) if (typeof record[key] !== "string") record[key] = "";
  return record as T;
}
