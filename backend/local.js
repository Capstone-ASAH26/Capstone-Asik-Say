import app from './src/app.js';
import { config } from './src/config.js';

app.listen(config.port, () => {
  console.log(`Backend jalan di http://localhost:${config.port}`);
  console.log(`Cek: http://localhost:${config.port}/api/v1/health`);
  console.log(`Dokumentasi: http://localhost:${config.port}/api/docs`);
});
