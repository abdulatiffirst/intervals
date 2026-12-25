/** Prints new random secrets for .env and for the hosting settings. Run: npm run secrets */
import { randomBytes } from 'node:crypto'

console.log(`TOKEN_ENCRYPTION_KEY=${randomBytes(32).toString('base64')}\nCRON_SECRET=${randomBytes(32).toString('base64url')}`)
console.error('\nCopy these lines into .env. Keep them private, and keep TOKEN_ENCRYPTION_KEY: changing it later disconnects Google Calendar.')
