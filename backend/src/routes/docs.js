import { Router } from 'express';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import YAML from 'yaml';

const router = Router();

const candidates = [
  new URL('../../openapi.yaml', import.meta.url),
  new URL('../../../docs/openapi.yaml', import.meta.url),
].map((url) => fileURLToPath(url));

let cachedSpec;

// lokal baca docs/openapi.yaml, di Vercel pakai src/openapi-spec.js hasil script deploy
async function loadSpec() {
  if (cachedSpec !== undefined) return cachedSpec;
  const specPath = candidates.find((path) => existsSync(path));
  if (specPath) {
    cachedSpec = YAML.parse(readFileSync(specPath, 'utf8'));
  } else {
    try {
      cachedSpec = YAML.parse((await import('../openapi-spec.js')).default);
    } catch {
      cachedSpec = null;
    }
  }
  return cachedSpec;
}

router.get('/openapi.json', async (req, res) => {
  const spec = await loadSpec();
  if (!spec) {
    return res.status(404).json({
      error: { code: 'NOT_FOUND', message: 'File openapi.yaml tidak ditemukan.' },
    });
  }
  // server pertama selalu alamat backend yang sedang dibuka
  res.json({ ...spec, servers: [{ url: '/api/v1', description: 'Server ini' }, ...(spec.servers || [])] });
});

// Swagger UI dari CDN, karena express.static tidak jalan di Vercel
router.get('/docs', (req, res) => {
  res.type('html').send(`<!doctype html>
<html lang="id">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>API Stok per Ukuran</title>
  <link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/swagger-ui-dist@5.36.0/swagger-ui.css"
    integrity="sha384-z/AtSaOHGn5MJ5auAHXUypohywlIWLBZo1jeGmhdpVIbCnFhxAH92cwdV41oyINc" crossorigin="anonymous">
</head>
<body>
  <div id="swagger"></div>
  <script src="https://cdn.jsdelivr.net/npm/swagger-ui-dist@5.36.0/swagger-ui-bundle.js"
    integrity="sha384-fUpRgC19yPykTqzdrUbdAg8NTiu16NEKf9U12J+IJWCg8/1mEI8f2+PEIz60Wyd+" crossorigin="anonymous"></script>
  <script>
    SwaggerUIBundle({ url: 'openapi.json', dom_id: '#swagger' });
  </script>
</body>
</html>`);
});

export default router;
