// After deploying the server on Render, put its URL here (use wss://, not https://)
window.SERVER_URL = location.hostname === 'localhost' || location.hostname === '127.0.0.1'
  ? 'ws://localhost:3000'
  : 'wss://YOUR-APP-NAME.onrender.com';
