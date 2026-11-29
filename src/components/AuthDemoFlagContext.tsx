"use client";

import { createContext, useContext } from "react";

interface AuthFlags {
  demoEnabled: boolean;
  localAuthEnabled: boolean;
}

const AuthDemoFlagContext = createContext<AuthFlags>({
  demoEnabled: false,
  localAuthEnabled: false,
});

export function AuthDemoFlagProvider({
  demoEnabled,
  localAuthEnabled = false,
  children,
}: {
  demoEnabled: boolean;
  localAuthEnabled?: boolean;
  children: React.ReactNode;
}) {
  return (
    <AuthDemoFlagContext.Provider value={{ demoEnabled, localAuthEnabled }}>
      {children}
    </AuthDemoFlagContext.Provider>
  );
}

export function useDemoEnabled(): boolean {
  return useContext(AuthDemoFlagContext).demoEnabled;
}

export function useLocalAuthEnabled(): boolean {
  return useContext(AuthDemoFlagContext).localAuthEnabled;
}
