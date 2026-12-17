import type { WebSocket } from 'ws';

/** WebSocket close code telling the browser its session ended (it returns to the login page). */
export const WS_SESSION_ENDED = 4001;

/** Fan-out of live messages to every connected (authenticated) browser. */
export class Hub {
  /** socket -> session token it was opened with */
  private clients = new Map<WebSocket, string | undefined>();

  add(ws: WebSocket, token: string | undefined) {
    this.clients.set(ws, token);
    ws.on('close', () => this.clients.delete(ws));
    ws.on('error', () => this.clients.delete(ws));
  }

  broadcast(msg: unknown) {
    if (this.clients.size === 0) return;
    const data = JSON.stringify(msg);
    for (const ws of this.clients.keys()) {
      if (ws.readyState === ws.OPEN) ws.send(data);
    }
  }

  /** Close sockets whose session is no longer valid (logout, expiry, password change). */
  prune(isValid: (token: string | undefined) => boolean) {
    for (const [ws, token] of this.clients) {
      if (!isValid(token)) {
        ws.close(WS_SESSION_ENDED, 'session ended');
        this.clients.delete(ws);
      }
    }
  }
}
