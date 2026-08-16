module.exports = {
  apps: [
    {
      name: 'aegis-backend',
      cwd: '/home/user/webapp/backend',
      script: 'dist/index.js',
      env: { NODE_ENV: 'development' },
      watch: false,
      instances: 1,
      exec_mode: 'fork',
    },
    {
      // Separate Background Worker process — consumes BullMQ queues
      // (aegis-ingestion, aegis-analysis, ...). Deliberately independent of
      // aegis-backend: the API server enqueues jobs, this process dequeues
      // and executes them, matching the required
      // "Redis+BullMQ -> Background Worker -> C++ Analysis Engine" pipeline.
      name: 'aegis-ingestion-worker',
      cwd: '/home/user/webapp/backend',
      script: 'dist/worker.js',
      env: { NODE_ENV: 'development' },
      watch: false,
      instances: 1,
      exec_mode: 'fork',
    },
    {
      // The C++ analysis engine's gRPC server — a native executable, not a
      // Node script. PM2 can run any executable directly via `script`
      // pointing at the compiled binary path (produced by
      // `cmake --build engine/build`, see scripts/dev-recover.sh). Listens
      // on AEGIS_ENGINE_PORT (default 50051), which must match the
      // backend's ENGINE_GRPC_PORT (see backend/src/config/env.ts and
      // .env.example) so the Node client in backend/src/grpc/engineClient.ts
      // can reach it.
      name: 'aegis-engine',
      cwd: '/home/user/webapp/engine/build',
      script: './aegis_engine_server',
      env: { AEGIS_ENGINE_PORT: '50051' },
      watch: false,
      instances: 1,
      exec_mode: 'fork',
    },
    {
      // Frontend — production build served by Vite's preview server. Run
      // `npm run build` in frontend/ before (re)starting this app.
      name: 'aegis-frontend',
      cwd: '/home/user/webapp/frontend',
      script: 'npx',
      args: 'vite preview --host 0.0.0.0 --port 5173',
      env: { NODE_ENV: 'production' },
      watch: false,
      instances: 1,
      exec_mode: 'fork',
    },
  ],
};
