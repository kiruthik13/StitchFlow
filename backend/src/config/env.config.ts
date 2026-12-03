export interface AppEnv {
  port: number;
  nodeEnv: string;
  supabaseUrl: string;
  supabaseAnonKey: string;
  supabaseServiceRoleKey: string;
  databaseUrl: string;
  redisUrl: string;
  corsOrigins: string[];
  emailRedirectUrl: string;
  passwordResetRedirectUrl: string;
}

export function loadEnv(): AppEnv {
  return {
    port: parseInt(process.env.PORT || '3000', 10),
    nodeEnv: process.env.NODE_ENV || 'development',
    supabaseUrl: process.env.SUPABASE_URL || '',
    supabaseAnonKey: process.env.SUPABASE_ANON_KEY || '',
    supabaseServiceRoleKey: process.env.SUPABASE_SERVICE_ROLE_KEY || '',
    databaseUrl: process.env.DATABASE_URL || '',
    redisUrl: process.env.REDIS_URL || 'redis://localhost:6379',
    corsOrigins: (process.env.CORS_ORIGINS || 'http://localhost:8081')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
    emailRedirectUrl: (process.env.EMAIL_REDIRECT_URL || 'stitchflow://login').trim(),
    passwordResetRedirectUrl: (
      process.env.PASSWORD_RESET_REDIRECT_URL ||
      process.env.EMAIL_REDIRECT_URL ||
      'stitchflow://login'
    ).trim(),
  };
}
