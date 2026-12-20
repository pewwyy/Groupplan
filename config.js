// Node 22 can load .env without adding a dependency. Environment variables take precedence.
const fs = require('node:fs');
const path = require('node:path');
const file = path.join(__dirname, '.env');
if (fs.existsSync(file)) {
  const before = { ...process.env };
  try {
    process.loadEnvFile(file);
  } catch {
    throw new Error('Could not read .env. Use KEY=value lines as shown in .env.example.');
  }
  Object.assign(process.env, before);
}
