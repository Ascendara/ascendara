// Firebase SDK initialization for Ascendara account management
import { getClientVersionHeaders, userAuthenticatedFetch } from "@/utils/authHelper";
import { initializeApp } from "firebase/app";
import {
  getAuth,
  createUserWithEmailAndPassword,
  signInWithEmailAndPassword,
  signOut,
  onAuthStateChanged,
  onIdTokenChanged,
  sendPasswordResetEmail,
  updateProfile,
  sendEmailVerification,
  deleteUser,
  reauthenticateWithCredential,
  EmailAuthProvider,
  updatePassword,
  GoogleAuthProvider,
  signInWithPopup,
  signInWithRedirect,
  getRedirectResult,
} from "firebase/auth";
import {
  getFirestore,
  doc,
  setDoc,
  getDoc,
  updateDoc,
  deleteDoc,
  serverTimestamp,
  Timestamp,
  collection,
  query,
  where,
  getDocs,
  arrayUnion,
  arrayRemove,
  addDoc,
  orderBy,
  limit,
  writeBatch,
  onSnapshot,
  increment,
  startAfter,
  runTransaction,
} from "firebase/firestore";
import { API_URL } from "@/config/api";

const firebaseConfig = {
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY,
  authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN,
  projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID,
  storageBucket: import.meta.env.VITE_FIREBASE_STORAGE_BUCKET,
  messagingSenderId: import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID,
  appId: import.meta.env.VITE_FIREBASE_APP_ID,
  measurementId: import.meta.env.VITE_FIREBASE_MEASUREMENT_ID,
};

// Check if Firebase credentials are available
const hasFirebaseCredentials = !!(
  firebaseConfig.apiKey &&
  firebaseConfig.authDomain &&
  firebaseConfig.projectId &&
  firebaseConfig.appId
);

// Initialize Firebase only if credentials are available
let app = null;
let auth = null;
let db = null;
let googleProvider = null;

if (hasFirebaseCredentials) {
  // Initialize Firebase
  app = initializeApp(firebaseConfig);
  // Analytics is set up by services/app/analyticsService

  // Initialize Auth
  auth = getAuth(app);

  // Initialize Firestore
  db = getFirestore(app);

  // Initialize Google Auth Provider
  googleProvider = new GoogleAuthProvider();
  googleProvider.setCustomParameters({
    prompt: "select_account",
  });

  console.log("[Firebase] Initialized with credentials");
} else {
  console.log(
    "[Firebase] Running in development mode - Firebase disabled (no credentials)"
  );
}

/**
 * Subscribe to real-time user status updates
 * @param {string} userId - User ID to watch
 * @param {function} onChange - Callback function receiving status data
 * @returns {function} Unsubscribe function
 */
export const SnapUserStatus = (userId, onChange) => {
  if (!userId || !db) return () => {};

  const ref = doc(db, "userStatus", userId);
  const snap = onSnapshot(
    ref,
    snapshot => {
      if (snapshot.exists()) {
        onChange(snapshot.data());
      } else {
        onChange({ status: "offline", customMessage: "" });
      }
    },
    error => {
      console.error("[SnapUserStatus] Error:", error);
    }
  );

  return snap;
};

/**
 * Sign in with Google
 * Uses popup with fallback to redirect for Electron compatibility
 * @returns {Promise<{user: object, error: string|null, isNewUser: boolean}>}
 */
export const signInWithGoogle = async () => {
  try {
    console.log("[signInWithGoogle] Starting Google sign-in...");
    let result;

    try {
      // Try popup first
      result = await signInWithPopup(auth, googleProvider);
      console.log("[signInWithGoogle] Popup sign-in successful");
    } catch (popupError) {
      // User cancelled the popup - just return silently
      if (
        popupError.code === "auth/popup-closed-by-user" ||
        popupError.code === "auth/cancelled-popup-request"
      ) {
        console.log("User cancelled Google sign-in");
        return { user: null, error: null, isNewUser: false, cancelled: true };
      }
      // If popup is blocked (common in Electron), fall back to redirect
      if (popupError.code === "auth/popup-blocked") {
        console.log("Popup blocked, using redirect...");
        await signInWithRedirect(auth, googleProvider);
        // The page will redirect, so we won't reach here
        // Result will be handled by checkGoogleRedirectResult on next load
        return { user: null, error: null, isNewUser: false, redirecting: true };
      }
      throw popupError;
    }

    const user = result.user;
    const isNewUser = result._tokenResponse?.isNewUser ?? false;
    console.log(
      "[signInWithGoogle] User authenticated:",
      user.uid,
      "isNewUser:",
      isNewUser
    );

    // Accounts with two-step verification can't touch Firestore until the
    // code is entered, and they already have their documents
    const { pending } = await getTwoFactorStatus(user).catch(() => ({ pending: true }));
    if (pending) {
      return { user, error: null, isNewUser: false, twoFactorPending: true };
    }

    // Check if user document exists, create if new
    const userDoc = await getDoc(doc(db, "users", user.uid));
    console.log("[signInWithGoogle] User document exists:", userDoc.exists());
    if (!userDoc.exists()) {
      console.log("[signInWithGoogle] Creating new user document...");
      await setDoc(doc(db, "users", user.uid), {
        uid: user.uid,
        displayName: user.displayName,
        photoURL: user.photoURL,
        provider: "google",
        bio: null,
        country: null,
        socials: {
          discord: null,
          github: null,
          steam: null,
        },
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      console.log("[signInWithGoogle] User document created successfully");

      // Set initial online status
      await setDoc(doc(db, "userStatus", user.uid), {
        status: "online",
        customMessage: "",
        updatedAt: serverTimestamp(),
      });
      console.log("[signInWithGoogle] User status document created");
    }

    console.log("[signInWithGoogle] Sign-in complete, returning user");
    return { user, error: null, isNewUser };
  } catch (error) {
    console.error("Google sign-in error:", error);
    return { user: null, error: getErrorMessage(error.code), isNewUser: false };
  }
};

/**
 * Check for Google redirect result (call on app init)
 * @returns {Promise<{user: object|null, error: string|null, isNewUser: boolean}>}
 */
export const checkGoogleRedirectResult = async () => {
  try {
    const result = await getRedirectResult(auth);
    if (result) {
      const user = result.user;
      const isNewUser = result._tokenResponse?.isNewUser ?? false;

      const { pending } = await getTwoFactorStatus(user).catch(() => ({ pending: true }));
      if (pending) {
        return { user, error: null, isNewUser: false, twoFactorPending: true };
      }

      // Check if user document exists, create if new
      const userDoc = await getDoc(doc(db, "users", user.uid));
      if (!userDoc.exists()) {
        await setDoc(doc(db, "users", user.uid), {
          uid: user.uid,
          displayName: user.displayName,
          photoURL: user.photoURL,
          provider: "google",
          bio: null,
          country: null,
          socials: {
            discord: null,
            github: null,
            steam: null,
          },
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        // Set initial online status
        await setDoc(doc(db, "userStatus", user.uid), {
          status: "online",
          customMessage: "",
          updatedAt: serverTimestamp(),
        });
      }

      return { user, error: null, isNewUser };
    }
    return { user: null, error: null, isNewUser: false };
  } catch (error) {
    console.error("Google redirect result error:", error);
    return { user: null, error: getErrorMessage(error.code), isNewUser: false };
  }
};

/**
 * Send a branded verification email through the Ascendara API,
 * falling back to Firebase's built-in email if the API can't send it.
 * @param {object} user - Firebase user
 * @returns {Promise<{success: boolean, error: string|null}>}
 */
const sendVerificationEmail = async user => {
  try {
    const response = await userAuthenticatedFetch(
      user,
      `${API_URL}/account/send-verification`,
      { method: "POST" }
    );
    const result = await response.json().catch(() => ({}));
    if (response.ok) return { success: true, error: null };
    if (response.status === 429) {
      return {
        success: false,
        error: result.error || getErrorMessage("auth/too-many-requests"),
      };
    }
  } catch (error) {
    console.warn("Branded verification email failed, using Firebase:", error);
  }
  await sendEmailVerification(user);
  return { success: true, error: null };
};

/**
 * Register a new user with email and password
 * @param {string} email - User email
 * @param {string} password - User password
 * @param {string} displayName - User display name
 * @param {string} hardwareId - Optional hardware ID to register
 * @returns {Promise<{user: object, error: string|null}>}
 */
export const registerUser = async (email, password, displayName, hardwareId = null) => {
  try {
    const userCredential = await createUserWithEmailAndPassword(auth, email, password);
    const user = userCredential.user;

    // Update display name
    await updateProfile(user, { displayName });

    // Send email verification
    await sendVerificationEmail(user);

    // Create user document in Firestore with retry logic
    const maxRetries = 3;
    let firestoreSuccess = false;
    let lastError = null;

    for (let attempt = 1; attempt <= maxRetries; attempt++) {
      try {
        console.log(
          `[registerUser] Creating Firestore document (attempt ${attempt}/${maxRetries})...`
        );

        await setDoc(doc(db, "users", user.uid), {
          uid: user.uid,
          displayName,
          photoURL: null,
          bio: null,
          country: null,
          socials: {
            discord: null,
            github: null,
            steam: null,
          },
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });

        // Verify document was created
        const verifyDoc = await getDoc(doc(db, "users", user.uid));
        if (verifyDoc.exists()) {
          console.log(
            "[registerUser] Firestore document created and verified successfully"
          );
          firestoreSuccess = true;
          refreshSearchCard();
          break;
        } else {
          console.warn(
            `[registerUser] Document creation returned success but verification failed (attempt ${attempt})`
          );
          lastError = new Error("Document verification failed");
          if (attempt < maxRetries) {
            await new Promise(resolve => setTimeout(resolve, 1000 * attempt));
          }
        }
      } catch (firestoreError) {
        console.error(
          `[registerUser] Firestore error on attempt ${attempt}:`,
          firestoreError
        );
        lastError = firestoreError;
        if (attempt < maxRetries) {
          await new Promise(resolve => setTimeout(resolve, 1000 * attempt));
        }
      }
    }

    if (!firestoreSuccess) {
      console.error(
        "[registerUser] Failed to create Firestore document after all retries"
      );
      // Don't fail the entire registration - user can still log in and we'll create the doc later
      // But log this as a critical issue
      console.error(
        "[registerUser] CRITICAL: User created in Auth but not in Firestore:",
        user.uid
      );
    }

    // Set initial online status (non-blocking)
    try {
      await setDoc(doc(db, "userStatus", user.uid), {
        status: "online",
        customMessage: "",
        updatedAt: serverTimestamp(),
      });
    } catch (statusError) {
      console.warn("Failed to create user status:", statusError);
    }

    // Register hardware ID if provided (non-blocking - don't fail registration if this fails)
    if (hardwareId) {
      try {
        // A device whose account was removed keeps its record, so its trial is
        // spent: the new account signs up without a trial and isn't linked to it.
        const existing = await getDoc(doc(db, "hardwareIds", hardwareId));
        if (existing.exists()) {
          return { user, error: null, firestoreCreated: firestoreSuccess };
        }
        const createdAt = new Date();
        const trialEndDate = new Date(createdAt.getTime() + 7 * 24 * 60 * 60 * 1000);

        await setDoc(doc(db, "hardwareIds", hardwareId), {
          hardwareId,
          userId: user.uid,
          createdAt: serverTimestamp(),
          trialEndDate: Timestamp.fromDate(trialEndDate),
        });
        await savePrivateHardwareId(user.uid, hardwareId);
      } catch (hwError) {
        console.warn("Hardware ID registration failed:", hwError);
        // Don't fail the registration - hardware ID will be registered on next access check
      }
    }

    return { user, error: null, firestoreCreated: firestoreSuccess };
  } catch (error) {
    console.error("Registration error:", error);
    return { user: null, error: getErrorMessage(error.code) };
  }
};

/**
 * Sign in user with email and password
 * @param {string} email - User email
 * @param {string} password - User password
 * @returns {Promise<{user: object, error: string|null}>}
 */
export const loginUser = async (email, password) => {
  try {
    const userCredential = await signInWithEmailAndPassword(auth, email, password);
    const user = userCredential.user;
    // Unknown status counts as pending so a failed check never skips the code
    const { pending } = await getTwoFactorStatus(user).catch(() => ({ pending: true }));
    return { user, error: null, twoFactorPending: pending };
  } catch (error) {
    console.error("Login error:", error);
    return { user: null, error: getErrorMessage(error.code) };
  }
};

/**
 * Sign out the current user
 * @returns {Promise<{success: boolean, error: string|null}>}
 */
export const logoutUser = async () => {
  try {
    invalidateAscendAccessCache();
    await updateUserStatus("offline", "", true, false);
    await signOut(auth);
    invalidateAscendAccessCache();
    return { success: true, error: null };
  } catch (error) {
    console.error("Logout error:", error);
    return { success: false, error: getErrorMessage(error.code) };
  }
};

/**
 * Send password reset email
 * @param {string} email - User email
 * @returns {Promise<{success: boolean, error: string|null}>}
 */
export const resetPassword = async email => {
  try {
    try {
      const response = await fetch(`${API_URL}/account/send-password-reset`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email }),
      });
      const result = await response.json().catch(() => ({}));
      if (response.ok) return { success: true, error: null };
      if (response.status === 400 || response.status === 429) {
        return {
          success: false,
          error: result.error || "An unexpected error occurred",
          retryAfter: result.retryAfter || null,
        };
      }
    } catch (error) {
      console.warn("Branded password reset email failed, using Firebase:", error);
    }
    await sendPasswordResetEmail(auth, email);
    return { success: true, error: null };
  } catch (error) {
    console.error("Password reset error:", error);
    return { success: false, error: getErrorMessage(error.code) };
  }
};

/**
 * Update user profile
 * @param {object} profileData - Profile data to update (displayName, photoURL)
 * @returns {Promise<{success: boolean, error: string|null}>}
 */
export const updateUserProfile = async profileData => {
  try {
    const user = auth.currentUser;
    if (!user) {
      return { success: false, error: "No user logged in" };
    }

    await updateProfile(user, profileData);

    // Update Firestore document - only update specific fields to avoid deleting other data
    const updateData = {
      updatedAt: serverTimestamp(),
    };

    // Only add fields that are actually in profileData
    if (profileData.displayName !== undefined) {
      updateData.displayName = profileData.displayName;
    }
    if (profileData.photoURL !== undefined) {
      updateData.photoURL = profileData.photoURL;
    }

    await updateDoc(doc(db, "users", user.uid), updateData);
    refreshSearchCard(profileData);

    return { success: true, error: null };
  } catch (error) {
    console.error("Profile update error:", error);
    return { success: false, error: getErrorMessage(error.code) };
  }
};

/**
 * Update extended profile data (bio, country, socials)
 * @param {object} profileData - Extended profile data
 * @returns {Promise<{success: boolean, error: string|null}>}
 */
export const updateExtendedProfile = async profileData => {
  try {
    const user = auth.currentUser;
    if (!user) {
      return { success: false, error: "No user logged in" };
    }

    // Validate bio length
    if (profileData.bio && profileData.bio.length > 100) {
      return { success: false, error: "Bio must be 100 characters or less" };
    }

    // Update Firestore document with extended profile data
    await updateDoc(doc(db, "users", user.uid), {
      bio: profileData.bio || null,
      country: profileData.country || null,
      socials: {
        linkedDiscord: profileData.socials?.linkedDiscord || null,
        epicId: profileData.socials?.epicId || null,
        github: profileData.socials?.github || null,
        steam: profileData.socials?.steam || null,
      },
      updatedAt: serverTimestamp(),
    });

    return { success: true, error: null };
  } catch (error) {
    console.error("Extended profile update error:", error);
    return { success: false, error: error.message };
  }
};

/**
 * Change user password
 * @param {string} currentPassword - Current password for reauthentication
 * @param {string} newPassword - New password
 * @returns {Promise<{success: boolean, error: string|null}>}
 */
export const changePassword = async (currentPassword, newPassword) => {
  try {
    const user = auth.currentUser;
    if (!user || !user.email) {
      return { success: false, error: "No user logged in" };
    }

    // Reauthenticate user
    const credential = EmailAuthProvider.credential(user.email, currentPassword);
    await reauthenticate(user, credential);

    // Update password
    await updatePassword(user, newPassword);

    return { success: true, error: null };
  } catch (error) {
    console.error("Password change error:", error);
    return { success: false, error: getErrorMessage(error.code) };
  }
};

/**
 * Request account deletion (sends request to API for manual processing)
 * @param {string} password - Current password for reauthentication
 * @returns {Promise<{success: boolean, error: string|null}>}
 */
export const deleteAccount = async (password, reason) => {
  try {
    const user = auth.currentUser;
    if (!user || !user.email) {
      return { success: false, error: "No user logged in" };
    }

    // Reauthenticate user to verify password
    const credential = EmailAuthProvider.credential(user.email, password);
    await reauthenticate(user, credential);

    // Get user data for the request
    const userDoc = await getDoc(doc(db, "users", user.uid));
    const userData = userDoc.exists() ? userDoc.data() : {};

    // Send deletion request to API
    const response = await userAuthenticatedFetch(
      user,
      `${API_URL}/account/request-deletion`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          userId: user.uid,
          email: user.email,
          displayName: userData.displayName || user.displayName || "Unknown",
          reason: reason?.trim() || "",
        }),
      }
    );

    const result = await response.json();

    if (result.success) {
      return { success: true, error: null };
    } else {
      return {
        success: false,
        error: result.error || "Failed to submit deletion request",
      };
    }
  } catch (error) {
    console.error("Account deletion request error:", error);
    return {
      success: false,
      error: getErrorMessage(error.code) || "Failed to submit request",
    };
  }
};

/**
 * Delete a freshly created account (no reauthentication needed)
 * Used when hardware ID check fails after Google sign-in
 * @returns {Promise<{success: boolean, error: string|null}>}
 */
export const deleteNewAccount = async () => {
  try {
    const user = auth.currentUser;
    if (!user) {
      return { success: false, error: "No user logged in" };
    }

    const uid = user.uid;

    // Delete Firestore documents
    try {
      await deleteDoc(privateAccountRef(uid));
    } catch (e) {
      console.warn("Failed to delete private account doc:", e);
    }

    try {
      await deleteDoc(doc(db, "users", uid));
    } catch (e) {
      console.warn("Failed to delete user doc:", e);
    }

    try {
      await deleteDoc(doc(db, "userStatus", uid));
    } catch (e) {
      console.warn("Failed to delete userStatus doc:", e);
    }

    // Delete user account from Firebase Auth
    await deleteUser(user);

    return { success: true, error: null };
  } catch (error) {
    console.error("New account deletion error:", error);
    return { success: false, error: error.message };
  }
};

/**
 * Subscribe to real-time updates of a user's Firestore document.
 * This ensures fields like ascendSubscription.active stay in sync with
 * server-side changes (e.g. Stripe webhooks expiring/cancelling a
 * subscription) instead of relying on a stale one-time fetch.
 * @param {string} uid - User ID
 * @param {(data: object|null) => void} callback - Called with normalized user data (or null)
 * @returns {() => void} unsubscribe function
 */
export const subscribeToUserData = (uid, callback) => {
  if (!uid || !db) return () => {};

  const docRef = doc(db, "users", uid);
  return onSnapshot(
    docRef,
    docSnap => {
      if (docSnap.exists()) {
        const data = docSnap.data();
        syncAscendAccessWithUserSnapshot(uid, data);
        callback({
          ...data,
          bio: data.bio || null,
          country: data.country || null,
          socials: {
            linkedDiscord: data.socials?.linkedDiscord || null,
            epicId: data.socials?.epicId || null,
            github: data.socials?.github || null,
            steam: data.socials?.steam || null,
          },
        });
      } else {
        syncAscendAccessWithUserSnapshot(uid, null);
        callback(null);
      }
    },
    error => {
      console.error("subscribeToUserData error:", error);
    }
  );
};

// Fields the API's user search index shows on a result card
const SEARCH_CARD_FIELDS = [
  "displayName",
  "photoURL",
  "bio",
  "country",
  "socials",
  "private",
  "preventFriendRequests",
];

// Best effort: tells the API to re-read the signed-in user's search card after
// a profile edit. Without it the card catches up at the next index rebuild.
const refreshSearchCard = (changed = null) => {
  const user = auth.currentUser;
  if (!user) return;
  if (changed && !SEARCH_CARD_FIELDS.some(field => changed[field] !== undefined)) return;
  userAuthenticatedFetch(user, `${API_URL}/ascend/users/search/refresh`, {
    method: "POST",
  }).catch(error => console.warn("Failed to refresh search card:", error));
};

/**
 * Get user data from Firestore
 * @param {string} uid - User ID
 * @returns {Promise<{data: object|null, error: string|null}>}
 */
export const getUserData = async uid => {
  try {
    const docRef = doc(db, "users", uid);
    const docSnap = await getDoc(docRef);

    if (docSnap.exists()) {
      // Ensure all expected fields exist with defaults
      const data = docSnap.data();
      return {
        data: {
          ...data,
          bio: data.bio || null,
          country: data.country || null,
          socials: {
            linkedDiscord: data.socials?.linkedDiscord || null,
            epicId: data.socials?.epicId || null,
            github: data.socials?.github || null,
            steam: data.socials?.steam || null,
          },
        },
        error: null,
      };
    } else {
      // Return null data - document creation should happen during sign-in/registration
      return { data: null, error: "User data not found" };
    }
  } catch (error) {
    console.error("Get user data error:", error);
    return { data: null, error: getErrorMessage(error.code) };
  }
};

/**
 * Update user data in Firestore
 * @param {string} uid - User ID
 * @param {object} data - Data to update
 * @returns {Promise<{success: boolean, error: string|null}>}
 */
export const updateUserData = async (uid, data) => {
  try {
    // Build update object with only safe fields
    const updateData = {
      updatedAt: serverTimestamp(),
    };

    // Allowed fields that can be updated
    const allowedFields = [
      "bio",
      "country",
      "socials",
      "displayName",
      "photoURL",
      "cloudLibrary",
      "profileStats",
      "private",
      "hidePartnerAds",
      "preventFriendRequests",
    ];

    for (const field of allowedFields) {
      if (data[field] !== undefined) {
        updateData[field] = data[field];
      }
    }

    await updateDoc(doc(db, "users", uid), updateData);
    if (uid === auth.currentUser?.uid) refreshSearchCard(data);
    return { success: true, error: null };
  } catch (error) {
    console.error("Update user data error:", error);
    return { success: false, error: getErrorMessage(error.code) };
  }
};

/**
 * Subscribe to auth state changes
 * @param {function} callback - Callback function receiving user object or null
 * @returns {function} Unsubscribe function
 */
export const subscribeToAuthChanges = callback => {
  if (!auth) {
    console.warn("[Firebase] Auth not initialized, returning no-op unsubscribe");
    return () => {};
  }
  let lastAuthUid = undefined;
  return onAuthStateChanged(auth, user => {
    const nextUid = user?.uid ?? null;
    if (
      (lastAuthUid !== undefined && nextUid !== lastAuthUid) ||
      (lastVerifiedAccessUid !== null && nextUid !== lastVerifiedAccessUid)
    ) {
      invalidateAscendAccessCache();
    }
    lastAuthUid = nextUid;
    callback(user);
  });
};

/**
 * Subscribe to ID token changes, including the hourly refresh
 * @param {function} callback - Called with the user or null
 * @returns {function} Unsubscribe function
 */
export const subscribeToIdTokenChanges = callback => {
  if (!auth) return () => {};
  return onIdTokenChanged(auth, callback);
};

/**
 * Get current user
 * @returns {object|null} Current user or null
 */
export const getCurrentUser = () => {
  if (!auth) return null;
  return auth.currentUser;
};

/**
 * Resend email verification
 * @returns {Promise<{success: boolean, error: string|null}>}
 */
export const resendVerificationEmail = async () => {
  try {
    const user = auth.currentUser;
    if (!user) {
      return { success: false, error: "No user logged in" };
    }

    return await sendVerificationEmail(user);
  } catch (error) {
    console.error("Resend verification error:", error);
    return { success: false, error: getErrorMessage(error.code) };
  }
};

/**
 * Check that an email's domain can receive mail before creating an account
 * @param {string} email - Email address
 * @returns {Promise<boolean>} false only when the API is sure the domain has no mail server
 */
export const checkEmailDomain = async email => {
  try {
    const response = await fetch(`${API_URL}/account/check-email-domain`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...getClientVersionHeaders() },
      body: JSON.stringify({ email }),
    });
    if (!response.ok) return true;
    const result = await response.json();
    return result.acceptsMail !== false;
  } catch (error) {
    console.warn("Email domain check failed:", error);
    return true;
  }
};

/**
 * Change the email of an account that hasn't verified it yet, and send a new link
 * @param {string} email - The corrected email address
 * @returns {Promise<{success: boolean, code: string|null, error: string|null}>}
 */
export const changeUnverifiedEmail = async email => {
  try {
    const user = auth.currentUser;
    if (!user) {
      return { success: false, code: null, error: "No user logged in" };
    }
    const response = await userAuthenticatedFetch(
      user,
      `${API_URL}/account/change-unverified-email`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email }),
      }
    );
    const result = await response.json().catch(() => ({}));
    if (!response.ok) {
      return { success: false, code: result.code || null, error: result.error || null };
    }
    // Pick up the new email in the session and its ID token
    await user.reload();
    await user.getIdToken(true);
    return { success: true, code: null, error: null };
  } catch (error) {
    console.error("Change unverified email error:", error);
    return { success: false, code: null, error: getErrorMessage(error.code) };
  }
};

/**
 * Reload current user to get updated emailVerified status
 * @returns {Promise<{success: boolean, user: object|null, error: string|null}>}
 */
export const reloadCurrentUser = async () => {
  try {
    const user = auth.currentUser;
    if (!user) {
      return { success: false, user: null, error: "No user logged in" };
    }

    await user.reload();
    return { success: true, user: auth.currentUser, error: null };
  } catch (error) {
    console.error("Reload user error:", error);
    return { success: false, user: null, error: getErrorMessage(error.code) };
  }
};

/**
 * Read two-step verification state from the ID token's custom claims
 * @param {object} user - Firebase user
 * @param {boolean} forceRefresh - Fetch fresh claims instead of the cached token
 * @returns {Promise<{enabled: boolean, pending: boolean}>} pending means this
 * sign-in still needs the emailed code
 */
export const getTwoFactorStatus = async (user, forceRefresh = false) => {
  const { claims } = await user.getIdTokenResult(forceRefresh);
  const enabled = claims.tfa === true;
  const sessions = Array.isArray(claims.tfa_sessions) ? claims.tfa_sessions : [];
  return { enabled, pending: enabled && !sessions.includes(claims.auth_time) };
};

const twoFactorRequest = async (path, body) => {
  const user = auth?.currentUser;
  if (!user) return { success: false, error: "No user logged in" };
  try {
    const response = await userAuthenticatedFetch(
      user,
      `${API_URL}/account/2fa/${path}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      }
    );
    const result = await response.json().catch(() => ({}));
    if (!response.ok) {
      return {
        success: false,
        error: result.error || "An unexpected error occurred",
        retryAfter: result.retryAfter,
      };
    }
    // The API changes custom claims, which only arrive with a fresh token
    if (path !== "send-code") await user.getIdToken(true);
    return { ...result, success: true, error: null };
  } catch (error) {
    console.error(`Two-step verification ${path} error:`, error);
    return { success: false, error: getErrorMessage("auth/network-request-failed") };
  }
};

/**
 * Email a two-step verification code
 * @param {"signin"|"enable"|"disable"} purpose
 * @returns {Promise<{success: boolean, error: string|null, retryAfter?: number}>}
 */
export const sendTwoFactorCode = purpose => twoFactorRequest("send-code", { purpose });

/** Finish signing in with the emailed code */
export const verifyTwoFactorCode = code => twoFactorRequest("verify", { code });

/** Turn on two-step verification with a code sent for "enable" */
export const enableTwoFactor = code => twoFactorRequest("enable", { code });

/** Turn off two-step verification with a code sent for "disable" */
export const disableTwoFactor = code => twoFactorRequest("disable", { code });

// Reauthenticating gives the token a new auth_time, which two-step verification
// treats as a new sign-in. A token from before proves this session was verified.
const reauthenticate = async (user, credential) => {
  const previousToken = await user.getIdToken();
  await reauthenticateWithCredential(user, credential);
  if (!(await getTwoFactorStatus(user)).pending) return;
  await twoFactorRequest("carry-session", { previousToken });
};

// Serialize writes so lifecycle and manual changes reach Firestore in order.
let statusWriteQueue = Promise.resolve();

// Omitted fields are preserved. Only explicit user choices save a preference.
export const updateUserStatus = (
  status,
  customMessage,
  immediate = false,
  savePreference = true
) => {
  const userId = auth.currentUser?.uid;
  const write = async () => {
    if (!userId || auth.currentUser?.uid !== userId) {
      return { success: false, error: "Not authenticated" };
    }
    try {
      const data = { updatedAt: serverTimestamp() };
      if (status !== undefined) {
        data.status = status;
        if (savePreference && status !== "offline") data.preferredStatus = status;
      }
      if (customMessage !== undefined) data.customMessage = customMessage;
      await setDoc(doc(db, "userStatus", userId), data, { merge: true });
      clearUserCache(userId);
      return { success: true, error: null };
    } catch (error) {
      console.error("Update status error:", error);
      return { success: false, error: error.message };
    }
  };
  statusWriteQueue = statusWriteQueue.then(write, write);
  return statusWriteQueue;
};

export const subscribeToUserStatus = (userId, callback) =>
  onSnapshot(
    doc(db, "userStatus", userId),
    snapshot => {
      callback(snapshot.exists() ? snapshot.data() : null);
    },
    error => console.error("Status subscription error:", error)
  );

/**
 * Get user status
 * @param {string} userId - User ID to get status for
 * @returns {Promise<{data: object|null, error: string|null}>}
 */
export const getUserStatus = async userId => {
  try {
    const statusDoc = await getDoc(doc(db, "userStatus", userId));
    if (statusDoc.exists()) {
      return { data: statusDoc.data(), error: null };
    }
    return { data: { status: "offline", customMessage: "" }, error: null };
  } catch (error) {
    console.error("Get status error:", error);
    return { data: null, error: error.message };
  }
};

/**
 * Sync local profile stats to Ascend.
 *
 * @param {object} profileData - May contain `joinDate`; other fields ignored.
 * @returns {Promise<{success: boolean, error: string|null}>}
 */
export const syncProfileToAscend = async profileData => {
  const result = await recomputeProfileStats(profileData?.joinDate || null);
  return { success: result.success, error: result.error };
};

/**
 * Get synced profile stats from Ascend
 * @param {string} userId - User ID (optional, defaults to current user)
 * @returns {Promise<{data: object|null, error: string|null}>}
 */
export const getProfileStats = async (userId = null) => {
  try {
    const targetUserId = userId || auth.currentUser?.uid;
    if (!targetUserId) {
      return { data: null, error: "Not authenticated" };
    }

    const userDoc = await getDoc(doc(db, "users", targetUserId));
    if (userDoc.exists()) {
      const data = userDoc.data();
      return { data: data.profileStats || null, error: null };
    }
    return { data: null, error: null };
  } catch (error) {
    console.error("Get status error:", error);
    return { data: null, error: error.message };
  }
};

// ==================== CLOUD LIBRARY ====================

/**
 * Sync local game library to cloud
 * @param {Array} games - Array of game objects to sync
 * @returns {Promise<{success: boolean, error: string|null}>}
 */
export const syncCloudLibrary = async games => {
  try {
    const user = auth.currentUser;
    if (!user) {
      return { success: false, error: "Not authenticated" };
    }

    // Favorites live in localStorage, not in the game JSON files
    let localFavorites = new Set();
    try {
      localFavorites = new Set(
        JSON.parse(localStorage.getItem("game-favorites") || "[]")
      );
    } catch (_) {
      // Non-fatal — games simply sync as not favorited
    }

    // Transform games to a storable format
    const localGamesData = games
      .filter(game => !game.privateSource)
      .map(game => ({
        name: game.game || game.name,
        // Store gameID for non-custom games (used for fetching game images/info)
        gameID: !game.isCustom && !game.custom && game.gameID ? game.gameID : null,
        version: game.version || null,
        online: game.online || false,
        dlc: game.dlc || false,
        isVr: game.isVr || false,
        isCustom: game.isCustom || game.custom || false,
        playTime: game.playTime || 0,
        launchCount: game.launchCount || 0,
        lastPlayed: game.lastPlayed || null,
        completed: game.completed || false,
        favorite: localFavorites.has(game.game || game.name),
        // Store achievement summary for quick display
        achievementStats: game.achievementStats
          ? {
              total: game.achievementStats.total || 0,
              unlocked: game.achievementStats.unlocked || 0,
              percentage: game.achievementStats.percentage || 0,
            }
          : null,
      }));

    // Get existing cloud library to merge (don't delete games that were removed locally)
    const userDoc = await getDoc(doc(db, "users", user.uid));
    const existingCloudLibrary = userDoc.exists() ? userDoc.data().cloudLibrary : null;
    const existingGames = existingCloudLibrary?.games || [];

    // Merge: keep existing cloud games, update/add local games. Keyed the way
    // the server's playtime ledger keys games (trimmed, case-insensitive), so
    // name variants can't become duplicate entries.
    const mergedGamesMap = new Map();
    const gameKey = name => (name || "").trim().toLowerCase();

    // First, add all existing cloud games (collapsing old duplicates)
    existingGames.forEach(game => {
      const existing = mergedGamesMap.get(gameKey(game.name));
      if (!existing || (game.playTime || 0) > (existing.playTime || 0)) {
        mergedGamesMap.set(gameKey(game.name), game);
      }
    });

    // Then, update/add local games (local data takes priority for games that exist locally)
    localGamesData.forEach(game => {
      const existing = mergedGamesMap.get(gameKey(game.name));
      if (existing) {
        // Merge: keep higher playtime, launch count, and update other fields
        mergedGamesMap.set(gameKey(game.name), {
          ...game,
          playTime: Math.max(game.playTime || 0, existing.playTime || 0),
          launchCount: Math.max(game.launchCount || 0, existing.launchCount || 0),
          // Keep achievement stats if local has them, otherwise keep cloud
          achievementStats: game.achievementStats || existing.achievementStats,
          // Keep gameID if local has it, otherwise keep cloud's gameID
          gameID: game.gameID || existing.gameID || null,
        });
      } else {
        mergedGamesMap.set(gameKey(game.name), game);
      }
    });

    // Firestore rejects undefined values – strip them from every game object
    const stripUndefined = obj => {
      if (Array.isArray(obj)) return obj.map(stripUndefined);
      if (obj !== null && typeof obj === "object") {
        return Object.fromEntries(
          Object.entries(obj)
            .filter(([, v]) => v !== undefined)
            .map(([k, v]) => [k, stripUndefined(v)])
        );
      }
      return obj;
    };

    const mergedGames = Array.from(mergedGamesMap.values()).map(stripUndefined);

    // Calculate achievement totals
    const gamesWithAchievements = mergedGames.filter(g => g.achievementStats);
    const totalAchievements = gamesWithAchievements.reduce(
      (acc, g) => acc + (g.achievementStats?.total || 0),
      0
    );
    const unlockedAchievements = gamesWithAchievements.reduce(
      (acc, g) => acc + (g.achievementStats?.unlocked || 0),
      0
    );

    await updateDoc(doc(db, "users", user.uid), {
      cloudLibrary: {
        games: mergedGames,
        totalGames: mergedGames.length,
        totalPlaytime: mergedGames.reduce((acc, g) => acc + (g.playTime || 0), 0),
        totalAchievements: totalAchievements,
        unlockedAchievements: unlockedAchievements,
        gamesWithAchievements: gamesWithAchievements.length,
        lastSynced: new Date().toISOString(),
        // Synced favorites are managed by updateCloudFavorites — carry them over
        ...(existingCloudLibrary?.favorites && {
          favorites: existingCloudLibrary.favorites,
        }),
      },
      updatedAt: serverTimestamp(),
    });

    return { success: true, error: null };
  } catch (error) {
    console.error("Sync cloud library error:", error);
    return { success: false, error: error.message };
  }
};

/**
 * Atomically apply a single game session's deltas to the cloud.
 *
 * Cloud-first profile sync: instead of clobbering cloud playtime with whatever
 * local just happens to hold, we add the delta the user actually accumulated
 * during this session. This is the foundation of the "Steam-like" unified
 * profile — the cloud is authoritative and grows monotonically across devices.
 *
 * Uses a Firestore transaction so concurrent launches on multiple devices
 * cannot corrupt the per-game array. Only positive deltas are applied
 * (clamped to >= 0) so a buggy / reset local file can never decrement totals.
 *
 * @param {string} gameName - Game identifier (matches cloudLibrary.games[*].name).
 * @param {object} deltas
 * @param {number} [deltas.playtimeDelta=0] - Seconds played this session.
 * @param {number} [deltas.launchesDelta=0] - Launches added this session (usually 1).
 * @param {string|null} [deltas.lastPlayed=null] - ISO timestamp of session end.
 * @param {boolean} [deltas.completed] - If true, sets completed=true (never unsets).
 * @param {boolean} [deltas.favorite] - If true, sets favorite=true (never unsets).
 * @param {object} [meta] - Optional metadata for new game entries.
 * @param {boolean} [meta.isCustom=false]
 * @param {string|null} [meta.gameID=null]
 * @returns {Promise<{success: boolean, applied: object|null, error: string|null}>}
 */
export const applyGameSessionDelta = async (gameName, deltas = {}, meta = {}) => {
  try {
    const user = auth.currentUser;
    if (!user) {
      return { success: false, applied: null, error: "Not authenticated" };
    }

    const name = (gameName || "").trim();
    if (!name) {
      return { success: false, applied: null, error: "Missing gameName" };
    }

    const playtimeDelta = Math.max(0, Math.floor(deltas.playtimeDelta || 0));
    const launchesDelta = Math.max(0, Math.floor(deltas.launchesDelta || 0));
    const lastPlayed = deltas.lastPlayed || null;
    const setCompleted = deltas.completed === true;
    const setFavorite = deltas.favorite === true;

    // Nothing to do — short-circuit before hitting Firestore.
    if (
      playtimeDelta === 0 &&
      launchesDelta === 0 &&
      !lastPlayed &&
      !setCompleted &&
      !setFavorite
    ) {
      return { success: true, applied: null, error: null };
    }

    const userRef = doc(db, "users", user.uid);

    const applied = await runTransaction(db, async tx => {
      const snap = await tx.get(userRef);
      const data = snap.exists() ? snap.data() : {};
      const cloudLibrary = data.cloudLibrary || {};
      const games = Array.isArray(cloudLibrary.games) ? [...cloudLibrary.games] : [];

      const idx = games.findIndex(
        g => (g?.name || "").toLowerCase() === name.toLowerCase()
      );

      const nowIso = new Date().toISOString();

      let updated;
      if (idx === -1) {
        // First time we've seen this game in the cloud — create an entry.
        updated = {
          name,
          gameID: meta.gameID || null,
          isCustom: !!meta.isCustom,
          playTime: playtimeDelta,
          launchCount: launchesDelta,
          lastPlayed: lastPlayed || (launchesDelta > 0 ? nowIso : null),
          completed: setCompleted,
          favorite: setFavorite,
        };
        games.push(updated);
      } else {
        const existing = games[idx] || {};
        const newerLastPlayed = (() => {
          if (!lastPlayed) return existing.lastPlayed || null;
          if (!existing.lastPlayed) return lastPlayed;
          return new Date(lastPlayed) > new Date(existing.lastPlayed)
            ? lastPlayed
            : existing.lastPlayed;
        })();

        updated = {
          ...existing,
          playTime: (existing.playTime || 0) + playtimeDelta,
          launchCount: (existing.launchCount || 0) + launchesDelta,
          lastPlayed: newerLastPlayed,
          completed: existing.completed || setCompleted,
          favorite: existing.favorite || setFavorite,
        };
        games[idx] = updated;
      }

      const totalPlaytime = games.reduce((acc, g) => acc + (g.playTime || 0), 0);

      const newCloudLibrary = {
        ...cloudLibrary,
        games,
        totalGames: games.length,
        totalPlaytime,
        lastSynced: nowIso,
      };

      tx.set(
        userRef,
        {
          cloudLibrary: newCloudLibrary,
          updatedAt: serverTimestamp(),
        },
        { merge: true }
      );

      return updated;
    });

    return { success: true, applied, error: null };
  } catch (error) {
    console.error("applyGameSessionDelta error:", error);
    return { success: false, applied: null, error: error.message };
  }
};

/**
 * Trigger a server-side recompute of the authenticated user's profileStats.
 *
 * Level / XP / playtime are computed exclusively by the API at
 * `api.ascendara.app` from the user's `cloudLibrary` document so the values
 * are device-independent and tamper-resistant. The client never recomputes
 * these numbers — it just reads `profileStats` from Firestore for display.
 *
 * Callers (e.g. `gameSessionTracker.recordSessionEnd`) invoke this after
 * pushing a per-game session delta. Failures are non-fatal — the next
 * recompute will reconcile.
 *
 * @returns {Promise<{success: boolean, stats: object|null, error: string|null}>}
 */
export const recomputeProfileStats = async (joinDate = null) => {
  try {
    const user = auth.currentUser;
    if (!user) {
      return { success: false, stats: null, error: "Not authenticated" };
    }

    const response = await userAuthenticatedFetch(
      user,
      `${API_URL}/v3/profile/recompute-stats`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify(joinDate ? { joinDate } : {}),
      }
    );

    if (!response.ok) {
      const errBody = await response.text().catch(() => "");
      return {
        success: false,
        stats: null,
        error: `HTTP ${response.status}: ${errBody}`,
      };
    }

    const data = await response.json();
    return { success: !!data.success, stats: data.stats || null, error: null };
  } catch (error) {
    console.error("recomputeProfileStats error:", error);
    return { success: false, stats: null, error: error.message };
  }
};

/**
 * Sync individual game achievements to cloud (full achievement data)
 * @param {string} gameName - Name of the game
 * @param {boolean} isCustom - Whether it's a custom game
 * @param {object} achievementData - Full achievement data object
 * @returns {Promise<{success: boolean, error: string|null, data?: object}>}
 */
export const syncGameAchievements = async (gameName, isCustom, achievementData) => {
  try {
    const user = auth.currentUser;
    if (!user) {
      return { success: false, error: "Not authenticated" };
    }

    if (!achievementData?.achievements) {
      return { success: false, error: "No achievement data provided" };
    }

    // Store achievements in a subcollection for the game
    const gameAchievementsRef = doc(db, "users", user.uid, "gameAchievements", gameName);

    // Keep unlocks another device already uploaded, so a device that hasn't
    // pulled them yet can't lock them again
    const existing = await getDoc(gameAchievementsRef);
    const cloudUnlocks = new Map();
    for (const ach of existing.exists() ? existing.data().achievements || [] : []) {
      if (ach.achieved) cloudUnlocks.set(ach.achID || ach.name, ach.unlockTime || null);
    }

    const achievements = achievementData.achievements.map(ach => {
      const name = ach.message || ach.name || "Unknown";
      const key = ach.achID || name;
      return {
        achID: ach.achID || null,
        name,
        description: ach.description || "",
        icon: ach.icon || null,
        achieved: !!ach.achieved || cloudUnlocks.has(key),
        unlockTime: ach.achieved ? ach.unlockTime || null : cloudUnlocks.get(key) || null,
      };
    });
    const data = {
      gameName: gameName,
      isCustom: isCustom || false,
      achievements,
      totalAchievements: achievements.length,
      unlockedAchievements: achievements.filter(a => a.achieved).length,
      lastSynced: new Date().toISOString(),
    };

    await setDoc(gameAchievementsRef, data);

    return { success: true, error: null, data };
  } catch (error) {
    console.error("Sync game achievements error:", error);
    return { success: false, error: error.message };
  }
};

/**
 * Get game achievements from cloud
 * @param {string} gameName - Name of the game
 * @returns {Promise<{data: object|null, error: string|null}>}
 */
export const getGameAchievements = async gameName => {
  try {
    const user = auth.currentUser;
    if (!user) {
      return { data: null, error: "Not authenticated" };
    }

    const gameAchievementsRef = doc(db, "users", user.uid, "gameAchievements", gameName);
    const docSnap = await getDoc(gameAchievementsRef);

    if (docSnap.exists()) {
      return { data: docSnap.data(), error: null };
    }
    return { data: null, error: null };
  } catch (error) {
    console.error("Get game achievements error:", error);
    return { data: null, error: error.message };
  }
};

/**
 * Get all synced game achievements from cloud
 * @returns {Promise<{data: Array|null, error: string|null}>}
 */
export const getAllGameAchievements = async () => {
  try {
    const user = auth.currentUser;
    if (!user) {
      return { data: null, error: "Not authenticated" };
    }

    const achievementsRef = collection(db, "users", user.uid, "gameAchievements");
    const querySnapshot = await getDocs(achievementsRef);

    const achievements = [];
    querySnapshot.forEach(doc => {
      achievements.push({ id: doc.id, ...doc.data() });
    });

    return { data: achievements, error: null };
  } catch (error) {
    console.error("Get all game achievements error:", error);
    return { data: null, error: error.message };
  }
};

/**
 * Get cloud library data
 * @param {string} userId - User ID (optional, defaults to current user)
 * @returns {Promise<{data: object|null, error: string|null}>}
 */
export const getCloudLibrary = async (userId = null) => {
  try {
    const targetUserId = userId || auth.currentUser?.uid;
    if (!targetUserId) {
      return { data: null, error: "Not authenticated" };
    }

    const userDoc = await getDoc(doc(db, "users", targetUserId));
    if (userDoc.exists()) {
      const data = userDoc.data();
      return { data: data.cloudLibrary || null, error: null };
    }
    return { data: null, error: null };
  } catch (error) {
    console.error("Get cloud library error:", error);
    return { data: null, error: error.message };
  }
};

/**
 * Atomically merge the synced favorites list stored at `cloudLibrary.favorites`.
 *
 * The merge itself is supplied by the caller (see `favoritesCloudSync.js`) so
 * it runs against the freshest cloud snapshot inside a transaction — two
 * devices toggling favorites at the same time cannot overwrite each other.
 *
 * @param {function(Array): {entries: Array, changed: boolean}} mergeFn -
 *   Receives the cloud entries, returns the merged entries and whether the
 *   cloud copy needs to be rewritten.
 * @returns {Promise<{success: boolean, entries: Array|null, error: string|null}>}
 */
export const updateCloudFavorites = async mergeFn => {
  try {
    const user = auth.currentUser;
    if (!user) {
      return { success: false, entries: null, error: "Not authenticated" };
    }

    const userRef = doc(db, "users", user.uid);

    const entries = await runTransaction(db, async tx => {
      const snap = await tx.get(userRef);
      // The user document is created during sign-in/registration — never here.
      if (!snap.exists()) {
        throw new Error("User data not found");
      }

      const cloudEntries = snap.data().cloudLibrary?.favorites;
      const merged = mergeFn(Array.isArray(cloudEntries) ? cloudEntries : []);

      if (merged.changed) {
        tx.update(userRef, {
          "cloudLibrary.favorites": merged.entries,
          updatedAt: serverTimestamp(),
        });
      }

      return merged.entries;
    });

    return { success: true, entries, error: null };
  } catch (error) {
    console.error("updateCloudFavorites error:", error);
    return { success: false, entries: null, error: error.message };
  }
};

/**
 * Atomically merge the synced Play Later and folder entries, kept in the owner-only
 * users/{uid}/private/library.
 * @param {function(Array): {entries: Array, changed: boolean}} mergeFn - Receives the
 *   cloud entries, returns the merged ones and whether the cloud copy needs rewriting
 * @returns {Promise<{success: boolean, entries: Array|null, error: string|null}>}
 */
export const updateCloudCollections = async mergeFn => {
  try {
    const user = auth.currentUser;
    if (!user) {
      return { success: false, entries: null, error: "Not authenticated" };
    }

    const libraryRef = doc(db, "users", user.uid, "private", "library");
    const entries = await runTransaction(db, async tx => {
      const snap = await tx.get(libraryRef);
      const cloudEntries = snap.exists() ? snap.data().entries : null;
      const merged = mergeFn(Array.isArray(cloudEntries) ? cloudEntries : []);
      if (merged.changed) {
        tx.set(libraryRef, { entries: merged.entries, updatedAt: serverTimestamp() });
      }
      return merged.entries;
    });

    return { success: true, entries, error: null };
  } catch (error) {
    console.warn("updateCloudCollections error:", error);
    return { success: false, entries: null, error: error.message };
  }
};

/**
 * Delete a game from cloud library (manual deletion only)
 * @param {string} gameName - Name of the game to delete
 * @returns {Promise<{success: boolean, error: string|null}>}
 */
export const deleteCloudGame = async gameName => {
  try {
    const user = auth.currentUser;
    if (!user) {
      return { success: false, error: "Not authenticated" };
    }

    // Get current cloud library
    const userDoc = await getDoc(doc(db, "users", user.uid));
    if (!userDoc.exists()) {
      return { success: false, error: "User data not found" };
    }

    const cloudLibrary = userDoc.data().cloudLibrary;
    if (!cloudLibrary?.games) {
      return { success: false, error: "No cloud library found" };
    }

    // Filter out the game to delete
    const updatedGames = cloudLibrary.games.filter(g => g.name !== gameName);

    if (updatedGames.length === cloudLibrary.games.length) {
      return { success: false, error: "Game not found in cloud library" };
    }

    // Recalculate totals
    const gamesWithAchievements = updatedGames.filter(g => g.achievementStats);
    const totalAchievements = gamesWithAchievements.reduce(
      (acc, g) => acc + (g.achievementStats?.total || 0),
      0
    );
    const unlockedAchievements = gamesWithAchievements.reduce(
      (acc, g) => acc + (g.achievementStats?.unlocked || 0),
      0
    );

    // Update cloud library
    await updateDoc(doc(db, "users", user.uid), {
      cloudLibrary: {
        games: updatedGames,
        totalGames: updatedGames.length,
        totalPlaytime: updatedGames.reduce((acc, g) => acc + (g.playTime || 0), 0),
        totalAchievements: totalAchievements,
        unlockedAchievements: unlockedAchievements,
        gamesWithAchievements: gamesWithAchievements.length,
        lastSynced: cloudLibrary.lastSynced, // Keep original sync time
        ...(cloudLibrary.favorites && { favorites: cloudLibrary.favorites }),
      },
      updatedAt: serverTimestamp(),
    });

    // Also delete the game's achievements from subcollection
    try {
      await deleteDoc(doc(db, "users", user.uid, "gameAchievements", gameName));
    } catch (e) {
      // Ignore if achievements doc doesn't exist
      console.warn("Could not delete game achievements (may not exist):", e);
    }

    return { success: true, error: null };
  } catch (error) {
    console.error("Delete cloud game error:", error);
    return { success: false, error: error.message };
  }
};

// ==================== ASCEND SUBSCRIPTION ====================

/**
 * Masked email ("it***@gmail.com") of the account linked to a device. Emails
 * aren't readable from Firestore, so the API looks it up. Null on failure.
 */
const getMaskedHardwareEmail = async hardwareId => {
  try {
    const response = await userAuthenticatedFetch(
      auth.currentUser,
      `${API_URL}/v3/account/hardware-email?hardwareId=${encodeURIComponent(hardwareId)}`
    );
    if (!response.ok) return null;
    const data = await response.json();
    return typeof data.email === "string" ? data.email : null;
  } catch (error) {
    console.warn("Could not fetch linked account email:", error);
    return null;
  }
};

/**
 * Check if hardware ID already has an account (for preventing multiple accounts)
 * @param {string} hardwareId - The hardware ID to check
 * @returns {Promise<{hasAccount: boolean, email: string|null, userId: string|null, error: string|null}>}
 */
export const checkHardwareIdAccount = async hardwareId => {
  try {
    if (!hardwareId) {
      return { hasAccount: false, email: null, userId: null, error: null };
    }

    const hwDoc = await getDoc(doc(db, "hardwareIds", hardwareId));
    if (!hwDoc.exists()) {
      return { hasAccount: false, email: null, userId: null, error: null };
    }

    const data = hwDoc.data();
    // The account was removed for inactivity, so the device is free to sign up again.
    if (data.accountRemoved === true) {
      return { hasAccount: false, email: null, userId: null, error: null };
    }
    const linkedUserId = data.userId || null;

    // Get the linked user's email (partially masked for privacy)
    if (linkedUserId && auth.currentUser) {
      const maskedEmail = await getMaskedHardwareEmail(hardwareId);
      return { hasAccount: true, email: maskedEmail, userId: linkedUserId, error: null };
    }

    return { hasAccount: true, email: null, userId: linkedUserId, error: null };
  } catch (error) {
    console.error("Check hardware ID account error:", error);
    return { hasAccount: false, email: null, userId: null, error: error.message };
  }
};

/**
 * Check if hardware ID belongs to a deleted account
 * @param {string} hardwareId - The hardware ID to check
 * @returns {Promise<{isDeleted: boolean, email: string|null, error: string|null}>}
 */
export const checkDeletedAccount = async hardwareId => {
  try {
    if (!hardwareId) {
      return { isDeleted: false, email: null, error: null };
    }

    const hwDoc = await getDoc(doc(db, "hardwareIds", hardwareId));
    if (!hwDoc.exists()) {
      return { isDeleted: false, email: null, error: null };
    }

    const data = hwDoc.data();
    const isDeleted = data.deletedAcc === true;

    // Get the linked user's email if account is deleted
    let email = null;
    if (isDeleted && data.userId && auth.currentUser) {
      email = await getMaskedHardwareEmail(hardwareId);
    }

    return { isDeleted, email, error: null };
  } catch (error) {
    console.error("Check deleted account error:", error);
    return { isDeleted: false, email: null, error: error.message };
  }
};

/**
 * Check if hardware ID has been used for a trial before
 * @param {string} hardwareId - The hardware ID to check
 * @returns {Promise<{used: boolean, trialExpired: boolean, linkedUserId: string|null}>}
 */
export const checkHardwareIdTrial = async hardwareId => {
  try {
    if (!hardwareId) {
      return { used: false, trialExpired: false, linkedUserId: null };
    }

    const hwDoc = await getDoc(doc(db, "hardwareIds", hardwareId));
    if (!hwDoc.exists()) {
      return { used: false, trialExpired: false, linkedUserId: null };
    }

    const data = hwDoc.data();
    const trialEndDate = data.trialEndDate?.toDate();
    const trialExpired = trialEndDate ? trialEndDate < new Date() : false;

    return {
      used: true,
      trialExpired,
      linkedUserId: data.userId,
    };
  } catch (error) {
    console.error("Check hardware ID error:", error);
    return { used: false, trialExpired: false, linkedUserId: null };
  }
};

// The device hardwareId is private: it lives in users/{uid}/private/account,
// which only the owner can read, not on the public users doc.
const privateAccountRef = uid => doc(db, "users", uid, "private", "account");

const savePrivateHardwareId = (uid, hardwareId) =>
  setDoc(
    privateAccountRef(uid),
    { hardwareId, updatedAt: serverTimestamp() },
    { merge: true }
  );

const getPrivateHardwareId = async uid => {
  try {
    const snap = await getDoc(privateAccountRef(uid));
    return snap.exists() ? snap.data().hardwareId || null : null;
  } catch {
    return null;
  }
};

// What the user has already seen (Ascend tour, notifications), kept in the
// owner-only users/{uid}/private/uiState so it survives new devices,
// reinstalls and cleared browser data.
const privateUiStateRef = uid => doc(db, "users", uid, "private", "uiState");

/**
 * Read the user's synced UI state
 * @param {string} uid - User ID
 * @returns {Promise<{ok: boolean, state: object|null}>} ok is false when the read failed
 */
export const getAscendUiState = async uid => {
  try {
    const snap = await getDoc(privateUiStateRef(uid));
    return { ok: true, state: snap.exists() ? snap.data() : null };
  } catch (error) {
    console.warn("Get UI state error:", error);
    return { ok: false, state: null };
  }
};

/**
 * Merge fields into the user's synced UI state
 * @param {string} uid - User ID
 * @param {object} data - ascendTourSeen, notificationsSeen and/or notificationsArchived
 */
export const saveAscendUiState = async (uid, data) => {
  try {
    await setDoc(
      privateUiStateRef(uid),
      { ...data, updatedAt: serverTimestamp() },
      { merge: true }
    );
  } catch (error) {
    console.warn("Save UI state error:", error);
  }
};

/**
 * Register hardware ID for trial tracking
 * @param {string} hardwareId - The hardware ID to register
 * @param {string} userId - The user ID to link
 * @returns {Promise<{success: boolean, error: string|null}>}
 */
export const registerHardwareId = async (hardwareId, userId) => {
  try {
    if (!hardwareId || !userId) {
      return { success: false, error: "Missing hardware ID or user ID" };
    }

    const user = auth.currentUser;
    if (!user || user.uid !== userId) {
      return { success: false, error: "Not authenticated" };
    }

    // Check if hardware ID already exists (skip if already registered)
    const hwDoc = await getDoc(doc(db, "hardwareIds", hardwareId));
    if (hwDoc.exists()) {
      // Linking another account's device would skip the trial check for it.
      if (hwDoc.data().userId === userId) {
        await savePrivateHardwareId(userId, hardwareId);
      }
      return { success: true, error: null };
    }

    // Get user's creation date for trial end calculation
    const userDoc = await getDoc(doc(db, "users", userId));
    const userData = userDoc.exists() ? userDoc.data() : null;
    const createdAt =
      userData?.createdAt?.toDate() || new Date(user.metadata.creationTime);
    const trialEndDate = new Date(createdAt.getTime() + 7 * 24 * 60 * 60 * 1000);

    // Store hardware ID with trial info
    await setDoc(doc(db, "hardwareIds", hardwareId), {
      hardwareId,
      userId,
      createdAt: serverTimestamp(),
      trialEndDate: Timestamp.fromDate(trialEndDate),
    });

    // Also store hardware ID in user document
    await savePrivateHardwareId(userId, hardwareId);

    return { success: true, error: null };
  } catch (error) {
    console.error("Register hardware ID error:", error);
    return { success: false, error: error.message };
  }
};

const ASCEND_ACCESS_CACHE_TTL_MS = 45 * 1000;
const ascendAccessCache = new Map(); // uid -> { hardwareId, result, expiresAt }
const ascendAccessInFlight = new Map(); // `${uid}|${hwKey}` -> Promise<result>
const ascendAccessDocSignatures = new Map(); // uid -> serialized access fields
let ascendAccessCacheGeneration = 0;
let lastVerifiedAccessUid = null;

const serializeTimestamp = value => {
  if (!value) return null;
  if (typeof value.toMillis === "function") return value.toMillis();
  if (typeof value.toDate === "function") return value.toDate().getTime();
  if (value instanceof Date) return value.getTime();
  return value;
};

const getAscendAccessDocSignature = data => {
  if (!data) return "missing";
  return JSON.stringify([
    Boolean(data.verified || data.owner || data.contributor),
    Boolean(data.ascendSubscription?.active),
    data.ascendSubscription?.lifetime === true,
    serializeTimestamp(data.ascendSubscription?.expiresAt),
    data.noTrial === true,
    data.noTrialReason || null,
    serializeTimestamp(data.createdAt),
  ]);
};

export const invalidateAscendAccessCache = (uid = null) => {
  ascendAccessCacheGeneration += 1;
  if (uid) {
    ascendAccessCache.delete(uid);
    ascendAccessDocSignatures.delete(uid);
    const prefix = `${uid}|`;
    for (const key of ascendAccessInFlight.keys()) {
      if (key.startsWith(prefix)) {
        ascendAccessInFlight.delete(key);
      }
    }
    if (lastVerifiedAccessUid === uid) {
      lastVerifiedAccessUid = null;
    }
    return;
  }
  ascendAccessCache.clear();
  ascendAccessInFlight.clear();
  ascendAccessDocSignatures.clear();
  lastVerifiedAccessUid = null;
};

const syncAscendAccessWithUserSnapshot = (uid, data) => {
  const nextSignature = getAscendAccessDocSignature(data);
  if (ascendAccessDocSignatures.has(uid)) {
    if (ascendAccessDocSignatures.get(uid) !== nextSignature) {
      invalidateAscendAccessCache(uid);
    }
  } else {
    const cached = ascendAccessCache.get(uid);
    if (cached) {
      const liveVerified = Boolean(
        data && (data.verified || data.owner || data.contributor)
      );
      const liveSubscribed = Boolean(
        data && !liveVerified && data.ascendSubscription?.active
      );
      const liveNoTrial = Boolean(
        data && !liveVerified && !liveSubscribed && data.noTrial === true
      );
      if (
        cached.result.isVerified !== liveVerified ||
        cached.result.isSubscribed !== liveSubscribed ||
        cached.result.noTrial !== liveNoTrial ||
        cached.result.noTrialReason !== (liveNoTrial ? data.noTrialReason || null : null)
      ) {
        invalidateAscendAccessCache(uid);
      }
    }
  }
  ascendAccessDocSignatures.set(uid, nextSignature);
};

if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
  window.addEventListener("ascendara:checkout-verified", () => {
    invalidateAscendAccessCache();
  });
}

const fetchAscendAccessStatus = async (user, hardwareId) => {
  const userDoc = await getDoc(doc(db, "users", user.uid));
  if (!userDoc.exists()) {
    const authCreationTime = new Date(user.metadata.creationTime);
    const now = new Date();
    const trialEndDate = new Date(authCreationTime.getTime() + 7 * 24 * 60 * 60 * 1000);
    const daysRemaining = Math.ceil((trialEndDate - now) / (24 * 60 * 60 * 1000));

    return {
      hasAccess: daysRemaining > 0,
      daysRemaining: Math.max(0, daysRemaining),
      isSubscribed: false,
      isVerified: false,
      trialBlocked: false,
      noTrial: false,
      noTrialReason: null,
      error: null,
    };
  }

  const userData = userDoc.data();

  // Check if user is verified (owner, contributor, or verified badge)
  // Verified users get full access without subscription
  if (userData.verified || userData.owner || userData.contributor) {
    return {
      hasAccess: true,
      daysRemaining: -1,
      isSubscribed: false,
      isVerified: true,
      trialBlocked: false,
      noTrial: false,
      noTrialReason: null,
      error: null,
    };
  }

  // Check if user has active subscription (bypasses hardware check and noTrial)
  if (userData.ascendSubscription?.active) {
    // Lifetime subscriptions don't have expiration dates
    if (userData.ascendSubscription.lifetime === true) {
      return {
        hasAccess: true,
        daysRemaining: -1,
        isSubscribed: true,
        isVerified: false,
        trialBlocked: false,
        noTrial: false,
        noTrialReason: null,
        error: null,
      };
    }

    const expiresAt = userData.ascendSubscription.expiresAt?.toDate();
    // If active flag is true, trust it regardless of expiration date
    // This prevents subscribed users from being treated as trial users
    if (!expiresAt || expiresAt > new Date()) {
      return {
        hasAccess: true,
        daysRemaining: -1,
        isSubscribed: true,
        isVerified: false,
        trialBlocked: false,
        noTrial: false,
        noTrialReason: null,
        error: null,
      };
    }
    // If subscription is marked active but expired, still grant access
    // The active flag should be the source of truth (managed server-side)
    return {
      hasAccess: true,
      daysRemaining: -1,
      isSubscribed: true,
      isVerified: false,
      trialBlocked: false,
      noTrial: false,
      noTrialReason: null,
      error: null,
    };
  }

  // Check if user is blocked from free trial
  if (userData.noTrial === true) {
    return {
      hasAccess: false,
      daysRemaining: 0,
      isSubscribed: false,
      isVerified: false,
      trialBlocked: false,
      noTrial: true,
      noTrialReason: userData.noTrialReason || null,
      error: null,
    };
  }

  // Check hardware ID for trial abuse (non-blocking - don't fail access check if this fails)
  if (hardwareId) {
    try {
      // If user doesn't have a hardware ID stored, check for trial abuse but DON'T register yet
      // Registration happens in handleGoogleSignIn after duplicate account check
      const storedHardwareId = await getPrivateHardwareId(user.uid);
      if (!storedHardwareId) {
        // Check if this hardware ID was used by another account with expired trial
        const hwCheck = await checkHardwareIdTrial(hardwareId);
        if (hwCheck.used && hwCheck.trialExpired && hwCheck.linkedUserId !== user.uid) {
          // This hardware already used a trial on another account
          return {
            hasAccess: false,
            daysRemaining: 0,
            isSubscribed: false,
            isVerified: false,
            trialBlocked: true,
            noTrial: false,
            noTrialReason: null,
            error: "Trial already used on this device",
          };
        }
        // NOTE: Hardware ID registration is handled by handleGoogleSignIn for new users
        // to avoid race condition with duplicate account check
      } else if (storedHardwareId !== hardwareId) {
        // User has a different hardware ID stored - could be using multiple devices
        // Check if the new hardware ID has an expired trial
        const hwCheck = await checkHardwareIdTrial(hardwareId);
        if (hwCheck.used && hwCheck.trialExpired && hwCheck.linkedUserId !== user.uid) {
          return {
            hasAccess: false,
            daysRemaining: 0,
            isSubscribed: false,
            isVerified: false,
            trialBlocked: true,
            noTrial: false,
            noTrialReason: null,
            error: "Trial already used on this device",
          };
        }
      }
    } catch (hwError) {
      // Hardware ID check failed - log but don't block access
      console.warn("Hardware ID check failed:", hwError);
    }
  }

  // Check trial period (7 days from account creation)
  // Use Firebase Auth creation time as the source of truth (can't be manipulated client-side)
  const authCreationTime = new Date(user.metadata.creationTime);
  const storedCreationTime = userData.createdAt?.toDate?.() || null;
  const now = new Date();

  // For new accounts, storedCreationTime might be null (serverTimestamp not yet resolved)
  // In that case, trust the auth creation time
  let createdAt = authCreationTime;

  if (storedCreationTime) {
    const timeDiff = Math.abs(authCreationTime - storedCreationTime);
    // If times differ by more than 5 minutes, use the earlier (more restrictive) date
    // Allow 5 min tolerance for serverTimestamp resolution delays
    if (timeDiff > 300000) {
      console.warn("[AscendAccess] Creation time mismatch detected");
      createdAt =
        authCreationTime < storedCreationTime ? authCreationTime : storedCreationTime;
    }
  }

  const trialEndDate = new Date(createdAt.getTime() + 7 * 24 * 60 * 60 * 1000);
  const daysRemaining = Math.ceil((trialEndDate - now) / (24 * 60 * 60 * 1000));

  return {
    hasAccess: daysRemaining > 0,
    daysRemaining: Math.max(0, daysRemaining),
    isSubscribed: false,
    isVerified: false,
    trialBlocked: false,
    noTrial: false,
    noTrialReason: null,
    error: null,
  };
};

/**
 * Verify user's Ascend access (subscription only - trial removed)
 * This checks server-side data that can't be manipulated client-side
 * @param {string} hardwareId - Optional hardware ID (kept for compatibility)
 * @param {{ forceRefresh?: boolean }} [options] - Cache bypass options
 * @returns {Promise<{hasAccess: boolean, daysRemaining: number, isSubscribed: boolean, isVerified: boolean, trialBlocked: boolean, noTrial: boolean, noTrialReason: string|null, error: string|null}>}
 */
export const verifyAscendAccess = async (hardwareId = null, options = {}) => {
  if (!auth || !db) {
    return {
      hasAccess: false,
      daysRemaining: 0,
      isSubscribed: false,
      isVerified: false,
      trialBlocked: false,
      noTrial: false,
      noTrialReason: null,
      error: "Firebase not initialized",
    };
  }

  const user = auth.currentUser;
  if (!user) {
    if (lastVerifiedAccessUid !== null) {
      invalidateAscendAccessCache();
    }
    return {
      hasAccess: false,
      daysRemaining: 0,
      isSubscribed: false,
      isVerified: false,
      trialBlocked: false,
      noTrial: false,
      noTrialReason: null,
      error: "Not authenticated",
    };
  }

  if (lastVerifiedAccessUid && lastVerifiedAccessUid !== user.uid) {
    invalidateAscendAccessCache(lastVerifiedAccessUid);
  }
  lastVerifiedAccessUid = user.uid;

  const hwKey = hardwareId ? String(hardwareId) : "";
  const forceRefresh = Boolean(options?.forceRefresh);

  if (!forceRefresh) {
    const cached = ascendAccessCache.get(user.uid);
    if (cached && Date.now() < cached.expiresAt) {
      const hardwareSatisfied =
        !hwKey ||
        cached.hardwareId === hwKey ||
        cached.result.isSubscribed ||
        cached.result.isVerified ||
        cached.result.noTrial;
      if (hardwareSatisfied) {
        return { ...cached.result };
      }
    }

    const inFlightKey = `${user.uid}|${hwKey}`;
    let pending = ascendAccessInFlight.get(inFlightKey);
    if (!pending && !hwKey) {
      const prefix = `${user.uid}|`;
      for (const [key, promise] of ascendAccessInFlight.entries()) {
        if (key.startsWith(prefix)) {
          pending = promise;
          break;
        }
      }
    }
    if (pending) {
      return pending.then(result => ({ ...result }));
    }
  }

  const inFlightKey = `${user.uid}|${hwKey}`;
  if (forceRefresh) {
    ascendAccessCacheGeneration += 1;
  }
  const generation = ascendAccessCacheGeneration;
  const targetUid = user.uid;

  const request = (async () => {
    try {
      const result = await fetchAscendAccessStatus(user, hardwareId);
      if (
        generation === ascendAccessCacheGeneration &&
        auth?.currentUser?.uid === targetUid
      ) {
        ascendAccessCache.set(targetUid, {
          hardwareId: hwKey,
          result,
          expiresAt: Date.now() + ASCEND_ACCESS_CACHE_TTL_MS,
        });
      }
      return result;
    } catch (error) {
      console.error("Verify Ascend access error:", error);
      return {
        hasAccess: false,
        daysRemaining: 0,
        isSubscribed: false,
        isVerified: false,
        trialBlocked: false,
        noTrial: false,
        noTrialReason: null,
        error: error.message,
      };
    } finally {
      if (ascendAccessInFlight.get(inFlightKey) === request) {
        ascendAccessInFlight.delete(inFlightKey);
      }
    }
  })();

  ascendAccessInFlight.set(inFlightKey, request);
  return request.then(result => ({ ...result }));
};

// ==================== FRIEND SYSTEM ====================

// The signed-in user's friends, so a private friend's badges still show
const getMyFriendUids = async () => {
  try {
    const snapshot = await getDoc(doc(db, "friends", auth.currentUser.uid));
    return new Set(snapshot.exists() ? snapshot.data().list || [] : []);
  } catch {
    return new Set();
  }
};

const USER_SEARCH_CACHE_MS = 60 * 1000;
const userSearchCache = new Map(); // "uid|query" -> { users, expires }

/**
 * Search Ascend users by display name prefix, ignoring case. The API answers
 * from an in-memory index, so this costs no Firestore reads beyond the online
 * status of the results and the signed-in user's friend list.
 * @param {string} searchQuery - Search query
 * @returns {Promise<{users: array, error: string|null}>}
 */
export const searchUsers = async searchQuery => {
  try {
    const currentUser = auth.currentUser;
    if (!currentUser) {
      return { users: [], error: "No user logged in" };
    }

    const queryLower = (searchQuery || "").trim().toLowerCase();
    if (!queryLower) return { users: [], error: null };

    const cacheKey = `${currentUser.uid}|${queryLower}`;
    const cached = userSearchCache.get(cacheKey);
    if (cached && cached.expires > Date.now()) {
      return { users: cached.users, error: null };
    }

    const url = new URL(`${API_URL}/ascend/users/search`);
    url.searchParams.set("q", queryLower);
    const response = await userAuthenticatedFetch(currentUser, url.href);
    const result = await response.json().catch(() => ({}));
    if (!response.ok) {
      return { users: [], error: result.error || "User search is unavailable" };
    }

    const found = Array.isArray(result.users) ? result.users : [];
    const [statusMap, friendUids] = await Promise.all([
      batchGetUserStatus(found.map(u => u.uid)),
      getMyFriendUids(),
    ]);
    const users = found.map(u => ({
      ...u,
      isFriend: friendUids.has(u.uid),
      status: statusMap.get(u.uid) || "offline",
    }));

    userSearchCache.set(cacheKey, { users, expires: Date.now() + USER_SEARCH_CACHE_MS });
    return { users, error: null };
  } catch (error) {
    console.error("Search users error:", error);
    return { users: [], error: error.message };
  }
};

/**
 * Get a user's public profile with games and achievements
 * @param {string} userId - User ID to get profile for
 * @returns {Promise<{data: object|null, error: string|null}>}
 */
export const getUserPublicProfile = async userId => {
  try {
    const currentUser = auth.currentUser;
    if (!currentUser) {
      return { data: null, error: "No user logged in" };
    }

    // Get user basic data
    const userDoc = await getDoc(doc(db, "users", userId));
    if (!userDoc.exists()) {
      return { data: null, error: "User not found" };
    }
    const userData = userDoc.data();

    // Get user status (cached)
    const status = await getCachedUserStatus(userId);

    // Cloud library is stored inside the users document
    const cloudLibrary = userData.cloudLibrary || null;

    // Get profile stats (level, xp, etc.)
    const profileStats = userData.profileStats || {};

    // cloudLibrary playTime is client-written; show the playtime the server
    // actually credited (see the API's playtime ledger) wherever it has one.
    const ledgerGames = profileStats.playtimeLedger?.games || {};
    const games = (cloudLibrary?.games || []).map(game => {
      const entry = ledgerGames[(game?.name || "").trim().toLowerCase()];
      return entry && typeof entry.credited === "number"
        ? { ...game, playTime: entry.credited }
        : game;
    });

    // Calculate stats from cloud library games
    let totalPlaytime = profileStats.totalPlaytime || 0;
    let gamesPlayed = profileStats.gamesPlayed || games.length;

    // If no profileStats playtime, calculate from games
    if (!profileStats.totalPlaytime) {
      games.forEach(game => {
        totalPlaytime += game.playTime || 0;
      });
    }

    // Get achievement counts from cloudLibrary (subcollection has permission restrictions for other users)
    const totalAchievements = cloudLibrary?.totalAchievements || 0;
    const unlockedAchievements = cloudLibrary?.unlockedAchievements || 0;

    // Build achievements array from games data for display purposes
    let achievements = games
      .map(game => ({
        gameName: game.name,
        totalAchievements: game.totalAchievements || 0,
        unlockedAchievements: game.unlockedAchievements || 0,
        achievements: [], // Individual achievements not accessible for other users due to permissions
      }))
      .filter(g => g.totalAchievements > 0);

    // Check if we're friends with this user
    let isFriend = false;
    try {
      const friendsDoc = await getDoc(doc(db, "friends", currentUser.uid));
      if (friendsDoc.exists()) {
        isFriend = friendsDoc.data().list?.includes(userId) || false;
      }
    } catch (e) {
      console.warn("Failed to check friend status");
    }

    // Check if profile is private
    const isPrivate = userData.private || false;

    // A private profile shows only minimal public info, except to friends
    if (isPrivate && !isFriend) {
      return {
        data: {
          uid: userId,
          displayName: userData.displayName,
          photoURL: userData.photoURL,
          verified: userData.verified || false,
          owner: userData.owner || false,
          contributor: userData.contributor || false,
          bugCatcher: userData.bugCatcher || false,
          reviewCount: userData.reviewCount,
          discordLinked: Boolean(userData.socials?.linkedDiscord),
          lifetimeMember: userData.ascendSubscription?.lifetime === true,
          isFriend,
          preventFriendRequests: userData.preventFriendRequests === true,
          private: true,
        },
        error: null,
      };
    }

    return {
      data: {
        uid: userId,
        displayName: userData.displayName,
        photoURL: userData.photoURL,
        bio: userData.bio || null,
        country: userData.country || null,
        verified: userData.verified || false,
        owner: userData.owner || false,
        contributor: userData.contributor || false,
        bugCatcher: userData.bugCatcher || false,
        reviewCount: userData.reviewCount,
        discordLinked: Boolean(userData.socials?.linkedDiscord),
        lifetimeMember: userData.ascendSubscription?.lifetime === true,
        socials: userData.socials || null,
        status,
        level: profileStats.level || 1,
        xp: profileStats.xp || 0,
        totalPlaytime,
        gamesPlayed,
        totalGames: gamesPlayed,
        joinDate: userData.createdAt || null,
        games,
        achievements,
        totalAchievements,
        unlockedAchievements,
        isFriend,
        preventFriendRequests: userData.preventFriendRequests === true,
        private: isPrivate,
      },
      error: null,
    };
  } catch (error) {
    console.error("Get user public profile error:", error);
    return { data: null, error: error.message };
  }
};

/**
 * Send friend request
 * @param {string} toUid - User ID to send request to
 * @returns {Promise<{success: boolean, error: string|null}>}
 */
export const sendFriendRequest = async toUid => {
  try {
    const currentUser = auth.currentUser;
    if (!currentUser) {
      return { success: false, error: "No user logged in" };
    }

    // Check if already friends
    const friendsDoc = await getDoc(doc(db, "friends", currentUser.uid));
    if (friendsDoc.exists() && friendsDoc.data().list?.includes(toUid)) {
      return { success: false, error: "Already friends" };
    }

    // Check if request already exists
    const requestsRef = collection(db, "friendRequests");
    const existingQuery = query(
      requestsRef,
      where("fromUid", "==", currentUser.uid),
      where("toUid", "==", toUid)
    );
    const existingSnapshot = await getDocs(existingQuery);
    if (!existingSnapshot.empty) {
      return { success: false, error: "Request already sent" };
    }

    // Check if they already sent us a request
    const reverseQuery = query(
      requestsRef,
      where("fromUid", "==", toUid),
      where("toUid", "==", currentUser.uid)
    );
    const reverseSnapshot = await getDocs(reverseQuery);
    if (!reverseSnapshot.empty) {
      return { success: false, error: "They already sent you a request" };
    }

    // Get current user's display name
    const currentUserDoc = await getDoc(doc(db, "users", currentUser.uid));
    const fromDisplayName = currentUserDoc.data()?.displayName || "Unknown";

    // Get target user's display name
    const toUserDoc = await getDoc(doc(db, "users", toUid));
    const toDisplayName = toUserDoc.data()?.displayName || "Unknown";

    // The rules enforce this too; checking here gives a readable error
    if (toUserDoc.data()?.preventFriendRequests === true) {
      return { success: false, error: "This user isn't accepting friend requests" };
    }

    // Create friend request. The rules require this "<from>_<to>" ID so the
    // same pair can't stack duplicate requests.
    await setDoc(doc(db, "friendRequests", `${currentUser.uid}_${toUid}`), {
      fromUid: currentUser.uid,
      fromDisplayName,
      toUid,
      toDisplayName,
      status: "pending",
      createdAt: serverTimestamp(),
    });

    return { success: true, error: null };
  } catch (error) {
    console.error("Send friend request error:", error);
    return { success: false, error: error.message };
  }
};

/**
 * Get incoming friend requests
 * @returns {Promise<{requests: array, error: string|null}>}
 */
export const getIncomingRequests = async () => {
  try {
    const currentUser = auth.currentUser;
    if (!currentUser) {
      return { requests: [], error: "No user logged in" };
    }

    const requestsRef = collection(db, "friendRequests");
    const q = query(
      requestsRef,
      where("toUid", "==", currentUser.uid),
      where("status", "==", "pending")
    );
    const snapshot = await getDocs(q);

    const requests = [];
    snapshot.forEach(doc => {
      requests.push({ id: doc.id, ...doc.data() });
    });

    return { requests, error: null };
  } catch (error) {
    console.error("Get incoming requests error:", error);
    return { requests: [], error: error.message };
  }
};

/**
 * Get outgoing friend requests
 * @returns {Promise<{requests: array, error: string|null}>}
 */
export const getOutgoingRequests = async () => {
  try {
    const currentUser = auth.currentUser;
    if (!currentUser) {
      return { requests: [], error: "No user logged in" };
    }

    const requestsRef = collection(db, "friendRequests");
    const q = query(
      requestsRef,
      where("fromUid", "==", currentUser.uid),
      where("status", "==", "pending")
    );
    const snapshot = await getDocs(q);

    const requests = [];
    snapshot.forEach(doc => {
      requests.push({ id: doc.id, ...doc.data() });
    });

    return { requests, error: null };
  } catch (error) {
    console.error("Get outgoing requests error:", error);
    return { requests: [], error: error.message };
  }
};

/**
 * Accept friend request
 * @param {string} requestId - Friend request document ID
 * @param {string} fromUid - User ID who sent the request
 * @returns {Promise<{success: boolean, error: string|null}>}
 */
export const acceptFriendRequest = async (requestId, fromUid) => {
  try {
    const currentUser = auth.currentUser;
    if (!currentUser) {
      return { success: false, error: "No user logged in" };
    }

    // Mark it accepted, then add the sender to our own list. We can't write
    // the sender's list; their client claims the accepted request (see
    // claimAcceptedFriendRequests) and deletes it.
    await updateDoc(doc(db, "friendRequests", requestId), { status: "accepted" });
    await setDoc(
      doc(db, "friends", currentUser.uid),
      { list: arrayUnion(fromUid) },
      { merge: true }
    );

    return { success: true, error: null };
  } catch (error) {
    console.error("Accept friend request error:", error);
    return { success: false, error: error.message };
  }
};

/**
 * Add everyone who accepted our outgoing friend requests to our own friends
 * list, then delete those requests. Only the owner can add to a friends list,
 * so the sender finishes the friendship after the receiver accepts.
 * @param {string} uid - Current user ID
 */
const claimAcceptedFriendRequests = async uid => {
  try {
    const snapshot = await getDocs(
      query(
        collection(db, "friendRequests"),
        where("fromUid", "==", uid),
        where("status", "==", "accepted")
      )
    );
    if (snapshot.empty) return;

    await setDoc(
      doc(db, "friends", uid),
      { list: arrayUnion(...snapshot.docs.map(d => d.data().toUid)) },
      { merge: true }
    );
    await Promise.all(snapshot.docs.map(d => deleteDoc(d.ref)));
  } catch (error) {
    console.warn("Claim accepted friend requests error:", error);
  }
};

/**
 * Deny/cancel friend request
 * @param {string} requestId - Friend request document ID
 * @returns {Promise<{success: boolean, error: string|null}>}
 */
export const denyFriendRequest = async requestId => {
  try {
    await deleteDoc(doc(db, "friendRequests", requestId));
    return { success: true, error: null };
  } catch (error) {
    console.error("Deny friend request error:", error);
    return { success: false, error: error.message };
  }
};

// ============================================================================
// USER DATA & STATUS CACHE - Shared across friend/conversation/messaging functions
// ============================================================================

/**
 * User data cache to reduce redundant Firestore reads
 * Optimized cache durations to reduce Firebase read costs
 */
const userDataCache = new Map();
const userStatusCache = new Map();
const CACHE_DURATION = 30 * 60 * 1000; // 30 minutes (increased from 5)
const STATUS_CACHE_DURATION = 5 * 60 * 1000; // 5 minutes (increased from 1)

/**
 * Get user data with caching to reduce Firestore reads
 * @param {string} userId - User ID
 * @param {boolean} forceRefresh - Force cache refresh
 * @returns {Promise<object>}
 */
const getCachedUserData = async (userId, forceRefresh = false) => {
  const cached = userDataCache.get(userId);
  if (!forceRefresh && cached && Date.now() - cached.timestamp < CACHE_DURATION) {
    return cached.data;
  }

  const userDoc = await getDoc(doc(db, "users", userId));
  const userData = userDoc.exists()
    ? userDoc.data()
    : { displayName: "Unknown User", photoURL: null };

  userDataCache.set(userId, {
    data: userData,
    timestamp: Date.now(),
  });

  return userData;
};

/**
 * Get user status with short-lived caching to reduce Firestore reads
 * @param {string} userId - User ID
 * @param {boolean} forceRefresh - Force cache refresh
 * @returns {Promise<string>}
 */
const getCachedUserStatus = async (userId, forceRefresh = false) => {
  const cached = userStatusCache.get(userId);
  if (!forceRefresh && cached && Date.now() - cached.timestamp < STATUS_CACHE_DURATION) {
    return cached.status;
  }

  const statusDoc = await getDoc(doc(db, "userStatus", userId));
  const status = statusDoc.exists() ? statusDoc.data().status : "offline";

  userStatusCache.set(userId, {
    status,
    timestamp: Date.now(),
  });

  return status;
};

/**
 * Batch fetch user data for multiple users (reduces reads vs individual fetches)
 * @param {Array<string>} userIds - Array of user IDs
 * @returns {Promise<Map<string, object>>}
 */
const batchGetUserData = async userIds => {
  const results = new Map();
  const uncachedIds = [];

  // Check cache first
  for (const userId of userIds) {
    const cached = userDataCache.get(userId);
    if (cached && Date.now() - cached.timestamp < CACHE_DURATION) {
      results.set(userId, cached.data);
    } else {
      uncachedIds.push(userId);
    }
  }

  // Fetch uncached users
  if (uncachedIds.length > 0) {
    const fetchPromises = uncachedIds.map(async userId => {
      const userDoc = await getDoc(doc(db, "users", userId));
      const userData = userDoc.exists()
        ? userDoc.data()
        : { displayName: "Unknown User", photoURL: null };

      userDataCache.set(userId, {
        data: userData,
        timestamp: Date.now(),
      });

      return [userId, userData];
    });

    const fetchedData = await Promise.all(fetchPromises);
    fetchedData.forEach(([userId, userData]) => {
      results.set(userId, userData);
    });
  }

  return results;
};

/**
 * Batch fetch user status for multiple users
 * @param {Array<string>} userIds - Array of user IDs
 * @returns {Promise<Map<string, string>>}
 */
const batchGetUserStatus = async userIds => {
  const results = new Map();
  const uncachedIds = [];

  // Check cache first
  for (const userId of userIds) {
    const cached = userStatusCache.get(userId);
    if (cached && Date.now() - cached.timestamp < STATUS_CACHE_DURATION) {
      results.set(userId, cached.status);
    } else {
      uncachedIds.push(userId);
    }
  }

  // Fetch uncached statuses
  if (uncachedIds.length > 0) {
    const fetchPromises = uncachedIds.map(async userId => {
      const statusDoc = await getDoc(doc(db, "userStatus", userId));
      const status = statusDoc.exists() ? statusDoc.data().status : "offline";

      userStatusCache.set(userId, {
        status,
        timestamp: Date.now(),
      });

      return [userId, status];
    });

    const fetchedStatuses = await Promise.all(fetchPromises);
    fetchedStatuses.forEach(([userId, status]) => {
      results.set(userId, status);
    });
  }

  return results;
};

/**
 * Clear user data cache (call when user data is updated)
 * @param {string} userId - Optional: specific user ID to clear, or clear all if not provided
 */
export const clearUserCache = userId => {
  if (userId) {
    userDataCache.delete(userId);
    userStatusCache.delete(userId);
  } else {
    userDataCache.clear();
    userStatusCache.clear();
  }
};

/**
 * Get friends list with user data
 * @returns {Promise<{friends: array, error: string|null}>}
 */
export const getFriendsList = async () => {
  try {
    const currentUser = auth.currentUser;
    if (!currentUser) {
      return { friends: [], error: "No user logged in" };
    }

    await claimAcceptedFriendRequests(currentUser.uid);

    const friendsDoc = await getDoc(doc(db, "friends", currentUser.uid));
    if (!friendsDoc.exists() || !friendsDoc.data().list?.length) {
      return { friends: [], error: null };
    }

    const friendUids = friendsDoc.data().list;

    // Batch fetch user data and status to reduce reads
    const [userDataMap, statusMap] = await Promise.all([
      batchGetUserData(friendUids),
      batchGetUserStatus(friendUids),
    ]);

    const friends = friendUids
      .map(uid => {
        const userData = userDataMap.get(uid);
        if (!userData || userData.displayName === undefined) return null;

        return {
          uid,
          displayName: userData.displayName,
          photoURL: userData.photoURL,
          status: statusMap.get(uid) || "offline",
          customMessage: userData.customMessage || "",
          owner: userData.owner || false,
          contributor: userData.contributor || false,
          bugCatcher: userData.bugCatcher || false,
          private: userData.private || false,
          isFriend: true,
          reviewCount: userData.reviewCount,
          discordLinked: Boolean(userData.socials?.linkedDiscord),
          lifetimeMember: userData.ascendSubscription?.lifetime === true,
          // Friends see a private account's level too
          level: userData.profileStats?.level || 1,
          verified: userData.verified || false,
        };
      })
      .filter(Boolean);

    return { friends, error: null };
  } catch (error) {
    console.error("Get friends list error:", error);
    return { friends: [], error: error.message };
  }
};

/**
 * Subscribe to friends list changes
 * @param {function} onUpdate - Callback function receiving friends array
 * @returns {function} Unsubscribe function
 */
export const subscribeToFriendsList = onUpdate => {
  const currentUser = auth.currentUser;
  if (!currentUser) return () => {};

  const friendsRef = doc(db, "friends", currentUser.uid);
  claimAcceptedFriendRequests(currentUser.uid);

  return onSnapshot(
    friendsRef,
    async snapshot => {
      if (!snapshot.exists() || !snapshot.data().list?.length) {
        onUpdate([]);
        return;
      }

      const friendUids = snapshot.data().list;

      // Batch fetch user data and status to reduce reads
      const [userDataMap, statusMap] = await Promise.all([
        batchGetUserData(friendUids),
        batchGetUserStatus(friendUids),
      ]);

      const friends = friendUids
        .map(uid => {
          const userData = userDataMap.get(uid);
          if (!userData || userData.displayName === undefined) return null;

          return {
            uid,
            displayName: userData.displayName,
            photoURL: userData.photoURL,
            status: statusMap.get(uid) || "offline",
            customMessage: userData.customMessage || "",
            owner: userData.owner || false,
            contributor: userData.contributor || false,
            bugCatcher: userData.bugCatcher || false,
            private: userData.private || false,
            isFriend: true,
            reviewCount: userData.reviewCount,
            discordLinked: Boolean(userData.socials?.linkedDiscord),
            lifetimeMember: userData.ascendSubscription?.lifetime === true,
            // Friends see a private account's level too
            level: userData.profileStats?.level || 1,
            verified: userData.verified || false,
          };
        })
        .filter(Boolean);

      onUpdate(friends);
    },
    error => {
      console.error("[subscribeToFriendsList] Error:", error);
      onUpdate([]);
    }
  );
};

/**
 * Subscribe to incoming friend requests
 * @param {function} onUpdate - Callback function receiving requests array
 * @returns {function} Unsubscribe function
 */
export const subscribeToIncomingRequests = onUpdate => {
  const currentUser = auth.currentUser;
  if (!currentUser) return () => {};

  const requestsRef = collection(db, "friendRequests");
  const q = query(
    requestsRef,
    where("toUid", "==", currentUser.uid),
    where("status", "==", "pending")
  );

  return onSnapshot(
    q,
    snapshot => {
      const requests = [];
      snapshot.forEach(doc => {
        requests.push({ id: doc.id, ...doc.data() });
      });
      onUpdate(requests);
    },
    error => {
      console.error("[subscribeToIncomingRequests] Error:", error);
      onUpdate([]);
    }
  );
};

/**
 * Subscribe to outgoing friend requests
 * @param {function} onUpdate - Callback function receiving requests array
 * @returns {function} Unsubscribe function
 */
export const subscribeToOutgoingRequests = onUpdate => {
  const currentUser = auth.currentUser;
  if (!currentUser) return () => {};

  const requestsRef = collection(db, "friendRequests");
  const q = query(
    requestsRef,
    where("fromUid", "==", currentUser.uid),
    where("status", "==", "pending")
  );

  return onSnapshot(
    q,
    snapshot => {
      const requests = [];
      snapshot.forEach(doc => {
        requests.push({ id: doc.id, ...doc.data() });
      });
      onUpdate(requests);
    },
    error => {
      console.error("[subscribeToOutgoingRequests] Error:", error);
      onUpdate([]);
    }
  );
};

/**
 * Remove friend
 * @param {string} friendUid - Friend's user ID
 * @returns {Promise<{success: boolean, error: string|null}>}
 */
export const removeFriend = async friendUid => {
  try {
    const currentUser = auth.currentUser;
    if (!currentUser) {
      return { success: false, error: "No user logged in" };
    }

    // Remove from both users' friends lists
    const myFriendsRef = doc(db, "friends", currentUser.uid);
    const theirFriendsRef = doc(db, "friends", friendUid);

    await updateDoc(myFriendsRef, { list: arrayRemove(friendUid) });
    // The rules only let us remove ourselves, and only if we're on their list.
    try {
      await updateDoc(theirFriendsRef, { list: arrayRemove(currentUser.uid) });
    } catch (error) {
      console.warn("Remove from friend's list skipped:", error.code || error);
    }

    return { success: true, error: null };
  } catch (error) {
    console.error("Remove friend error:", error);
    return { success: false, error: error.message };
  }
};

// ==================== MESSAGING ====================

/**
 * Get or create a conversation between two users
 * @param {string} otherUserId - The other user's ID
 * @returns {Promise<{conversationId: string|null, error: string|null}>}
 */
export const getOrCreateConversation = async otherUserId => {
  try {
    const currentUser = auth.currentUser;
    if (!currentUser) {
      return { conversationId: null, error: "No user logged in" };
    }

    // Create a consistent conversation ID (sorted user IDs)
    const participants = [currentUser.uid, otherUserId].sort();
    const conversationId = participants.join("_");

    const conversationRef = doc(db, "conversations", conversationId);
    const conversationDoc = await getDoc(conversationRef);

    if (!conversationDoc.exists()) {
      // Create new conversation
      await setDoc(conversationRef, {
        participants,
        createdAt: serverTimestamp(),
        lastMessage: null,
        lastMessageAt: serverTimestamp(),
      });
    }

    return { conversationId, error: null };
  } catch (error) {
    console.error("Get/create conversation error:", error);
    return { conversationId: null, error: error.message };
  }
};

/**
 * Send a message in a conversation
 * @param {string} conversationId - Conversation ID
 * @param {string} text - Message text
 * @returns {Promise<{success: boolean, messageId: string|null, error: string|null}>}
 */
export const sendMessage = async (conversationId, text) => {
  try {
    const currentUser = auth.currentUser;
    if (!currentUser) {
      return { success: false, messageId: null, error: "No user logged in" };
    }

    if (!text.trim()) {
      return { success: false, messageId: null, error: "Message cannot be empty" };
    }

    // Get conversation to find other participant
    const conversationRef = doc(db, "conversations", conversationId);
    const conversationDoc = await getDoc(conversationRef);
    const conversationData = conversationDoc.data();
    const otherUserId = conversationData.participants.find(id => id !== currentUser.uid);

    // Add message to messages subcollection
    const messagesRef = collection(db, "conversations", conversationId, "messages");
    const messageDoc = await addDoc(messagesRef, {
      senderId: currentUser.uid,
      text: text.trim(),
      createdAt: serverTimestamp(),
      read: false,
    });

    // Update conversation's last message and increment unread counter for recipient
    await updateDoc(conversationRef, {
      lastMessage: text.trim(),
      lastMessageSenderId: currentUser.uid,
      lastMessageAt: serverTimestamp(),
      [`unreadCount.${otherUserId}`]: increment(1),
    });

    return { success: true, messageId: messageDoc.id, error: null };
  } catch (error) {
    console.error("Send message error:", error);
    return { success: false, messageId: null, error: error.message };
  }
};

/**
 * Get recent messages for a conversation, regardless of age
 * @param {string} conversationId - Conversation ID
 * @param {number} limitCount - Max messages to fetch
 * @returns {Promise<{messages: array, error: string|null}>}
 */
export const getMessages = async (conversationId, limitCount = 100) => {
  try {
    const currentUser = auth.currentUser;
    if (!currentUser) {
      return { messages: [], error: "No user logged in" };
    }

    const messagesRef = collection(db, "conversations", conversationId, "messages");
    const q = query(messagesRef, orderBy("createdAt", "desc"), limit(limitCount));
    const snapshot = await getDocs(q);

    const messages = snapshot.docs
      .map(docSnap => ({
        id: docSnap.id,
        ...docSnap.data(),
        createdAt: docSnap.data().createdAt?.toDate(),
        isOwn: docSnap.data().senderId === currentUser.uid,
      }))
      .reverse();

    return { messages, error: null };
  } catch (error) {
    console.error("Get messages error:", error);
    return { messages: [], error: error.message };
  }
};

/**
 * Mark the other participant's unread messages as read and reset the current
 * user's unread counter. Only unread messages are fetched, so this costs one
 * read per unread message instead of the whole conversation.
 * @param {string} conversationId - Conversation ID
 * @param {string} [otherUserId] - The other participant's ID
 * @returns {Promise<{success: boolean, updated?: number, error: string|null}>}
 */
export const markMessagesAsRead = async (conversationId, otherUserId) => {
  try {
    const currentUser = auth.currentUser;
    if (!currentUser) {
      return { success: false, error: "No user logged in" };
    }

    const senderId =
      otherUserId || conversationId.split("_").find(id => id !== currentUser.uid);
    const messagesRef = collection(db, "conversations", conversationId, "messages");
    // Equality-only filters are served by single-field indexes
    const snapshot = await getDocs(
      query(messagesRef, where("senderId", "==", senderId), where("read", "==", false))
    );

    // A batch holds at most 500 writes; the last one also resets the counter
    const docs = snapshot.docs;
    for (let start = 0; start < docs.length || start === 0; start += 450) {
      const batch = writeBatch(db);
      docs.slice(start, start + 450).forEach(docSnap => {
        batch.update(docSnap.ref, { read: true });
      });
      if (start + 450 >= docs.length) {
        batch.update(doc(db, "conversations", conversationId), {
          [`unreadCount.${currentUser.uid}`]: 0,
        });
      }
      await batch.commit();
    }

    return { success: true, updated: docs.length, error: null };
  } catch (error) {
    console.error("Mark messages as read error:", error);
    return { success: false, error: error.message };
  }
};

/**
 * Watch the unread counters kept on each of the user's conversation documents.
 * Only conversations that change are read again, unlike polling the query.
 * @param {function} onUpdate - Receives {count, newMessages} on every change
 * @returns {function} Unsubscribe function
 */
export const subscribeToUnreadMessages = onUpdate => {
  const currentUser = auth?.currentUser;
  if (!db || !currentUser) return () => {};

  const q = query(
    collection(db, "conversations"),
    where("participants", "array-contains", currentUser.uid)
  );

  return onSnapshot(
    q,
    async snapshot => {
      try {
        const unread = snapshot.docs
          .map(docSnap => {
            const data = docSnap.data();
            return {
              conversationId: docSnap.id,
              data,
              otherUserId: data.participants.find(id => id !== currentUser.uid),
              unreadCount: data.unreadCount?.[currentUser.uid] || 0,
            };
          })
          .filter(conversation => conversation.unreadCount > 0);

        const userDataMap = await batchGetUserData(unread.map(c => c.otherUserId));
        const newMessages = unread.map(
          ({ conversationId, data, otherUserId, unreadCount }) => {
            const userData = userDataMap.get(otherUserId) || { displayName: "Someone" };
            return {
              conversationId,
              senderId: otherUserId,
              senderName: userData.displayName,
              senderPhoto: userData.photoURL,
              messageText:
                data.lastMessageSenderId === otherUserId ? data.lastMessage : undefined,
              unreadCount,
            };
          }
        );

        onUpdate({
          count: unread.reduce((sum, c) => sum + c.unreadCount, 0),
          newMessages,
        });
      } catch (error) {
        console.error("[subscribeToUnreadMessages] Error:", error);
      }
    },
    error => console.error("[subscribeToUnreadMessages] Error:", error)
  );
};

/**
 * Convert Firebase error codes to user-friendly messages
 * @param {string} errorCode - Firebase error code
 * @returns {string} User-friendly error message
 */
const getErrorMessage = errorCode => {
  const errorMessages = {
    "auth/email-already-in-use": "This email is already registered",
    "auth/invalid-email": "Invalid email address",
    "auth/operation-not-allowed": "Operation not allowed",
    "auth/weak-password": "Password is too weak",
    "auth/user-disabled": "This account has been disabled",
    "auth/user-not-found": "No account found with this email",
    "auth/wrong-password": "Incorrect password",
    "auth/invalid-credential": "Invalid credentials",
    "auth/too-many-requests": "Too many attempts. Please try again later",
    "auth/network-request-failed": "Network error. Please check your connection",
    "auth/requires-recent-login": "Please log in again to perform this action",
  };

  return errorMessages[errorCode] || "An unexpected error occurred";
};

/**
 * Get all notifications from the notifications collection
 * @returns {Promise<{notifications: array, error: string|null}>}
 */
export const getNotifications = async () => {
  try {
    const notificationsRef = collection(db, "notifications");
    const snapshot = await getDocs(notificationsRef);

    const notifications = snapshot.docs.map(docSnap => ({
      id: docSnap.id,
      ...docSnap.data(),
    }));

    return { notifications, error: null };
  } catch (error) {
    console.error("Get notifications error:", error);
    return { notifications: [], error: error.message };
  }
};

/**
 * Upload a game save backup to cloud storage
 * @param {File} file - The backup file to upload
 * @param {string} gameName - Name of the game
 * @param {string} backupName - Name for this backup
 * @returns {Promise<{success: boolean, backupId: string|null, error: string|null}>}
 */
export const uploadBackup = async (file, gameName, backupName) => {
  try {
    const user = auth.currentUser;
    if (!user) {
      return { success: false, backupId: null, error: "Not authenticated" };
    }

    const formData = new FormData();
    formData.append("file", file);
    formData.append("gameName", gameName);
    formData.append("backupName", backupName);
    formData.append("userId", user.uid);

    const response = await userAuthenticatedFetch(
      user,
      `${API_URL}/ascend/backups/upload`,
      {
        method: "POST",
        body: formData,
      }
    );

    const data = await response.json();

    if (!response.ok) {
      return {
        success: false,
        backupId: null,
        error: data.error || "Failed to upload backup",
        code: data.code,
      };
    }

    return { success: true, backupId: data.backupId, error: null };
  } catch (error) {
    console.error("Upload backup error:", error);
    return { success: false, backupId: null, error: error.message };
  }
};

/**
 * List all backups for the current user
 * @param {string} gameName - Optional: filter by game name
 * @returns {Promise<{backups: array, error: string|null}>}
 */
export const listBackups = async (gameName = null) => {
  try {
    const user = auth.currentUser;
    if (!user) {
      return { backups: [], error: "Not authenticated" };
    }

    const url = new URL(`${API_URL}/ascend/backups/list`);
    url.searchParams.append("userId", user.uid);
    if (gameName) {
      url.searchParams.append("gameName", gameName);
    }

    const response = await userAuthenticatedFetch(user, url, {
      method: "GET",
      headers: {},
    });

    const data = await response.json();

    if (!response.ok) {
      return {
        backups: [],
        error: data.error || "Failed to list backups",
        code: data.code,
      };
    }

    return { backups: data.backups, error: null };
  } catch (error) {
    console.error("List backups error:", error);
    return { backups: [], error: error.message };
  }
};

/**
 * Headers for a report: the app version (reports are only accepted from the
 * latest release) and, when signed in, the member so they can track it in Ascend
 * @returns {Promise<object>}
 */
export const getReporterHeaders = async () => {
  const headers = getClientVersionHeaders();
  const user = auth?.currentUser;
  if (!user) return headers;
  try {
    return { ...headers, "X-Ascend-Token": await user.getIdToken() };
  } catch (error) {
    console.warn("Could not attach Ascend account to report:", error);
    return headers;
  }
};

/**
 * List the reports the current user sent while signed in, newest first
 * @returns {Promise<{reports: array, error: string|null}>}
 */
export const listMyReports = async () => {
  try {
    const user = auth.currentUser;
    if (!user) {
      return { reports: [], error: "Not authenticated" };
    }

    const response = await userAuthenticatedFetch(user, `${API_URL}/ascend/reports`, {
      method: "GET",
    });
    const data = await response.json().catch(() => ({}));

    if (!response.ok) {
      return { reports: [], error: data.error || "Failed to load reports" };
    }

    return { reports: data.reports || [], error: null };
  } catch (error) {
    console.error("List reports error:", error);
    return { reports: [], error: error.message };
  }
};

/**
 * The signed-in member's personal notifications (review likes, ...), newest first
 * @returns {Promise<{notifications: Array, error: string|null}>}
 */
export const listMemberNotifications = async () => {
  try {
    const user = auth.currentUser;
    if (!user) {
      return { notifications: [], error: "Not authenticated" };
    }

    const response = await userAuthenticatedFetch(
      user,
      `${API_URL}/ascend/member-notifications`,
      { method: "GET" }
    );
    const data = await response.json().catch(() => ({}));

    if (!response.ok) {
      return {
        notifications: [],
        error: data.error || "Failed to load notifications",
      };
    }

    return { notifications: data.notifications || [], error: null };
  } catch (error) {
    console.error("List member notifications error:", error);
    return { notifications: [], error: error.message };
  }
};

/**
 * IDs of a game's reviews the signed-in member has liked
 * @param {string} gameID
 * @returns {Promise<{liked: string[], error: string|null}>}
 */
export const getLikedReviews = async gameID => {
  try {
    const user = auth.currentUser;
    if (!user) {
      return { liked: [], error: "Not authenticated" };
    }

    const response = await userAuthenticatedFetch(
      user,
      `${API_URL}/app/v2/gamerating/${encodeURIComponent(gameID)}/likes`,
      { method: "GET" }
    );
    const data = await response.json().catch(() => ({}));

    if (!response.ok) {
      return { liked: [], error: data.error || "Failed to load liked reviews" };
    }

    return { liked: data.liked || [], error: null };
  } catch (error) {
    console.error("Get liked reviews error:", error);
    return { liked: [], error: error.message };
  }
};

/**
 * The signed-in member's own reviews, newest first, for their Profile page.
 * Anonymous reviews are included, since only the member sees this list.
 * @returns {Promise<{reviews: object[], error: string|null}>}
 */
export const getMyReviews = async () => {
  try {
    const user = auth.currentUser;
    if (!user) {
      return { reviews: [], error: "Not authenticated" };
    }

    const response = await userAuthenticatedFetch(
      user,
      `${API_URL}/app/v2/reviews/mine`,
      { method: "GET" }
    );
    const data = await response.json().catch(() => ({}));

    if (!response.ok) {
      return { reviews: [], error: data.error || "Failed to load reviews" };
    }

    return { reviews: Array.isArray(data.reviews) ? data.reviews : [], error: null };
  } catch (error) {
    console.error("Get user reviews error:", error);
    return { reviews: [], error: error.message };
  }
};

/**
 * Whether the signed-in member answered the review specs question, the specs
 * they share, and whether they have left any review
 * @returns {Promise<{answered: boolean, consented: boolean, specs: object|null, hasReviews: boolean, error: string|null}>}
 */
export const getReviewSpecs = async () => {
  try {
    const user = auth.currentUser;
    if (!user) {
      return { error: "Not authenticated" };
    }

    const response = await userAuthenticatedFetch(
      user,
      `${API_URL}/app/v2/reviews/specs`,
      {
        method: "GET",
      }
    );
    const data = await response.json().catch(() => ({}));

    if (!response.ok) {
      return { error: data.error || "Failed to load review specs" };
    }

    return {
      answered: data.answered === true,
      consented: data.consented === true,
      specs: data.specs || null,
      hasReviews: data.hasReviews === true,
      error: null,
    };
  } catch (error) {
    console.error("Get review specs error:", error);
    return { error: error.message };
  }
};

/**
 * Share PC specs with every review the member left and leaves (consent true),
 * or stop sharing them (consent false)
 * @param {boolean} consent
 * @param {{os?: string, cpu?: string, gpu?: string, ram?: string}} [specs]
 * @param {object} [detected] What this PC reported, so moderators can see edits
 * @returns {Promise<{consented: boolean, specs: object|null, error: string|null, code?: string}>}
 */
export const saveReviewSpecs = async (consent, specs, detected) => {
  try {
    const user = auth.currentUser;
    if (!user) {
      return { error: "Not authenticated" };
    }

    const response = await userAuthenticatedFetch(
      user,
      `${API_URL}/app/v2/reviews/specs`,
      {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(consent ? { consent, specs, detected } : { consent }),
      }
    );
    const data = await response.json().catch(() => ({}));

    if (!response.ok) {
      return { error: data.error || "Failed to save review specs", code: data.code };
    }

    return { consented: data.consented === true, specs: data.specs || null, error: null };
  } catch (error) {
    console.error("Save review specs error:", error);
    return { error: error.message };
  }
};

/**
 * Like or unlike a review
 * @param {string} gameID
 * @param {string} reviewId
 * @param {boolean} liked
 * @returns {Promise<{liked: boolean, likeCount: number, error: string|null}>}
 */
export const likeReview = async (gameID, reviewId, liked) => {
  try {
    const user = auth.currentUser;
    if (!user) {
      return { error: "Not authenticated" };
    }

    const response = await userAuthenticatedFetch(
      user,
      `${API_URL}/app/v2/gamerating/${encodeURIComponent(gameID)}/reviews/${encodeURIComponent(reviewId)}/like`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ liked }),
      }
    );
    const data = await response.json().catch(() => ({}));

    if (!response.ok) {
      return { error: data.error || "Failed to like review", code: data.code };
    }

    return { liked: data.liked, likeCount: data.likeCount, error: null };
  } catch (error) {
    console.error("Like review error:", error);
    return { error: error.message };
  }
};

/**
 * The signed-in member's playtime flags (time the server didn't count), newest first
 * @returns {Promise<{flags: Array, error: string|null}>}
 */
export const listPlaytimeFlags = async () => {
  try {
    const user = auth.currentUser;
    if (!user) {
      return { flags: [], error: "Not authenticated" };
    }

    const response = await userAuthenticatedFetch(
      user,
      `${API_URL}/ascend/playtime-flags`,
      {
        method: "GET",
      }
    );
    const data = await response.json().catch(() => ({}));

    if (!response.ok) {
      return { flags: [], error: data.error || "Failed to load playtime flags" };
    }

    return { flags: data.flags || [], error: null };
  } catch (error) {
    console.error("List playtime flags error:", error);
    return { flags: [], error: error.message };
  }
};

/**
 * Tell the lead developer a playtime flag was wrong
 * @param {string} flagId
 * @param {string} reason - realPlay | otherDevice | clock | other
 * @param {string} details
 * @returns {Promise<{flag: object|null, error: string|null}>}
 */
export const disputePlaytimeFlag = async (flagId, reason, details) => {
  try {
    const user = auth.currentUser;
    if (!user) {
      return { flag: null, error: "Not authenticated" };
    }

    const response = await userAuthenticatedFetch(
      user,
      `${API_URL}/ascend/playtime-flags/${encodeURIComponent(flagId)}/dispute`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reason, details }),
      }
    );
    const data = await response.json().catch(() => ({}));

    if (!response.ok) {
      return { flag: null, error: data.error || "Failed to send report" };
    }

    return { flag: data.flag, error: null };
  } catch (error) {
    console.error("Dispute playtime flag error:", error);
    return { flag: null, error: error.message };
  }
};

/**
 * Send a review card customization request. GET reads the background and
 * style, POST uploads a background (waits for approval), PATCH changes the
 * style (aura/text colors, image opacity), DELETE removes the background.
 * @returns {Promise<{background: object|null, style: object|undefined, error: string|null, code?: string}>}
 */
const reviewCardRequest = async (method, body, headers, query = "") => {
  try {
    const user = auth.currentUser;
    if (!user) {
      return { background: null, error: "Not authenticated" };
    }

    const response = await userAuthenticatedFetch(
      user,
      `${API_URL}/ascend/review-card${query}`,
      {
        method,
        body,
        headers,
      }
    );
    const data = await response.json().catch(() => ({}));

    if (!response.ok) {
      return {
        background: null,
        error: data.error || "Review card request failed",
        code: data.code,
      };
    }

    return {
      background: data.background || null,
      pending: data.pending || null,
      style: data.style,
      error: null,
    };
  } catch (error) {
    console.error("Review card request error:", error);
    return { background: null, error: error.message };
  }
};

export const getReviewCard = () => reviewCardRequest("GET");

export const uploadReviewCardBackground = file => {
  const formData = new FormData();
  formData.append("file", file);
  return reviewCardRequest("POST", formData);
};

/**
 * @param {{pendingOnly?: boolean}} options - pendingOnly cancels just the
 *   upload awaiting approval and keeps the approved background
 */
export const deleteReviewCardBackground = ({ pendingOnly = false } = {}) =>
  reviewCardRequest("DELETE", undefined, undefined, pendingOnly ? "?pending=1" : "");

/**
 * @param {{auraColor?: string|null, textColor?: string|null, imageOpacity?: number|null}} style
 *   colors as #RRGGBB, opacity as 10-100; null resets a field
 */
export const updateReviewCardStyle = style =>
  reviewCardRequest("PATCH", JSON.stringify(style), {
    "Content-Type": "application/json",
  });

/**
 * Get download URL for a backup
 * @param {string} backupId - The backup ID
 * @returns {Promise<{downloadUrl: string|null, backupName: string|null, gameName: string|null, error: string|null}>}
 */
export const getBackupDownloadUrl = async backupId => {
  try {
    const user = auth.currentUser;
    if (!user) {
      return {
        downloadUrl: null,
        backupName: null,
        gameName: null,
        error: "Not authenticated",
      };
    }

    const url = new URL(`${API_URL}/ascend/backups/download/${backupId}`);
    url.searchParams.append("userId", user.uid);

    const response = await userAuthenticatedFetch(user, url, {
      method: "GET",
      headers: {},
    });

    const data = await response.json();

    if (!response.ok) {
      return {
        downloadUrl: null,
        backupName: null,
        gameName: null,
        error: data.error || "Failed to get download URL",
        code: data.code,
      };
    }

    return {
      downloadUrl: data.downloadUrl,
      backupName: data.backupName,
      gameName: data.gameName,
      error: null,
    };
  } catch (error) {
    console.error("Get backup download URL error:", error);
    return { downloadUrl: null, backupName: null, gameName: null, error: error.message };
  }
};

/**
 * Delete a backup
 * @param {string} backupId - The backup ID to delete
 * @returns {Promise<{success: boolean, error: string|null}>}
 */
export const deleteBackup = async backupId => {
  try {
    const user = auth.currentUser;
    if (!user) {
      return { success: false, error: "Not authenticated" };
    }

    const url = new URL(`${API_URL}/ascend/backups/delete/${backupId}`);
    url.searchParams.append("userId", user.uid);

    const response = await userAuthenticatedFetch(user, url, {
      method: "DELETE",
      headers: {},
    });

    const data = await response.json();

    if (!response.ok) {
      return {
        success: false,
        error: data.error || "Failed to delete backup",
        code: data.code,
      };
    }

    return { success: true, error: null };
  } catch (error) {
    console.error("Delete backup error:", error);
    return { success: false, error: error.message };
  }
};

// ============================================================================
// OPTIMIZED MESSAGING FUNCTIONS - Real-time listeners
// ============================================================================

/**
 * Subscribe to real-time messages in a conversation
 * @param {string} conversationId - Conversation ID
 * @param {function} onUpdate - Callback function receiving messages array
 * @param {number} limitCount - Max messages to fetch (default: 50)
 * @returns {function} Unsubscribe function
 */
export const subscribeToMessages = (conversationId, onUpdate, limitCount = 50) => {
  if (!conversationId) return () => {};

  const currentUser = auth.currentUser;
  if (!currentUser) return () => {};

  const messagesRef = collection(db, "conversations", conversationId, "messages");
  const q = query(messagesRef, orderBy("createdAt", "desc"), limit(limitCount));

  return onSnapshot(
    q,
    snapshot => {
      const messages = snapshot.docs
        .map(docSnap => ({
          id: docSnap.id,
          ...docSnap.data(),
          createdAt: docSnap.data().createdAt?.toDate(),
          isOwn: docSnap.data().senderId === currentUser.uid,
        }))
        .reverse();
      onUpdate(messages);
    },
    error => {
      console.error("[subscribeToMessages] Error:", error);
      onUpdate([]);
    }
  );
};

/**
 * Subscribe to real-time conversation list updates
 * @param {function} onUpdate - Callback function receiving conversations array
 * @returns {function} Unsubscribe function
 */
export const subscribeToConversations = onUpdate => {
  const currentUser = auth.currentUser;
  if (!currentUser) return () => {};

  const conversationsRef = collection(db, "conversations");
  const q = query(
    conversationsRef,
    where("participants", "array-contains", currentUser.uid),
    orderBy("lastMessageAt", "desc"),
    limit(20)
  );

  // Read receipts update conversation docs often, so reuse the friends list briefly
  let friendUidsCache = null;
  const getFriendUids = async () => {
    if (!friendUidsCache || Date.now() - friendUidsCache.at > STATUS_CACHE_DURATION) {
      friendUidsCache = { uids: await getMyFriendUids(), at: Date.now() };
    }
    return friendUidsCache.uids;
  };

  return onSnapshot(
    q,
    async snapshot => {
      // Extract all other user IDs first
      const conversationData = snapshot.docs.map(docSnap => {
        const data = docSnap.data();
        const otherUserId = data.participants.find(id => id !== currentUser.uid);
        return { docSnap, data, otherUserId };
      });

      const otherUserIds = conversationData.map(c => c.otherUserId);

      // Batch fetch all user data and statuses at once
      const [userDataMap, statusMap, friendUids] = await Promise.all([
        batchGetUserData(otherUserIds),
        batchGetUserStatus(otherUserIds),
        getFriendUids(),
      ]);

      // Build conversations array
      const conversations = conversationData.map(({ docSnap, data, otherUserId }) => {
        const userData = userDataMap.get(otherUserId) || {
          displayName: "Unknown User",
          photoURL: null,
        };
        const status = statusMap.get(otherUserId) || "offline";
        const unreadCount = data.unreadCount?.[currentUser.uid] || 0;

        return {
          id: docSnap.id,
          otherUser: {
            uid: otherUserId,
            displayName: userData.displayName,
            photoURL: userData.photoURL,
            status,
            owner: userData.owner || false,
            contributor: userData.contributor || false,
            bugCatcher: userData.bugCatcher || false,
            private: userData.private || false,
            isFriend: friendUids.has(otherUserId),
            reviewCount: userData.reviewCount,
            discordLinked: Boolean(userData.socials?.linkedDiscord),
            lifetimeMember: userData.ascendSubscription?.lifetime === true,
            level: userData.private ? 0 : userData.profileStats?.level || 1,
            verified: userData.verified || false,
          },
          lastMessage: data.lastMessage,
          lastMessageSenderId: data.lastMessageSenderId,
          lastMessageAt: data.lastMessageAt?.toDate(),
          unreadCount,
        };
      });

      onUpdate(conversations);
    },
    error => {
      console.error("[subscribeToConversations] Error:", error);
      onUpdate([]);
    }
  );
};

/**
 * Get messages with cursor-based pagination
 * @param {string} conversationId - Conversation ID
 * @param {object} lastDoc - Last document from previous query (for pagination)
 * @param {number} limitCount - Number of messages to fetch (default: 20)
 * @returns {Promise<{messages: array, lastDoc: object|null, hasMore: boolean, error: string|null}>}
 */
export const getMessagesPaginated = async (
  conversationId,
  lastDoc = null,
  limitCount = 20
) => {
  try {
    const currentUser = auth.currentUser;
    if (!currentUser) {
      return { messages: [], lastDoc: null, hasMore: false, error: "No user logged in" };
    }

    const messagesRef = collection(db, "conversations", conversationId, "messages");
    let q = query(
      messagesRef,
      orderBy("createdAt", "desc"),
      limit(limitCount + 1) // Fetch one extra to check if there are more
    );

    if (lastDoc) {
      q = query(q, startAfter(lastDoc));
    }

    const snapshot = await getDocs(q);
    const hasMore = snapshot.docs.length > limitCount;
    const docs = hasMore ? snapshot.docs.slice(0, limitCount) : snapshot.docs;

    const messages = docs
      .map(docSnap => ({
        id: docSnap.id,
        ...docSnap.data(),
        createdAt: docSnap.data().createdAt?.toDate(),
        isOwn: docSnap.data().senderId === currentUser.uid,
      }))
      .reverse();

    return {
      messages,
      lastDoc: docs[docs.length - 1] || null,
      hasMore,
      error: null,
    };
  } catch (error) {
    console.error("Get messages paginated error:", error);
    return { messages: [], lastDoc: null, hasMore: false, error: error.message };
  }
};

/**
 * Active message listeners management
 */
const activeMessageListeners = new Map();

/**
 * Manage message listeners - only keep active conversation subscribed
 * @param {string} activeConversationId - Currently active conversation ID
 * @param {function} onUpdate - Callback for message updates
 */
export const manageMessageListeners = (activeConversationId, onUpdate) => {
  // Unsubscribe from all except active
  activeMessageListeners.forEach((unsubscribe, id) => {
    if (id !== activeConversationId) {
      unsubscribe();
      activeMessageListeners.delete(id);
    }
  });

  // Subscribe to active conversation if not already subscribed
  if (activeConversationId && !activeMessageListeners.has(activeConversationId)) {
    const unsubscribe = subscribeToMessages(activeConversationId, onUpdate);
    activeMessageListeners.set(activeConversationId, unsubscribe);
  }
};

/**
 * Cleanup all message listeners (call on unmount)
 */
export const cleanupMessageListeners = () => {
  activeMessageListeners.forEach(unsubscribe => unsubscribe());
  activeMessageListeners.clear();
};

// ==================== COMMUNITY SYSTEM ====================

/**
 * Request to create a new community for a game
 * @param {string} gameId - Game ID from the game database
 * @param {string} name - Community name
 * @param {string} description - Community description
 * @param {string} iconUrl - Optional icon URL
 * @returns {Promise<{success: boolean, requestId: string|null, error: string|null}>}
 */
export const requestCommunityCreation = async (
  gameId,
  name,
  description,
  iconUrl = null
) => {
  try {
    const user = auth.currentUser;
    if (!user) {
      return { success: false, requestId: null, error: "Not authenticated" };
    }

    // Validate inputs
    if (!gameId || !name || !description) {
      return { success: false, requestId: null, error: "Missing required fields" };
    }

    if (name.length > 50) {
      return {
        success: false,
        requestId: null,
        error: "Name must be 50 characters or less",
      };
    }

    if (description.length > 200) {
      return {
        success: false,
        requestId: null,
        error: "Description must be 200 characters or less",
      };
    }

    // Check if user already has a pending request for this game
    const existingRequests = query(
      collection(db, "communityRequests"),
      where("gameId", "==", gameId),
      where("requestedBy", "==", user.uid),
      where("status", "==", "pending")
    );
    const existingSnapshot = await getDocs(existingRequests);
    if (!existingSnapshot.empty) {
      return {
        success: false,
        requestId: null,
        error: "You already have a pending request for this game",
      };
    }

    // Create the request
    const requestRef = await addDoc(collection(db, "communityRequests"), {
      gameId,
      name,
      description,
      iconUrl: iconUrl || null,
      requestedBy: user.uid,
      requestedByName: user.displayName || "Unknown",
      status: "pending",
      createdAt: serverTimestamp(),
    });

    return { success: true, requestId: requestRef.id, error: null };
  } catch (error) {
    console.error("Request community creation error:", error);
    return { success: false, requestId: null, error: error.message };
  }
};

/**
 * Get user's community requests
 * @returns {Promise<{data: Array|null, error: string|null}>}
 */
export const getUserCommunityRequests = async () => {
  try {
    const user = auth.currentUser;
    if (!user) {
      return { data: null, error: "Not authenticated" };
    }

    const q = query(
      collection(db, "communityRequests"),
      where("requestedBy", "==", user.uid),
      orderBy("createdAt", "desc")
    );

    const snapshot = await getDocs(q);
    const requests = [];
    snapshot.forEach(doc => {
      requests.push({ id: doc.id, ...doc.data() });
    });

    return { data: requests, error: null };
  } catch (error) {
    console.error("Get user community requests error:", error);
    return { data: null, error: error.message };
  }
};

/**
 * Get all approved communities
 * @returns {Promise<{data: Array|null, error: string|null}>}
 */
export const getApprovedCommunities = async () => {
  try {
    const user = auth.currentUser;
    if (!user) {
      return { data: null, error: "Not authenticated" };
    }

    const q = query(
      collection(db, "communities"),
      where("status", "==", "approved"),
      orderBy("memberCount", "desc")
    );

    const snapshot = await getDocs(q);
    const communities = [];
    snapshot.forEach(doc => {
      communities.push({ id: doc.id, ...doc.data() });
    });

    return { data: communities, error: null };
  } catch (error) {
    console.error("Get approved communities error:", error);
    return { data: null, error: error.message };
  }
};

/**
 * Get a specific community by ID
 * @param {string} communityId - Community ID
 * @returns {Promise<{data: object|null, error: string|null}>}
 */
export const getCommunity = async communityId => {
  try {
    const user = auth.currentUser;
    if (!user) {
      return { data: null, error: "Not authenticated" };
    }

    const docRef = doc(db, "communities", communityId);
    const docSnap = await getDoc(docRef);

    if (docSnap.exists()) {
      return { data: { id: docSnap.id, ...docSnap.data() }, error: null };
    }
    return { data: null, error: "Community not found" };
  } catch (error) {
    console.error("Get community error:", error);
    return { data: null, error: error.message };
  }
};

/**
 * Request to join a community
 * @param {string} communityId - Community ID
 * @returns {Promise<{success: boolean, error: string|null}>}
 */
export const requestJoinCommunity = async communityId => {
  try {
    const user = auth.currentUser;
    if (!user) {
      return { success: false, error: "Not authenticated" };
    }

    // Check if already a member
    const membershipId = `${communityId}_${user.uid}`;
    const memberDoc = await getDoc(doc(db, "communityMembers", membershipId));
    if (memberDoc.exists()) {
      const status = memberDoc.data().status;
      if (status === "approved") {
        return { success: false, error: "You are already a member" };
      } else if (status === "pending") {
        return { success: false, error: "You already have a pending request" };
      }
    }

    // Check if already has a pending request
    const existingRequests = query(
      collection(db, "communityJoinRequests"),
      where("communityId", "==", communityId),
      where("userId", "==", user.uid),
      where("status", "==", "pending")
    );
    const existingSnapshot = await getDocs(existingRequests);
    if (!existingSnapshot.empty) {
      return { success: false, error: "You already have a pending request" };
    }

    // Create join request
    await addDoc(collection(db, "communityJoinRequests"), {
      communityId,
      userId: user.uid,
      userName: user.displayName || "Unknown",
      userPhotoURL: user.photoURL || null,
      status: "pending",
      createdAt: serverTimestamp(),
    });

    return { success: true, error: null };
  } catch (error) {
    console.error("Request join community error:", error);
    return { success: false, error: error.message };
  }
};

/**
 * Get pending join requests for a community (owner only)
 * @param {string} communityId - Community ID
 * @returns {Promise<{data: Array|null, error: string|null}>}
 */
export const getCommunityJoinRequests = async communityId => {
  try {
    const user = auth.currentUser;
    if (!user) {
      return { data: null, error: "Not authenticated" };
    }

    // Verify user is the owner
    const communityDoc = await getDoc(doc(db, "communities", communityId));
    if (!communityDoc.exists() || communityDoc.data().ownerId !== user.uid) {
      return { data: null, error: "Not authorized" };
    }

    const q = query(
      collection(db, "communityJoinRequests"),
      where("communityId", "==", communityId),
      where("status", "==", "pending"),
      orderBy("createdAt", "desc")
    );

    const snapshot = await getDocs(q);
    const requests = [];
    snapshot.forEach(doc => {
      requests.push({ id: doc.id, ...doc.data() });
    });

    return { data: requests, error: null };
  } catch (error) {
    console.error("Get community join requests error:", error);
    return { data: null, error: error.message };
  }
};

/**
 * Get community members
 * @param {string} communityId - Community ID
 * @returns {Promise<{data: Array|null, error: string|null}>}
 */
export const getCommunityMembers = async communityId => {
  try {
    const user = auth.currentUser;
    if (!user) {
      return { data: null, error: "Not authenticated" };
    }

    // Check if user is a member
    const membershipId = `${communityId}_${user.uid}`;
    const memberDoc = await getDoc(doc(db, "communityMembers", membershipId));
    if (!memberDoc.exists() || memberDoc.data().status !== "approved") {
      return { data: null, error: "Not a member of this community" };
    }

    const q = query(
      collection(db, "communityMembers"),
      where("communityId", "==", communityId),
      where("status", "==", "approved")
    );

    const snapshot = await getDocs(q);
    const members = [];
    snapshot.forEach(doc => {
      members.push({ id: doc.id, ...doc.data() });
    });

    return { data: members, error: null };
  } catch (error) {
    console.error("Get community members error:", error);
    return { data: null, error: error.message };
  }
};

/**
 * Get community channels
 * @param {string} communityId - Community ID
 * @returns {Promise<{data: Array|null, error: string|null}>}
 */
export const getCommunityChannels = async communityId => {
  try {
    const user = auth.currentUser;
    if (!user) {
      return { data: null, error: "Not authenticated" };
    }

    // Check if user is a member
    const membershipId = `${communityId}_${user.uid}`;
    const memberDoc = await getDoc(doc(db, "communityMembers", membershipId));
    if (!memberDoc.exists() || memberDoc.data().status !== "approved") {
      return { data: null, error: "Not a member of this community" };
    }

    const q = query(
      collection(db, "communityChannels"),
      where("communityId", "==", communityId),
      orderBy("order", "asc")
    );

    const snapshot = await getDocs(q);
    const channels = [];
    snapshot.forEach(doc => {
      channels.push({ id: doc.id, ...doc.data() });
    });

    return { data: channels, error: null };
  } catch (error) {
    console.error("Get community channels error:", error);
    return { data: null, error: error.message };
  }
};

/**
 * Send a message to a community
 * @param {string} communityId - Community ID
 * @param {string} content - Message content
 * @returns {Promise<{success: boolean, messageId: string|null, error: string|null}>}
 */
export const sendCommunityMessage = async (communityId, content) => {
  try {
    const user = auth.currentUser;
    if (!user) {
      return { success: false, messageId: null, error: "Not authenticated" };
    }

    // Validate content
    if (!content || content.trim().length === 0) {
      return { success: false, messageId: null, error: "Message cannot be empty" };
    }

    if (content.length > 2000) {
      return {
        success: false,
        messageId: null,
        error: "Message too long (max 2000 characters)",
      };
    }

    // Check if user is a member
    const membershipId = `${communityId}_${user.uid}`;
    const memberDoc = await getDoc(doc(db, "communityMembers", membershipId));
    if (!memberDoc.exists() || memberDoc.data().status !== "approved") {
      return { success: false, messageId: null, error: "Not a member of this community" };
    }

    // Create message
    const messageRef = await addDoc(collection(db, "communityMessages"), {
      communityId,
      senderId: user.uid,
      senderName: user.displayName || "Unknown",
      senderPhotoURL: user.photoURL || null,
      content: content.trim(),
      createdAt: serverTimestamp(),
    });

    return { success: true, messageId: messageRef.id, error: null };
  } catch (error) {
    console.error("Send community message error:", error);
    return { success: false, messageId: null, error: error.message };
  }
};

/**
 * Get community messages for a channel (latest 50)
 * @param {string} communityId - Community ID
 * @param {string} channelId - Channel ID (optional, if not provided returns all messages for community)
 * @param {number} limitCount - Number of messages to fetch (default 50)
 * @returns {Promise<{data: Array|null, error: string|null}>}
 */
export const getCommunityMessages = async (
  communityId,
  channelId = null,
  limitCount = 50
) => {
  try {
    const user = auth.currentUser;
    if (!user) {
      return { data: null, error: "Not authenticated" };
    }

    // Check if user is a member
    const membershipId = `${communityId}_${user.uid}`;
    const memberDoc = await getDoc(doc(db, "communityMembers", membershipId));
    if (!memberDoc.exists() || memberDoc.data().status !== "approved") {
      return { data: null, error: "Not a member of this community" };
    }

    // Build query - only filter by channelId if provided
    let q;
    if (channelId) {
      q = query(
        collection(db, "communityMessages"),
        where("communityId", "==", communityId),
        where("channelId", "==", channelId),
        orderBy("createdAt", "desc"),
        limit(limitCount)
      );
    } else {
      q = query(
        collection(db, "communityMessages"),
        where("communityId", "==", communityId),
        orderBy("createdAt", "desc"),
        limit(limitCount)
      );
    }

    const snapshot = await getDocs(q);
    const messages = [];
    snapshot.forEach(doc => {
      messages.push({ id: doc.id, ...doc.data() });
    });

    // Reverse to show oldest first
    return { data: messages.reverse(), error: null };
  } catch (error) {
    console.error("Get community messages error:", error);
    return { data: null, error: error.message };
  }
};

/**
 * Subscribe to real-time community messages
 * @param {string} communityId - Community ID
 * @param {function} onUpdate - Callback function receiving messages array
 * @returns {function} Unsubscribe function
 */
export const subscribeToCommunityMessages = (communityId, onUpdate) => {
  if (!communityId) return () => {};

  const q = query(
    collection(db, "communityMessages"),
    where("communityId", "==", communityId),
    orderBy("createdAt", "desc"),
    limit(50)
  );

  const unsubscribe = onSnapshot(
    q,
    snapshot => {
      const messages = [];
      snapshot.forEach(doc => {
        messages.push({ id: doc.id, ...doc.data() });
      });
      onUpdate(messages.reverse());
    },
    error => {
      console.error("[subscribeToCommunityMessages] Error:", error);
    }
  );

  return unsubscribe;
};

/**
 * Check if user is a member of a community
 * @param {string} communityId - Community ID
 * @returns {Promise<{isMember: boolean, isOwner: boolean, error: string|null}>}
 */
export const checkCommunityMembership = async communityId => {
  try {
    const user = auth.currentUser;
    if (!user) {
      return { isMember: false, isOwner: false, error: "Not authenticated" };
    }

    const membershipId = `${communityId}_${user.uid}`;
    const memberDoc = await getDoc(doc(db, "communityMembers", membershipId));

    if (!memberDoc.exists() || memberDoc.data().status !== "approved") {
      return { isMember: false, isOwner: false, error: null };
    }

    // Check if owner
    const communityDoc = await getDoc(doc(db, "communities", communityId));
    const isOwner = communityDoc.exists() && communityDoc.data().ownerId === user.uid;

    return { isMember: true, isOwner, error: null };
  } catch (error) {
    console.error("Check community membership error:", error);
    return { isMember: false, isOwner: false, error: error.message };
  }
};

/**
 * Get user's joined communities
 * @returns {Promise<{data: Array|null, error: string|null}>}
 */
export const getUserCommunities = async () => {
  try {
    const user = auth.currentUser;
    if (!user) {
      return { data: null, error: "Not authenticated" };
    }

    // Get all memberships for this user
    const q = query(
      collection(db, "communityMembers"),
      where("userId", "==", user.uid),
      where("status", "==", "approved")
    );

    const snapshot = await getDocs(q);
    const communityIds = [];
    snapshot.forEach(doc => {
      communityIds.push(doc.data().communityId);
    });

    if (communityIds.length === 0) {
      return { data: [], error: null };
    }

    // Fetch community details (batch in groups of 10 due to Firestore 'in' limit)
    const communities = [];
    for (let i = 0; i < communityIds.length; i += 10) {
      const batch = communityIds.slice(i, i + 10);
      const q2 = query(collection(db, "communities"), where("__name__", "in", batch));
      const snapshot2 = await getDocs(q2);
      snapshot2.forEach(doc => {
        communities.push({ id: doc.id, ...doc.data() });
      });
    }

    return { data: communities, error: null };
  } catch (error) {
    console.error("Get user communities error:", error);
    return { data: null, error: error.message };
  }
};

// Export Firebase instances for advanced usage
export { app, auth, db };
