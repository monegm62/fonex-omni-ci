import { buildVoiceApp } from './app.js';
import { resolveVoiceAuthConfig } from './auth.js';

/** A wrong setting ends the service with one line that names it. */
function fail(err: unknown): never {
  console.error(`omni-voice does not start: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
}

try {
  resolveVoiceAuthConfig();
} catch (err) {
  fail(err);
}

// `node dist/server.js --check`: may it start with these settings? Nothing else.
if (!process.argv.includes('--check')) {
  buildVoiceApp().listen({ host: '0.0.0.0', port: Number(process.env.PORT ?? 8003) }).catch(fail);
}
