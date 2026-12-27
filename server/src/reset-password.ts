import { randomBytes } from 'node:crypto';
import { hashPassword } from './auth/password.ts';
import { withFiles } from './config.ts';
import { connect, one } from './db/database.ts';

// Gives a person a new random password when nobody else can help them: node server/src/reset-password.ts <email>
// This is also the way in when the sign-in service is lost: see docs/single-sign-on.md.
// It works only for someone who can already run commands where the application runs, with its DATABASE_URL.
const email = process.argv[2]?.trim() ?? '';
const url = withFiles({ DATABASE_URL: process.env.DATABASE_URL, DATABASE_URL_FILE: process.env.DATABASE_URL_FILE }).DATABASE_URL;
if (!email || !url) {
  process.stderr.write('Usage: node server/src/reset-password.ts <email>, with DATABASE_URL set\n');
  process.exit(2);
}
const db = connect({ url, maxConnections: 1, onError: () => undefined });
const password = randomBytes(12).toString('base64url');
const hash = await hashPassword(password);
const found = await db.transaction(async (tx) => {
  const user = await one<{ id: string }>(tx, 'UPDATE users SET password_hash = $2 WHERE lower(email) = lower($1) RETURNING id', [email, hash]);
  if (!user) return false;
  await tx.query('DELETE FROM sessions WHERE user_id = $1', [user.id]);
  await tx.query("INSERT INTO audit_log (org_id, actor, action, target_id, at) SELECT org_id, 'Command line', 'password.reset', user_id::text, $2 FROM memberships WHERE user_id = $1", [user.id, new Date()]);
  return true;
});
await db.close();
process.stdout.write(found ? `New password: ${password}\nThe earlier sessions have ended. Change the password after signing in.\n` : 'There is no account with this address\n');
process.exitCode = found ? 0 : 1;
