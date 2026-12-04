// PM2 config: keeps the app running and restarts it on crash or reboot.
// Start with:  pm2 start ecosystem.config.js
module.exports = {
  apps: [
    {
      name: 'url-shortener',
      script: 'src/server.js',
      node_args: '--env-file=.env',
      max_memory_restart: '300M',
    },
  ],
};
