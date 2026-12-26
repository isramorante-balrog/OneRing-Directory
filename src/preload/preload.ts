import { contextBridge, ipcRenderer } from 'electron';

import type { Events } from '../shared/types.ts';
const EVENTS: Record<keyof Events, true> = { doc: true, approvals: true, locked: true, web: true, update: true, prompt: true, conn: true, set: true, plan: true, ps: true, health: true };
const CALL = /^(mail|vault|doc|conn|cloud|approval|tree|dir|set|query|report|schedule|health|home|plan|audit|ps|io|prompt|app|clip|web|update):[A-Za-z]+$/;

contextBridge.exposeInMainWorld('bridge', {
  platform: process.platform,
  call: async (ch: string, ...a: unknown[]) => {
    if (!CALL.test(ch)) throw new Error('Unknown call');
    return ipcRenderer.invoke(ch, ...a);
  },
  on: (ch: string, f: (...a: unknown[]) => void) => {
    if (!Object.hasOwn(EVENTS, ch)) throw new Error('Unknown event');
    const h = (_e: unknown, ...a: unknown[]) => f(...a);
    ipcRenderer.on(ch, h);
    return () => { ipcRenderer.off(ch, h); };
  },
});
