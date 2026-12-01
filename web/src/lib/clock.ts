/** "13:05" (24-hour local time from the API) -> "1:05 PM". */
export function hm(t: string) {
  const [h, m] = t.split(":").map(Number) as [number, number];
  return `${h % 12 || 12}:${String(m).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`;
}
