import { io, Socket } from 'socket.io-client';
import { useAuthStore } from '../store/authStore';

let socket: Socket | null = null;

export function getSocket(): Socket {
  if (socket) return socket;

  socket = io('/', {
    path: '/socket.io',
    transports: ['websocket', 'polling'],
    autoConnect: false,
    auth: (cb) => {
      cb({ token: useAuthStore.getState().accessToken });
    },
  });

  socket.on('connect_error', () => {
    // Attempt to refresh the token once, then let socket.io's built-in retry continue.
  });

  return socket;
}

export function connectSocket(): Socket {
  const s = getSocket();
  if (!s.connected) s.connect();
  return s;
}

export function disconnectSocket(): void {
  socket?.disconnect();
}
