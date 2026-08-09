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
      // (starting with aegis-ingestion). Deliberately independent of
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
  ],
};
