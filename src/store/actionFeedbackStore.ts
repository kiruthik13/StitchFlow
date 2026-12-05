import { create } from 'zustand';
import { ProcessShareRecord, ProcessShareRow } from '../utils/processShareService';

export type FeedbackTone = 'success' | 'error' | 'warning' | 'info';

export interface ConfirmActionOptions {
  title: string;
  message: string;
  details?: ProcessShareRow[];
  confirmLabel?: string;
  cancelLabel?: string;
  variant?: 'default' | 'danger';
  onConfirm: () => void | Promise<void>;
}

export interface ActionFeedbackOptions {
  tone: FeedbackTone;
  title: string;
  message: string;
  details?: ProcessShareRow[];
  shareRecord?: ProcessShareRecord;
  primaryLabel?: string;
  secondaryAction?: {
    label: string;
    onPress: () => void;
  };
  onClose?: () => void;
}

interface ActionFeedbackState {
  confirm: ConfirmActionOptions | null;
  feedback: ActionFeedbackOptions | null;
  sharePicker: ProcessShareRecord | null;
  setConfirm: (opts: ConfirmActionOptions | null) => void;
  setFeedback: (opts: ActionFeedbackOptions | null) => void;
  setSharePicker: (record: ProcessShareRecord | null) => void;
}

export const useActionFeedbackStore = create<ActionFeedbackState>((set) => ({
  confirm: null,
  feedback: null,
  sharePicker: null,
  setConfirm: (confirm) => set({ confirm }),
  setFeedback: (feedback) => set({ feedback }),
  setSharePicker: (sharePicker) => set({ sharePicker }),
}));

export function showConfirmSheet(opts: ConfirmActionOptions): void {
  useActionFeedbackStore.getState().setConfirm(opts);
}

export function showActionFeedback(opts: ActionFeedbackOptions): void {
  useActionFeedbackStore.getState().setFeedback(opts);
}

export function showSuccessWithShare(
  opts: Omit<ActionFeedbackOptions, 'tone'>,
): void {
  useActionFeedbackStore.getState().setFeedback({
    ...opts,
    tone: 'success',
  });
}

export function showShareFormatPicker(record: ProcessShareRecord): void {
  useActionFeedbackStore.getState().setSharePicker(record);
}
