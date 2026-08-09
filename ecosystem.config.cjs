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
  ],
};
