import { initializeApp } from "firebase/app";
import {
  getAuth,
  signInWithPopup,
  GoogleAuthProvider,
  onAuthStateChanged,
  User,
  Auth,
} from "firebase/auth";

interface FirebaseWebConfig {
  apiKey?: string;
  authDomain?: string;
  projectId?: string;
  storageBucket?: string;
  messagingSenderId?: string;
  appId?: string;
  measurementId?: string;
}

// Optional local fallback (ignored in Git). Env vars always take precedence so keys can be rotated via Secrets/.env.
const localConfigModules = import.meta.glob<{ default?: FirebaseWebConfig }>(
  "../../firebase-applet-config.json",
  { eager: true }
);
const localConfig: FirebaseWebConfig =
  Object.values(localConfigModules)[0]?.default || {};

const firebaseConfig: FirebaseWebConfig = {
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY || localConfig.apiKey || "",
  authDomain:
    import.meta.env.VITE_FIREBASE_AUTH_DOMAIN || localConfig.authDomain || "",
  projectId:
    import.meta.env.VITE_FIREBASE_PROJECT_ID || localConfig.projectId || "",
  storageBucket:
    import.meta.env.VITE_FIREBASE_STORAGE_BUCKET ||
    localConfig.storageBucket ||
    "",
  messagingSenderId:
    import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID ||
    localConfig.messagingSenderId ||
    "",
  appId: import.meta.env.VITE_FIREBASE_APP_ID || localConfig.appId || "",
  measurementId:
    import.meta.env.VITE_FIREBASE_MEASUREMENT_ID ||
    localConfig.measurementId ||
    "",
};

export const SCOPES = [
  "https://www.googleapis.com/auth/drive.readonly",
  "https://www.googleapis.com/auth/drive.file",
];

const isConfigured = Boolean(
  firebaseConfig.apiKey && firebaseConfig.authDomain && firebaseConfig.projectId
);

const auth: Auth | null = isConfigured
  ? getAuth(initializeApp(firebaseConfig))
  : null;

const provider = new GoogleAuthProvider();
SCOPES.forEach((scope) => provider.addScope(scope));

let isSigningIn = false;
// In-memory only caching for the OAuth access token (never localStorage/sessionStorage)
let cachedAccessToken: string | null = null;

export const initAuth = (
  onAuthSuccess?: (user: User, token: string) => void,
  onAuthFailure?: () => void
) => {
  if (!auth) {
    if (onAuthFailure) onAuthFailure();
    return () => {};
  }
  return onAuthStateChanged(auth, async (user: User | null) => {
    if (user) {
      if (cachedAccessToken && onAuthSuccess) {
        onAuthSuccess(user, cachedAccessToken);
      } else if (!isSigningIn) {
        cachedAccessToken = null;
        if (onAuthFailure) onAuthFailure();
      }
    } else {
      cachedAccessToken = null;
      if (onAuthFailure) onAuthFailure();
    }
  });
};

export const googleSignIn = async (
  forceConsent = true
): Promise<{
  user: User;
  accessToken: string;
} | null> => {
  if (!auth) {
    throw new Error(
      "Firebase Auth is not configured. Set VITE_FIREBASE_API_KEY, VITE_FIREBASE_AUTH_DOMAIN, and VITE_FIREBASE_PROJECT_ID in your environment."
    );
  }
  if (isSigningIn) {
    return null;
  }

  try {
    isSigningIn = true;
    provider.setCustomParameters(
      forceConsent
        ? { prompt: "consent select_account", include_granted_scopes: "true" }
        : { prompt: "select_account", include_granted_scopes: "true" }
    );
    const result = await signInWithPopup(auth, provider);
    const credential = GoogleAuthProvider.credentialFromResult(result);
    if (!credential?.accessToken) {
      throw new Error("Failed to get Google Drive access token from sign-in");
    }
    cachedAccessToken = credential.accessToken;
    return { user: result.user, accessToken: cachedAccessToken };
  } catch (error: any) {
    const code = error?.code || "";
    if (code === "auth/popup-closed-by-user" || code === "auth/cancelled-popup-request") {
      return null;
    }
    if (code === "auth/popup-blocked") {
      throw new Error("Sign-in pop-up was blocked by your browser. Please allow pop-ups for this site and try again.");
    }
    console.error("Google sign-in error:", error);
    throw error;
  } finally {
    isSigningIn = false;
  }
};

export const getAccessToken = async (): Promise<string | null> => {
  return cachedAccessToken;
};

export const logout = async () => {
  if (auth) {
    await auth.signOut();
  }
  cachedAccessToken = null;
};
