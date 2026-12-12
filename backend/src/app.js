import express from 'express';
import cors from 'cors';
import { config } from './config.js';
import { requireAuth, requireOwner } from './middleware/auth.js';
import { errorHandler, notFoundHandler } from './middleware/error.js';
import authRouter from './routes/auth.js';
import dashboardRouter from './routes/dashboard.js';
import docsRouter from './routes/docs.js';
import forecastsRouter from './routes/forecasts.js';
import healthRouter from './routes/health.js';
import masterRouter from './routes/master.js';
import movementsRouter from './routes/movements.js';
import opnamesRouter from './routes/opnames.js';
import productsRouter from './routes/products.js';
import reorderRouter from './routes/reorder.js';
import usersRouter from './routes/users.js';

const app = express();

app.disable('x-powered-by');
// di Vercel alamat IP pengguna ada di header x-forwarded-for
app.set('trust proxy', Boolean(process.env.VERCEL));
app.use(cors({ origin: config.corsOrigins }));
app.use((req, res, next) => {
  res.set({
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
  });
  next();
});
app.use(express.json({ limit: '100kb' }));

// tanpa login
app.use('/api', docsRouter);
app.use('/api/v1', healthRouter);
app.use('/api/v1', authRouter);

// wajib login, data stok tidak boleh disimpan di cache
const api = express.Router();
api.use(requireAuth);
api.use((req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
});
api.use(masterRouter);
api.use(productsRouter);
api.use(movementsRouter);
api.use(opnamesRouter);
api.use(dashboardRouter);
api.use(reorderRouter);
api.use(forecastsRouter);
api.use('/users', requireOwner, usersRouter);
app.use('/api/v1', api);

app.use(notFoundHandler);
app.use(errorHandler);

export default app;
