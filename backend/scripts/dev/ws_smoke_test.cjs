// Ad-hoc WebSocket smoke test against a running Aegis backend (Docker or
// bare-metal). NOT part of the automated test suite — a one-off manual
// verification script for the docker-compose full-stack validation.
//
// Usage: node ws_smoke_test.cjs <url> <jwt>
const { io } = require('socket.io-client');

const url = process.argv[2] || 'http://localhost:4000';
const token = process.argv[3];

if (!token) {
  console.error('Usage: node ws_smoke_test.cjs <url> <jwt>');
  process.exit(1);
}

const socket = io(url, {
  path: '/socket.io',
  auth: { token },
  transports: ['websocket', 'polling'],
  reconnection: false,
  timeout: 8000,
});

let settled = false;

socket.on('connect', () => {
  console.log(`[OK] connected id=${socket.id} transport=${socket.io.engine.transport.name}`);
  socket.emit('subscribe:repo', 'test-repo-id-123');
  setTimeout(() => {
    if (!settled) {
      settled = true;
      console.log('[OK] no error after subscribe:repo — closing');
      socket.close();
      process.exit(0);
    }
  }, 1500);
});

socket.on('connect_error', (err) => {
  settled = true;
  console.error(`[FAIL] connect_error: ${err.message}`);
  process.exit(1);
});

socket.on('disconnect', (reason) => {
  console.log(`[INFO] disconnected: ${reason}`);
});

setTimeout(() => {
  if (!settled) {
    console.error('[FAIL] timed out waiting for connect');
    process.exit(1);
  }
}, 10000);
