import { useEffect, useRef, useState } from 'react';
import { connectSocket, getSocket } from '../lib/socket';
import type { ScanEvent } from '../types/domain';

/**
 * Subscribes to live scan events for a given repository (or all repositories the
 * user can access, if repositoryId is omitted). Joins the scoped WebSocket room
 * on mount and leaves it on unmount.
 */
export function useScanEvents(repositoryId?: string) {
  const [events, setEvents] = useState<ScanEvent[]>([]);
  const [connected, setConnected] = useState(false);
  const roomRef = useRef<string | null>(null);

  useEffect(() => {
    const socket = connectSocket();

    const onConnect = () => {
      setConnected(true);
      const room = repositoryId ? `repo:${repositoryId}` : 'global';
      roomRef.current = room;
      socket.emit('subscribe', { room });
    };
    const onDisconnect = () => setConnected(false);
    const onScanEvent = (event: ScanEvent) => {
      if (repositoryId && event.repositoryId !== repositoryId) return;
      setEvents((prev) => [...prev.slice(-199), event]);
    };

    socket.on('connect', onConnect);
    socket.on('disconnect', onDisconnect);
    socket.on('scan:event', onScanEvent);

    if (socket.connected) onConnect();

    return () => {
      const room = roomRef.current;
      if (room) socket.emit('unsubscribe', { room });
      socket.off('connect', onConnect);
      socket.off('disconnect', onDisconnect);
      socket.off('scan:event', onScanEvent);
    };
  }, [repositoryId]);

  return { events, connected, clear: () => setEvents([]) };
}

export function useSocketConnection() {
  const [connected, setConnected] = useState(getSocket().connected);
  useEffect(() => {
    const socket = connectSocket();
    const onConnect = () => setConnected(true);
    const onDisconnect = () => setConnected(false);
    socket.on('connect', onConnect);
    socket.on('disconnect', onDisconnect);
    return () => {
      socket.off('connect', onConnect);
      socket.off('disconnect', onDisconnect);
    };
  }, []);
  return connected;
}
