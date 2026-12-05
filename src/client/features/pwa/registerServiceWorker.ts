export interface RegisterServiceWorkerOptions {
  swUrl?: string;
  scope?: string;
  forceEnable?: boolean;
  onRegistered?: (registration: ServiceWorkerRegistration) => void;
  onError?: (error: unknown) => void;
}

function isProductionRuntime(): boolean {
  try {
    return Boolean(import.meta.env?.PROD) && import.meta.env?.MODE !== 'test';
  } catch {
    return false;
  }
}

export async function registerServiceWorker(
  options: RegisterServiceWorkerOptions = {}
): Promise<ServiceWorkerRegistration | null> {
  const {
    swUrl = '/sw.js',
    scope = '/',
    forceEnable = false,
    onRegistered,
    onError,
  } = options;

  if (!forceEnable && !isProductionRuntime()) {
    return null;
  }

  if (
    typeof window === 'undefined' ||
    typeof navigator === 'undefined' ||
    !('serviceWorker' in navigator) ||
    !navigator.serviceWorker ||
    typeof navigator.serviceWorker.register !== 'function'
  ) {
    return null;
  }

  const performRegister = async (): Promise<ServiceWorkerRegistration | null> => {
    try {
      const registration = await navigator.serviceWorker.register(swUrl, { scope });
      onRegistered?.(registration);
      return registration;
    } catch (error) {
      onError?.(error);
      return null;
    }
  };

  if (typeof document !== 'undefined' && document.readyState === 'loading') {
    return new Promise<ServiceWorkerRegistration | null>((resolve) => {
      window.addEventListener(
        'load',
        () => {
          void performRegister().then(resolve);
        },
        { once: true }
      );
    });
  }

  return performRegister();
}
