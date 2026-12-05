/**
 * Firebase web config (Project settings → Your apps → Web app).
 * These values are public identifiers, not secrets: access is enforced by the
 * Firestore security rules in firestore.rules (each user can only touch users/{uid}).
 * Leave apiKey empty to hide Google sign-in entirely.
 */
export const FIREBASE_CONFIG = {
  apiKey: '',
  authDomain: '',
  projectId: '',
  storageBucket: '',
  messagingSenderId: '',
  appId: '',
};

export function isCloudConfigured(): boolean {
  return Boolean(FIREBASE_CONFIG.apiKey && FIREBASE_CONFIG.projectId && FIREBASE_CONFIG.appId);
}
