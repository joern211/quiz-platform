import { expect, vi } from 'vitest';
import type { Socket } from 'socket.io-client';
import { socketIdentityMap } from '../../http/middleware/auth.js';
import { cancelGeoTimer } from '../geo/index.js';

// Live sockets continue probing the database even after a test finishes.
// Wait for the server's asynchronous disconnect handlers before the next case.
export async function releaseGameClients(sockets: Socket[], roomIds: string[]) {
  for (const id of roomIds) cancelGeoTimer(id);
  for (const socket of sockets) socket.disconnect();
  await vi.waitFor(() => {
    const remaining = [...socketIdentityMap.values()].filter(i => roomIds.includes(i.roomId ?? ''));
    expect(remaining.length).toBe(0);
  }, { timeout: 10000, interval: 20 });
  sockets.length = 0;
  roomIds.length = 0;
}
