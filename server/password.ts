import bcrypt from 'bcryptjs';
import { hashPassword, verifyPassword } from 'better-auth/crypto';

/**
 * Two hash formats, told apart by how they start.
 *
 * Accounts that came from Supabase carry bcrypt hashes, and nobody should have
 * to reset a password because the site changed database. New passwords use
 * Better Auth's own scrypt.
 */
const BCRYPT = /^\$2[aby]\$\d{2}\$[./A-Za-z0-9]{53}$/;

export const hash = (password: string): Promise<string> => hashPassword(password);

export async function verify(input: { hash: string; password: string }): Promise<boolean> {
  if (BCRYPT.test(input.hash)) return bcrypt.compare(input.password, input.hash);
  return verifyPassword(input);
}
