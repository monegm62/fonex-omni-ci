import { buildVoiceApp } from './app.js';

const port = Number(process.env.PORT ?? 8003);
const app = buildVoiceApp();

app.listen({ host: '0.0.0.0', port }).catch((err) => {
  console.error('Failed to start omni-voice:', err);
  process.exit(1);
});
