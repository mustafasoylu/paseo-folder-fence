/** A folder handed from the Command Center to the settings screen. No React. */

let pending: string | undefined;

export function setPendingCheck(path: string) {
  pending = path;
}

/** Returns the path once, then forgets it. */
export function takePendingCheck(): string | undefined {
  const path = pending;
  pending = undefined;
  return path;
}
