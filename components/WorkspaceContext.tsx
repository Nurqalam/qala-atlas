'use client';
import { createContext, useContext, useMemo, type ReactNode } from 'react';
import { createWorkspaceTransport, type WorkspaceContextSelection } from '@/lib/workspace-context';

type Context = WorkspaceContextSelection & { onDenied?: (message: string) => void };
const SelectionContext = createContext<Context>({});
export function WorkspaceContextProvider({ selection, children, onDenied }: { selection: WorkspaceContextSelection; children: ReactNode; onDenied?: (message: string) => void }) {
  return <SelectionContext.Provider value={{...selection,onDenied}}>{children}</SelectionContext.Provider>;
}

/** Each callback closes over one rendered workspace + representation pair. */
export function useWorkspaceTransport() {
  const { workspaceId, membershipId, onDenied } = useContext(SelectionContext);
  return useMemo(() => createWorkspaceTransport({ workspaceId, membershipId }, fetch, onDenied), [workspaceId, membershipId, onDenied]);
}
