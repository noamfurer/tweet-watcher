/** Automatic searches run between 06:00 and 23:00 Israel time, every day. */
export const ACTIVE_FROM_HOUR = 6;
export const ACTIVE_UNTIL_HOUR = 23;

export function israelHour(now = new Date()) {
  const hour = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Jerusalem", hour: "2-digit", hour12: false }).format(now);
  return Number(hour) % 24;
}

export function isActiveWindow(now = new Date()) {
  const hour = israelHour(now);
  return hour >= ACTIVE_FROM_HOUR && hour < ACTIVE_UNTIL_HOUR;
}
