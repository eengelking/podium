/** A time in an Admin table: month, day, hour and minute, or "never". */
export function when(t: number | null): string {
  if (t === null) return "never";
  const d = new Date(t);
  return d.toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
}
