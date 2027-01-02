import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  subscribeToAuthChanges,
  subscribeToIdTokenChanges,
  loginUser,
  logoutUser,
  registerUser,
  resetPassword,
  updateUserProfile,
  changePassword,
  deleteAccount,
  getUserData,
  subscribeToUserData,
  updateUserData,
  resendVerificationEmail,
  reloadCurrentUser,
  signInWithGoogle,
  getCurrentUser,
  getTwoFactorStatus,
} from "@/services/firebase/firebaseService";
import { track } from "@/services/app/analyticsService";

const AuthContext = createContext(null);

export const useAuth = () => {
  const context = useContext(AuthContext);
  if (!context) {
    // Return default values instead of throwing to prevent crashes
    console.warn("useAuth called outside of AuthProvider, using defaults");
    return {
      user: null,
      userData: null,
      loading: false,
      error: null,
      isAuthenticated: false,
      isEmailVerified: false,
      register: async () => ({ success: false, error: "Auth not available" }),
      login: async () => ({ success: false, error: "Auth not available" }),
      logout: async () => ({ success: false, error: "Auth not available" }),
      googleSignIn: async () => ({ success: false, error: "Auth not available" }),
      forgotPassword: async () => ({ success: false, error: "Auth not available" }),
      updateProfile: async () => ({ success: false, error: "Auth not available" }),
      updatePassword: async () => ({ success: false, error: "Auth not available" }),
      removeAccount: async () => ({ success: false, error: "Auth not available" }),
      updateData: async () => ({ success: false, error: "Auth not available" }),
      resendVerificationEmail: async () => ({
        success: false,
        error: "Auth not available",
      }),
      reloadUser: async () => ({ success: false, error: "Auth not available" }),
      twoFactorUser: null,
      completeTwoFactor: async () => {},
      clearError: () => {},
    };
  }
  return context;
};

export const AuthProvider = ({ children }) => {
  const [user, setUser] = useState(null);
  const [userData, setUserData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  // Signed in with a password or Google but still owes the emailed two-step
  // code. Until then user stays null, since Firestore and the API refuse
  // everything for this sign-in.
  const [twoFactorUser, setTwoFactorUser] = useState(null);
  const userDataUnsubscribeRef = useRef(() => {});
  const handleAuthUserRef = useRef(null);
  const userRef = useRef(null);
  userRef.current = user;

  // Subscribe to auth state changes
  useEffect(() => {
    let unsubscribe = () => {};

    try {
      const handleAuthUser = async firebaseUser => {
        // Tear down any existing real-time user data listener before
        // handling the new auth state (login, logout, or user switch).
        userDataUnsubscribeRef.current();
        userDataUnsubscribeRef.current = () => {};

        // Only set once the two-step check has passed, so no error path below
        // can hand out the account before the code is entered
        let twoFactorCleared = false;
        try {
          if (firebaseUser) {
            console.log(
              "[AuthContext] Auth state changed - user logged in:",
              firebaseUser.uid
            );

            // An unreadable status counts as pending: the check fails closed
            const { pending } = await getTwoFactorStatus(firebaseUser)
              .catch(() => getTwoFactorStatus(firebaseUser, true))
              .catch(err => {
                console.error("[AuthContext] Two-step status unavailable:", err);
                return { pending: true };
              });
            if (pending) {
              setTwoFactorUser(firebaseUser);
              setUser(null);
              setUserData(null);
              return;
            }
            twoFactorCleared = true;
            setTwoFactorUser(null);

            // Fetch additional user data from Firestore
            const { data, error: fetchError } = await getUserData(firebaseUser.uid);

            // If we can't fetch user data, it might be a new account still being created
            // Try to create the missing document as a fallback
            if (fetchError || !data) {
              console.warn(
                "[AuthContext] Failed to fetch user data (might be new account):",
                fetchError
              );

              // Attempt to create missing Firestore document
              try {
                console.log(
                  "[AuthContext] Attempting to create missing Firestore document..."
                );
                const { setDoc, doc, serverTimestamp } =
                  await import("firebase/firestore");
                const { db } = await import("@/services/firebase/firebaseService");

                await setDoc(
                  doc(db, "users", firebaseUser.uid),
                  {
                    uid: firebaseUser.uid,
                    displayName: firebaseUser.displayName || "User",
                    photoURL: firebaseUser.photoURL || null,
                    bio: null,
                    country: null,
                    socials: {
                      discord: null,
                      github: null,
                      steam: null,
                    },
                    createdAt: serverTimestamp(),
                    updatedAt: serverTimestamp(),
                  },
                  { merge: true }
                );

                console.log(
                  "[AuthContext] Successfully created missing Firestore document"
                );

                // Fetch the newly created data
                const { data: newData } = await getUserData(firebaseUser.uid);
                setUser(firebaseUser);
                setUserData(newData);
                userDataUnsubscribeRef.current = subscribeToUserData(
                  firebaseUser.uid,
                  liveData => setUserData(liveData)
                );
                setLoading(false);
                return;
              } catch (createError) {
                console.error(
                  "[AuthContext] Failed to create missing Firestore document:",
                  createError
                );
                // Still set the user but with no data
                setUser(firebaseUser);
                setUserData(null);
                setLoading(false);
                return;
              }
            }

            // Only check for pending deletion if we successfully fetched user data
            if (data && data.reqDelete) {
              console.log(
                "[AuthContext] Account has pending deletion request - logging out"
              );
              // Sign out and show warning
              await logoutUser();
              setUser(null);
              setUserData(null);
              setError("ACCOUNT_PENDING_DELETION");
              setLoading(false);
              return;
            }

            console.log("[AuthContext] Setting user and user data");
            setUser(firebaseUser);
            setUserData(data);
            // Keep userData live so server-side changes (e.g. Stripe webhook
            // expiring/cancelling ascendSubscription) are reflected immediately
            // across the app instead of only on next login.
            userDataUnsubscribeRef.current = subscribeToUserData(
              firebaseUser.uid,
              liveData => setUserData(liveData)
            );
          } else {
            console.log("[AuthContext] Auth state changed - user logged out");
            setTwoFactorUser(null);
            setUser(null);
            setUserData(null);
          }
        } catch (err) {
          console.error("[AuthContext] Error in auth state change handler:", err);
          // Don't log out on error - keep the user logged in, but only once
          // two-step verification has been passed for this sign-in
          if (firebaseUser && !twoFactorCleared) {
            setTwoFactorUser(firebaseUser);
            setUser(null);
          } else {
            setUser(firebaseUser);
          }
          setUserData(null);
        } finally {
          setLoading(false);
        }
      };
      handleAuthUserRef.current = handleAuthUser;
      unsubscribe = subscribeToAuthChanges(handleAuthUser);
    } catch (err) {
      console.error("Error subscribing to auth changes:", err);
      setLoading(false);
    }

    return () => {
      unsubscribe();
      userDataUnsubscribeRef.current();
    };
  }, []);

  // A signed-in session can fall back to needing the code: two-step
  // verification turned on from another device, or an older sign-in pushed
  // out of the verified list. Both show up on the next token refresh.
  useEffect(() => {
    const unsubscribe = subscribeToIdTokenChanges(async firebaseUser => {
      if (!firebaseUser || userRef.current?.uid !== firebaseUser.uid) return;
      try {
        if ((await getTwoFactorStatus(firebaseUser)).pending) {
          handleAuthUserRef.current?.(firebaseUser);
        }
      } catch (err) {
        console.error("[AuthContext] Two-step verification check failed:", err);
      }
    });
    return () => unsubscribe();
  }, []);

  // Register new user
  const register = useCallback(
    async (email, password, displayName, hardwareId = null) => {
      setError(null);
      const result = await registerUser(email, password, displayName, hardwareId);
      if (result.error) {
        setError(result.error);
      } else {
        track("sign_up", { method: "email" });
      }
      return result;
    },
    []
  );

  // Login user
  const login = useCallback(async (email, password) => {
    setError(null);
    const result = await loginUser(email, password);
    if (result.error) {
      setError(result.error);
    } else {
      track("login", { method: "email" });
    }
    return result;
  }, []);

  // Logout user
  const logout = useCallback(async () => {
    setError(null);
    const result = await logoutUser();
    if (result.error) {
      setError(result.error);
    } else {
      track("logout");
    }
    return result;
  }, []);

  // Reset password
  const forgotPassword = useCallback(async email => {
    setError(null);
    const result = await resetPassword(email);
    if (result.error) {
      setError(result.error);
    }
    return result;
  }, []);

  // Update profile
  const updateProfile = useCallback(async profileData => {
    setError(null);
    const result = await updateUserProfile(profileData);
    if (result.error) {
      setError(result.error);
    } else if (userRef.current) {
      // Refresh user data
      const { data } = await getUserData(userRef.current.uid);
      setUserData(data);
    }
    return result;
  }, []);

  // Change password
  const updatePassword = useCallback(async (currentPassword, newPassword) => {
    setError(null);
    const result = await changePassword(currentPassword, newPassword);
    if (result.error) {
      setError(result.error);
    }
    return result;
  }, []);

  // Delete account (request deletion and sign out)
  const removeAccount = useCallback(async (password, reason) => {
    setError(null);
    const result = await deleteAccount(password, reason);
    if (result.error) {
      setError(result.error);
    } else if (result.success) {
      // Sign out after successful deletion request
      await logoutUser();
    }
    return result;
  }, []);

  // Update user data in Firestore
  const updateData = useCallback(async data => {
    setError(null);
    const currentUser = userRef.current;
    if (!currentUser) {
      setError("No user logged in");
      return { success: false, error: "No user logged in" };
    }
    const result = await updateUserData(currentUser.uid, data);
    if (result.error) {
      setError(result.error);
    } else {
      // Refresh user data
      const { data: newData } = await getUserData(currentUser.uid);
      setUserData(newData);
    }
    return result;
  }, []);

  // Resend verification email
  const resendVerification = useCallback(async () => {
    setError(null);
    const result = await resendVerificationEmail();
    if (result.error) {
      setError(result.error);
    }
    return result;
  }, []);

  // Google sign-in
  const googleSignIn = useCallback(async () => {
    setError(null);
    const result = await signInWithGoogle();
    if (result.error) {
      setError(result.error);
    } else {
      track("login", { method: "google" });
    }
    return result;
  }, []);

  // Reload user to refresh emailVerified status
  const reloadUser = useCallback(async () => {
    const result = await reloadCurrentUser();
    // Never surface an account that still owes its two-step code
    if (result.success && result.user && userRef.current) {
      const u = result.user;
      // Create a plain object with user properties to trigger React state update
      setUser({
        uid: u.uid,
        email: u.email,
        emailVerified: u.emailVerified,
        displayName: u.displayName,
        photoURL: u.photoURL,
        providerData: u.providerData,
        metadata: u.metadata,
        getIdToken: u.getIdToken.bind(u),
      });
    }
    return result;
  }, []);

  // Load the account once the emailed code is accepted and the token refreshed
  const completeTwoFactor = useCallback(async () => {
    const current = getCurrentUser();
    if (current) await handleAuthUserRef.current?.(current);
  }, []);

  // Clear error
  const clearError = useCallback(() => setError(null), []);

  const value = useMemo(
    () => ({
      // State
      user,
      userData,
      loading,
      error,
      isAuthenticated: !!user,
      isEmailVerified: user?.emailVerified ?? false,

      // Actions
      register,
      login,
      logout,
      googleSignIn,
      forgotPassword,
      updateProfile,
      updatePassword,
      removeAccount,
      updateData,
      resendVerificationEmail: resendVerification,
      reloadUser,
      twoFactorUser,
      completeTwoFactor,
      clearError,
    }),
    [
      user,
      userData,
      loading,
      error,
      register,
      login,
      logout,
      googleSignIn,
      forgotPassword,
      updateProfile,
      updatePassword,
      removeAccount,
      updateData,
      resendVerification,
      reloadUser,
      twoFactorUser,
      completeTwoFactor,
      clearError,
    ]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
};

export default AuthContext;
