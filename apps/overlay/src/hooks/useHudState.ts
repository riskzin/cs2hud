import { useEffect, useState } from 'react';
import type { HudState, Source } from '@chudhud/shared';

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

const INITIAL_RETRY_MS = 500;
const MAX_RETRY_MS = 5000;

export function useHudState(): HudConnection {
  const [state, setState] = useState<HudState | null>(null);
  const [source, setSource] = useState<Source | null>(null);
  const [connected, setConnected] = useState(false);

  useEffect(() => {
    let socket: WebSocket | null = null;
    let retryTimer: number | undefined;
    let retryDelay = INITIAL_RETRY_MS;
    let disposed = false;
    let gotSocketSnapshot = false;

    const apply = (snapshot: Snapshot) => {
      setState(snapshot.state);
      setSource(snapshot.source);
    };

    // Fallback for the rare case where the first WS frame is slow; once the
    // socket delivers its own snapshot on connect this path stands down so a
    // late HTTP response can never overwrite a fresher WS frame.
    const loadInitial = async () => {
      try {
        const response = await fetch('/api/state', { cache: 'no-store' });
        if (!response.ok) return;
        const snapshot = (await response.json()) as Snapshot;
        if (!disposed && !gotSocketSnapshot) apply(snapshot);
      } catch {
        // The server may not be up yet; the WebSocket retry loop handles it.
      }
    };

    const connect = () => {
      if (disposed) return;

      const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      socket = new WebSocket(`${protocol}//${window.location.host}/ws`);

      socket.addEventListener('open', () => {
        retryDelay = INITIAL_RETRY_MS;
        setConnected(true);
      });

      socket.addEventListener('message', (event) => {
        try {
          const frame = JSON.parse(String(event.data)) as
            | Snapshot
            | { type: 'refresh' };
          if (frame.type === 'state') {
            gotSocketSnapshot = true;
            apply(frame);
          } else if (frame.type === 'refresh') {
            window.location.reload();
          }
        } catch {
          // Ignore malformed frames rather than taking the HUD down.
        }
      });

      socket.addEventListener('close', () => {
        setConnected(false);
        if (disposed) return;
        // Exponential backoff, reset on the next successful open.
        retryTimer = window.setTimeout(connect, retryDelay);
        retryDelay = Math.min(retryDelay * 2, MAX_RETRY_MS);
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
