import { normalizeNativeIntentPath } from '../src/services/auth/deepLinkHandler';

export function redirectSystemPath({ path }: { path: string; initial: boolean }): string {
  return normalizeNativeIntentPath(path);
}
