module.exports = {
  apps: [
    {
      name: "splitr_backend",
      script: "index.js",
      exec_mode: "cluster",
      instances: "max",
      wait_ready: true,
      listen_timeout: 30000,
      kill_timeout: 20000,
      max_memory_restart: "350M",
      env: { NODE_ENV: "production" },
    },
  ],
};
