import * as crypto from 'crypto';
import { loadEnv } from '../../config/env.config';

export interface EnrollmentInvitePayload {
  v: 1;
  jti?: string;
  orgId: string;
  factoryId: string;
  orgCode: string;
  factoryCode: string;
  factoryName?: string;
  employeeId: string;
  email: string;
  exp: number;
}

const DEFAULT_INVITE_TTL_SECONDS = 14 * 24 * 60 * 60;

function getInviteSecret(): string {
  const configured = process.env.ENROLLMENT_INVITE_SECRET || process.env.SUPABASE_SERVICE_ROLE_KEY || '';
  if (configured) return configured;
  if (process.env.NODE_ENV === 'test') return 'stitchflow-test-invite-secret';
  return '';
}

export function signEnrollmentInvite(
  input: Omit<EnrollmentInvitePayload, 'v' | 'exp'>,
  ttlSeconds = DEFAULT_INVITE_TTL_SECONDS,
): string | null {
  const secret = getInviteSecret();
  if (!secret) return null;

  const payload: EnrollmentInvitePayload = {
    v: 1,
    jti: input.jti || crypto.randomUUID(),
    orgId: input.orgId,
    factoryId: input.factoryId,
    orgCode: input.orgCode.trim().toUpperCase(),
    factoryCode: input.factoryCode.trim().toUpperCase(),
    ...(input.factoryName ? { factoryName: input.factoryName } : {}),
    employeeId: input.employeeId.trim().toUpperCase(),
    email: input.email.trim().toLowerCase(),
    exp: Math.floor(Date.now() / 1000) + ttlSeconds,
  };

  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const signature = crypto.createHmac('sha256', secret).update(encoded).digest('base64url');
  return `${encoded}.${signature}`;
}

export function verifyEnrollmentInvite(token: string): EnrollmentInvitePayload | null {
  const secret = getInviteSecret();
  if (!secret || !token) return null;

  const parts = token.trim().split('.');
  if (parts.length !== 2) return null;
  const [encoded, providedSig] = parts;
  if (!encoded || !providedSig) return null;

  const expectedSig = crypto.createHmac('sha256', secret).update(encoded).digest('base64url');
  const providedBuf = Buffer.from(providedSig, 'utf8');
  const expectedBuf = Buffer.from(expectedSig, 'utf8');
  if (providedBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(providedBuf, expectedBuf)) {
    return null;
  }

  try {
    const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as EnrollmentInvitePayload;
    if (
      parsed.v !== 1 ||
      !parsed.orgId ||
      !parsed.factoryId ||
      !parsed.employeeId ||
      !parsed.email ||
      !Number.isInteger(parsed.exp) ||
      parsed.exp < Math.floor(Date.now() / 1000)
    ) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function buildEnrollmentInviteUrl(token: string | null): string | null {
  if (!token) return null;
  const baseUrl = loadEnv().enrollmentInviteBaseUrl;
  const sep = baseUrl.includes('?') ? '&' : '?';
  return `${baseUrl}${sep}invite=${encodeURIComponent(token)}`;
}
