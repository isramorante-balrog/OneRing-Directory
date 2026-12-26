import { contextBridge, ipcRenderer } from 'electron';

const EVENTS = ['doc', 'locked', 'web', 'update', 'prompt', 'conn', 'set', 'plan', 'ps', 'health'];
const CALL = /^(vault|doc|conn|tree|dir|set|query|report|schedule|health|home|plan|audit|ps|io|prompt|app|clip|web|update):[A-Za-z]+$/;

contextBridge.exposeInMainWorld('bridge', {
  platform: process.platform,
  call: async (ch: string, ...a: unknown[]) => {
    if (!CALL.test(ch)) throw new Error('Unknown call');
    return ipcRenderer.invoke(ch, ...a);
  },
  on: (ch: string, f: (...a: unknown[]) => void) => {
    if (!EVENTS.includes(ch)) throw new Error('Unknown event');
    const h = (_e: unknown, ...a: unknown[]) => f(...a);
    ipcRenderer.on(ch, h);
    return () => { ipcRenderer.off(ch, h); };
  },
});
