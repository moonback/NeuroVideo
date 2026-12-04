// Génère des secrets aléatoires à coller dans .env (affichés sur la sortie standard uniquement).
// Usage : node infrastructure/scripts/generate-secrets.mjs
import { randomBytes } from 'node:crypto';

const hex = () => randomBytes(32).toString('hex');
console.log(`JWT_SECRET=${hex()}`);
console.log(`COOKIE_SECRET=${hex()}`);
console.log(`ENCRYPTION_KEY=${randomBytes(32).toString('base64')}`);
