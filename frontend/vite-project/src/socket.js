import { io } from 'socket.io-client';
import { BACKEND_URL } from './config';

// Vercel Serverless Functions do not maintain persistent WebSocket connections.
// Enable Socket.IO in local development or when VITE_ENABLE_SOCKETS=true.
const socketsEnabled = !import.meta.env.PROD || import.meta.env.VITE_ENABLE_SOCKETS === 'true';

const socket = io(BACKEND_URL, {
  autoConnect: false,
  reconnectionAttempts: socketsEnabled ? 5 : 0,
});

if (!socketsEnabled) {
  socket.connect = () => socket;
}

export default socket;
