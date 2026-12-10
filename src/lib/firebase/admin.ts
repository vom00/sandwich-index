import "server-only";

/**
 * Server-side Firebase Admin SDK.
 *
 * The Admin SDK bypasses security rules, which is exactly why the surface it is
 * used from is narrow and deliberate:
 *   - Overpass store upserts (clients cannot write `stores`)
 *   - Price recomputation after a submission
 *   - Seeding, against the emulator only
 *
 * Nothing here should ever be reachable from a client component. The
 * `server-only` import above turns an accidental client import into a build
 * error rather than a leaked service account.
 */

import { X509Certificate, createPublicKey } from "node:crypto";

import { applicationDefault, cert, getApp, getApps, initializeApp, type App } from "firebase-admin/app";
import type { AppCheck } from "firebase-admin/app-check";
import type { Auth } from "firebase-admin/auth";
import { getFirestore, type Firestore } from "firebase-admin/firestore";

import { describeKey, normalizeCredentials } from "@/lib/firebase/private-key";

const projectId = process.env.FIREBASE_PROJECT_ID ?? "demo-sandwich-index";
const useEmulator = process.env.FIRESTORE_EMULATOR_HOST !== undefined;

/**
 * Whether `createApp` has something to sign in with: the emulator, a stored
 * key, or Google's own hosting. The same test `createApp` makes before it
 * throws, so a caller can ask first instead of catching.
 */
export function hasAdminCredentials(): boolean {
  if (useEmulator) return true;
  const hasKey = process.env.FIREBASE_CLIENT_EMAIL !== undefined && process.env.FIREBASE_PRIVATE_KEY !== undefined;
  const onGoogleCloud =
    process.env.FIREBASE_CONFIG !== undefined || process.env.K_SERVICE !== undefined;
  return hasKey || onGoogleCloud;
}

function createApp(): App {
  if (getApps().length > 0) return getApp();

  // Against the emulator the SDK reads FIRESTORE_EMULATOR_HOST and needs no
  // credentials at all. A `demo-` prefixed project id additionally guarantees
  // the SDK refuses to reach production even if the host var is unset.
  if (useEmulator) {
    return initializeApp({ projectId });
  }

  const clientEmail = process.env.FIREBASE_CLIENT_EMAIL;
  const privateKey = process.env.FIREBASE_PRIVATE_KEY;
  const hasKey = clientEmail !== undefined && privateKey !== undefined;

  // On Google's own hosting (App Hosting, which runs on Cloud Run) the server
  // already has an identity, so no key is stored anywhere. App Hosting sets
  // FIREBASE_CONFIG during both the build and the run; Cloud Run sets K_SERVICE.
  const onGoogleCloud =
    process.env.FIREBASE_CONFIG !== undefined || process.env.K_SERVICE !== undefined;

  if (!hasKey && !onGoogleCloud) {
    throw new Error(
      "Missing Firebase Admin credentials. Set FIREBASE_CLIENT_EMAIL and " +
        "FIREBASE_PRIVATE_KEY, deploy to Firebase App Hosting, or set " +
        "FIRESTORE_EMULATOR_HOST to run against the emulator.",
    );
  }

  // The demo project id is a *development* fallback and must not survive into
  // a real deployment. Reaching here means a real project is the target, so
  // an unset FIREBASE_PROJECT_ID is a misconfigured deploy rather than a local
  // run — and it would otherwise present as an opaque authentication failure
  // against a project that does not exist.
  if (process.env.FIREBASE_PROJECT_ID === undefined) {
    throw new Error(
      "FIREBASE_PROJECT_ID is not set, but a real project is the target. " +
        "Set it to the real project id — the demo- fallback only applies when " +
        "running against the emulator.",
    );
  }

  if (!hasKey) {
    return initializeApp({ credential: applicationDefault(), projectId });
  }

  // Pasting the key into a dashboard mangles it in predictable ways (quotes,
  // escaped newlines, the whole JSON file); see lib/firebase/private-key.
  const repaired = normalizeCredentials(clientEmail, privateKey);
  try {
    const app = initializeApp({ credential: cert({ projectId, ...repaired }) });
    void checkCredential(repaired.clientEmail, repaired.privateKey);
    return app;
  } catch (error) {
    // Say what shape the value had, never what it contained, so a bad paste
    // can be diagnosed from the logs without the key appearing in them.
    console.error("[firebase-admin] FIREBASE_PRIVATE_KEY could not be parsed", describeKey(privateKey));
    throw error;
  }
}

/**
 * A key that parses can still be refused ("16 UNAUTHENTICATED") when it isn't
 * one of the service account's live keys: a key from another account's file,
 * or one deleted in the console after it was pasted. Google publishes each
 * service account's live public keys, so once per cold start this logs which
 * project the account belongs to and whether our key is among them. It logs
 * yes/no answers only, never key material.
 */
async function checkCredential(clientEmail: string, privateKey: string): Promise<void> {
  try {
    const emailProject = /@([^.]+)\.iam\.gserviceaccount\.com$/.exec(clientEmail)?.[1] ?? null;
    const response = await fetch(
      `https://www.googleapis.com/robot/v1/metadata/x509/${encodeURIComponent(clientEmail)}`,
      { signal: AbortSignal.timeout(5000) },
    );
    const certs = response.ok ? ((await response.json()) as Record<string, string>) : {};
    const ours = createPublicKey(privateKey).export({ type: "spki", format: "der" });
    // Key IDs are labels, not secrets: the console lists them beside each key,
    // so naming the one in use tells the owner which others can be deleted.
    const keyInUse =
      Object.entries(certs).find(([, pem]) =>
        new X509Certificate(pem).publicKey.export({ type: "spki", format: "der" }).equals(ours),
      )?.[0] ?? null;
    console.info("[firebase-admin] credential check", {
      emailProject,
      emailMatchesProject: emailProject === projectId,
      accountFound: response.ok,
      liveKeyIds: Object.keys(certs),
      keyInUse,
      keyIsLive: keyInUse !== null,
    });
  } catch (error) {
    console.warn("[firebase-admin] credential check could not run", (error as Error).message);
  }
}

export function getAdminDb(): Firestore {
  return getFirestore(createApp());
}

/*
 * Auth and App Check load only when the submission route verifies a token.
 * Both pull in firebase-admin's JWT verifier (jwks-rsa, then jose), and a
 * module imported at the top here loads for every route that reads
 * Firestore: on 2026-11-24 a runtime that can't require() jose's ES module
 * took every one of those routes down with it.
 */

/** Verifies the sign-in tokens the submission route receives. */
export async function getAdminAuth(): Promise<Auth> {
  const { getAuth } = await import("firebase-admin/auth");
  return getAuth(createApp());
}

/** Verifies App Check tokens, once App Check is switched on. */
export async function getAdminAppCheck(): Promise<AppCheck> {
  const { getAppCheck } = await import("firebase-admin/app-check");
  return getAppCheck(createApp());
}

export const STORES_COLLECTION = "stores";
export const SUBMISSIONS_COLLECTION = "submissions";
export const RATE_LIMITS_COLLECTION = "rateLimits";
/** Who sent each submission, as an opaque code. Server-only; never shown. */
export const SUBMISSION_REPORTERS_FIELD = "reporter";
export const OBSERVATIONS_COLLECTION = "observations";
