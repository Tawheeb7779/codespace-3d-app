import { betterAuth } from 'better-auth';
import { jwt } from 'better-auth/plugins';
import { PostgresDialect } from 'kysely';
import type { Pool } from 'pg';
import type { AuthConfig } from './config.js';
import type { SendMail } from './mailer.js';
import { hash, verify } from './password.js';

/** How long a database token lives. It outlasts a sign-out by at most this. */
export const TOKEN_LIFETIME = '15m';

/**
 * Keep the provider's ID token out of the database.
 *
 * `encryptOAuthTokens` covers the access and refresh tokens but not this one,
 * which holds the person's name and address in plain text. Nothing reads it
 * after sign-in.
 */
async function withoutIdToken<T extends object>(account: T) {
  return { data: { ...account, idToken: null } };
}

export function createAuth(config: AuthConfig, pool: Pool, sendMail: SendMail) {
  return betterAuth({
    appName: 'ElvoCode',
    baseURL: config.url,
    basePath: '/api/auth',
    secret: config.secret,
    trustedOrigins: config.trustedOrigins,
    telemetry: { enabled: false },

    database: {
      dialect: new PostgresDialect({ pool }),
      type: 'postgres',
      // Named here rather than through `search_path`, which Neon's pooler does
      // not accept as a startup option and can leak between clients.
      schemaName: 'better_auth',
      // An account row without its credential row could never sign in.
      transaction: true,
    },

    emailAndPassword: {
      enabled: true,
      minPasswordLength: 8,
      requireEmailVerification: true,
      revokeSessionsOnPasswordReset: true,
      password: { hash, verify },
      sendResetPassword: async ({ user, url }) => {
        await sendMail({
          to: user.email,
          subject: 'Reset your ElvoCode password',
          text:
            `Use this link to choose a new password:\n\n${url}\n\n` +
            'It works once and expires in one hour. If you did not ask for it, ignore this email; ' +
            'your password has not changed.',
        });
      },
    },

    emailVerification: {
      sendOnSignUp: true,
      autoSignInAfterVerification: true,
      sendVerificationEmail: async ({ user, url }) => {
        await sendMail({
          to: user.email,
          subject: 'Confirm your ElvoCode email address',
          text:
            `Confirm this address to finish setting up your ElvoCode account:\n\n${url}\n\n` +
            'The link expires in one hour. If you did not create an account, ignore this email.',
        });
      },
    },

    socialProviders: {
      ...(config.google ? { google: config.google } : {}),
      ...(config.github ? { github: config.github } : {}),
    },

    account: {
      // Provider tokens are not used for anything after sign-in, and are
      // unreadable in the database without the server's secret.
      encryptOAuthTokens: true,
      accountLinking: {
        enabled: true,
        // Neither provider is "trusted": an identity joins an existing account
        // only when the provider says the address is verified and the account
        // already confirmed it. Otherwise whoever registers somebody's address
        // first would share the account with its owner.
        trustedProviders: [],
        requireLocalEmailVerified: true,
      },
    },

    databaseHooks: {
      account: { create: { before: withoutIdToken }, update: { before: withoutIdToken } },
    },

    rateLimit: {
      enabled: true,
      // Functions do not share memory, so a counter in memory counts nothing.
      storage: 'database',
    },

    advanced: {
      // Better Auth turns both off by itself when NODE_ENV is `test` or a TEST
      // variable is set. A stray variable must not remove them here.
      disableOriginCheck: false,
      disableCSRFCheck: false,
      database: { generateId: 'uuid' },
      ipAddress: { ipAddressHeaders: [config.clientIpHeader] },
    },

    plugins: [
      jwt({
        jwks: { keyPairConfig: { alg: 'EdDSA', crv: 'Ed25519' } },
        jwt: {
          issuer: config.url,
          audience: config.url,
          expirationTime: TOKEN_LIFETIME,
          // The Data API switches to the database role this names. Set here,
          // from nothing the user can change.
          definePayload: ({ user }) => ({
            role: 'authenticated',
            email: user.email,
            email_verified: user.emailVerified,
          }),
        },
      }),
    ],
  });
}

export type Auth = ReturnType<typeof createAuth>;
