import AsyncStorage from '@react-native-async-storage/async-storage';
import { create } from 'zustand';

const STORAGE_KEY = 'stitchflow_scan_history_v1';
const MAX_HISTORY_ENTRIES = 100;

export type ScanHistoryStatus = 'resolved' | 'unregistered' | 'error' | 'demo';

export interface ScanHistoryEntry {
  id: string;
  userId?: string;
  barcode: string;
  symbology: string;
  inputSource: string;
  status: ScanHistoryStatus;
  entityType?: string;
  jobCode?: string;
  summary?: string;
  scannedAt: string;
}

interface ScanHistoryState {
  entries: ScanHistoryEntry[];
  initialized: boolean;
  initialize: () => Promise<void>;
  addEntry: (entry: Omit<ScanHistoryEntry, 'id' | 'scannedAt'> & { scannedAt?: string }) => void;
  removeEntries: (ids: string[]) => void;
  clearForUser: (userId?: string) => void;
}

function persistEntries(entries: ScanHistoryEntry[]) {
  void AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(entries)).catch(() => {});
}

export const useScanHistoryStore = create<ScanHistoryState>((set, get) => ({
  entries: [],
  initialized: false,

  initialize: async () => {
    if (get().initialized) return;
    try {
      const raw = await AsyncStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          set({ entries: parsed.slice(0, MAX_HISTORY_ENTRIES), initialized: true });
          return;
        }
      }
    } catch {
      // Ignore corrupt cache and start clean
    }
    set({ initialized: true });
  },

  addEntry: (input) => {
    const newEntry: ScanHistoryEntry = {
      ...input,
      id: `scan-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      scannedAt: input.scannedAt ?? new Date().toISOString(),
    };
    set((state) => {
      const next = [newEntry, ...state.entries].slice(0, MAX_HISTORY_ENTRIES);
      persistEntries(next);
      return { entries: next };
    });
  },

  removeEntries: (ids) => {
    if (!ids.length) return;
    const idSet = new Set(ids);
    set((state) => {
      const next = state.entries.filter((e) => !idSet.has(e.id));
      persistEntries(next);
      return { entries: next };
    });
  },

  clearForUser: (userId) => {
    set((state) => {
      const next = userId
        ? state.entries.filter((e) => e.userId && e.userId !== userId)
        : [];
      persistEntries(next);
      return { entries: next };
    });
  },
}));
