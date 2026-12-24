// The page the person is on can tell the assistant what it shows (read-only facts). One slot, cleared when the page goes away.
let current: Record<string, unknown> | null = null;
export function setViewContext(c: Record<string, unknown> | null): void { current = c; }
export function getViewContext(): Record<string, unknown> | null { return current; }
