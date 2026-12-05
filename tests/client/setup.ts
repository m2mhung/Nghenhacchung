import { vi } from 'vitest';

// Component tests never talk to the real Firebase project: Google sign-in stays hidden
// unless a test mocks this module itself (see tests/client/account).
vi.mock('../../src/client/features/account/firebaseConfig.js', () => ({
  FIREBASE_CONFIG: { apiKey: '', authDomain: '', projectId: '', storageBucket: '', messagingSenderId: '', appId: '' },
  isCloudConfigured: () => false,
}));
