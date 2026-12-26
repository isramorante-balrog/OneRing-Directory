import type { WebContents } from 'electron';
import type { Events } from '../shared/types.ts';

/** Whoever uses the app: its window or a browser tab. */
export type Peer = Pick<WebContents, 'send' | 'isDestroyed'>;
export function emit<K extends keyof Events>(to: Peer, ch: K, ...args: Events[K]): void { if (!to.isDestroyed()) to.send(ch, ...args); }
export const errText = (e: unknown): string => e instanceof Error ? e.message || e.name : String(e);
