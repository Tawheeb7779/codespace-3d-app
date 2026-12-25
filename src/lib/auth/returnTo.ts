/**
 * Where to go once somebody is signed in.
 *
 * A provider sends the browser back to one fixed address, so the page somebody
 * was on their way to has to be remembered across the trip. Kept for this tab
 * only, and used once.
 */
const KEY = 'elvocode.return-to';
const HOME = '/dashboard';

/** Only a path on this site. `//host` and `/\host` leave it. */
export function safePath(value: unknown): string | null {
  if (typeof value !== 'string' || !/^\/(?![/\\])/.test(value)) return null;
  // Browsers drop these inside a URL, which can turn a path into a host.
  // eslint-disable-next-line no-control-regex
  return /[\u0000-\u001f\\]/.test(value) ? null : value;
}

export function rememberReturn(path: string): void {
  try {
    sessionStorage.setItem(KEY, path);
  } catch {
    // Without storage the person lands on their projects.
  }
}

export function takeReturn(): string {
  try {
    const path = safePath(sessionStorage.getItem(KEY));
    sessionStorage.removeItem(KEY);
    return path ?? HOME;
  } catch {
    return HOME;
  }
}
