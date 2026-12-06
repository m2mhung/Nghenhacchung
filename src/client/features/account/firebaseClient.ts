import { FIREBASE_CONFIG } from './firebaseConfig.js';

type AppMod = typeof import('firebase/app');
type AuthMod = typeof import('firebase/auth');
type FsMod = typeof import('firebase/firestore');

export interface FirebaseSdk {
  authMod: AuthMod;
  fsMod: FsMod;
  auth: import('firebase/auth').Auth;
  db: import('firebase/firestore').Firestore;
}

let sdkPromise: Promise<FirebaseSdk> | null = null;
let loadedSdk: FirebaseSdk | null = null;

/**
 * Mobile carriers, proxies and in-app browsers often break Firestore's streaming channel;
 * auto-detect lets the SDK fall back to long polling instead of failing to sync.
 */
function makeFirestore(fsMod: FsMod, app: import('firebase/app').FirebaseApp) {
  try {
    return fsMod.initializeFirestore(app, { experimentalAutoDetectLongPolling: true });
  } catch {
    return fsMod.getFirestore(app);
  }
}

/** Lazily loads Firebase (its own chunk) so visitors who never sign in don't pay for it. */
export function loadFirebase(): Promise<FirebaseSdk> {
  if (!sdkPromise) {
    sdkPromise = (async () => {
      const [appMod, authMod, fsMod]: [AppMod, AuthMod, FsMod] = await Promise.all([
        import('firebase/app'),
        import('firebase/auth'),
        import('firebase/firestore'),
      ]);
      const app = appMod.getApps()[0] ?? appMod.initializeApp(FIREBASE_CONFIG);
      const sdk: FirebaseSdk = {
        authMod,
        fsMod,
        auth: authMod.getAuth(app),
        db: makeFirestore(fsMod, app),
      };
      loadedSdk = sdk;
      return sdk;
    })();
    sdkPromise.catch(() => {
      sdkPromise = null;
    });
  }
  return sdkPromise;
}

/** The SDK if it has already finished loading (lets a tap open the popup synchronously). */
export function getLoadedFirebase(): FirebaseSdk | null {
  return loadedSdk;
}
