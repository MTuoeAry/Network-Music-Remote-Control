const LAST_MINUTES_KEY = 'nmrc.sleepTimerMinutes.v1';

export function validTimerMinutes(value: number): boolean {
  return Number.isInteger(value) && value >= 1 && value <= 180;
}

export function loadTimerMinutes(): number {
  try {
    const value = Number(localStorage.getItem(LAST_MINUTES_KEY));
    return validTimerMinutes(value) ? value : 30;
  } catch { return 30; }
}

/** A preference is saved only after the desktop confirms setting that duration. */
export function saveTimerMinutes(value: number): void {
  if (!validTimerMinutes(value)) return;
  try { localStorage.setItem(LAST_MINUTES_KEY, String(value)); } catch { /* Optional preference. */ }
}
