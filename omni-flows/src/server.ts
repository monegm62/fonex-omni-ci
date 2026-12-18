import { buildApp } from './app.js';

const port = Number(process.env.PORT ?? 8002);
const app = buildApp();

app.listen({ host: '0.0.0.0', port }).catch((err) => {
  console.error('Failed to start omni-flows:', err);
  process.exit(1);
});
