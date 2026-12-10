import { useEffect, useState } from 'react';
import type { HudState, Source } from '@cs2-hud/shared';

interface Snapshot {
  type: 'state';
  state: HudState | null;
  source: Source;
  lastGsiAt: number;
}

export interface HudConnection {
  state: HudState | null;
  source: Source | null;
  connected: boolean;
}

export function useHudState(): HudConnection {
  const [state, setState] = useState<HudState | null>(null);
  const [source, setSource] = useState<Source | null>(null);
  const [connected, setConnected] = useState(false);

  useEffect(() => {
    let socket: WebSocket | null = null;
    let retryTimer: number | undefined;
    let disposed = false;

    const apply = (snapshot: Snapshot) => {
      if (snapshot.state) setState(snapshot.state);
      setSource(snapshot.source);
    };

    const loadInitial = async () => {
      try {
        const response = await fetch('/api/state', { cache: 'no-store' });
        if (!response.ok) return;
        const snapshot = (await response.json()) as Snapshot;
        if (!disposed) apply(snapshot);
      } catch {
        // The server may not be up yet; the WebSocket retry loop handles it.
      }
    };

    const connect = () => {
      if (disposed) return;

      const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      socket = new WebSocket(`${protocol}//${window.location.host}/ws`);

      socket.addEventListener('open', () => setConnected(true));

      socket.addEventListener('message', (event) => {
        try {
          const frame = JSON.parse(String(event.data)) as
            | Snapshot
            | { type: 'refresh' };
          if (frame.type === 'state') apply(frame);
          else if (frame.type === 'refresh') window.location.reload();
        } catch {
          // Ignore malformed frames rather than taking the HUD down.
        }
      });

      socket.addEventListener('close', () => {
        setConnected(false);
        if (!disposed) {
          retryTimer = window.setTimeout(connect, 1200);
        }
      });

      socket.addEventListener('error', () => socket?.close());
    };

    void loadInitial();
    connect();

    return () => {
      disposed = true;
      if (retryTimer) window.clearTimeout(retryTimer);
      socket?.close();
    };
  }, []);

  return { state, source, connected };
}
