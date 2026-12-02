const { createClient } = require('@supabase/supabase-js');

const SUPABASE_URL = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || '';
const SUPABASE_KEY =
  process.env.SUPABASE_SERVICE_ROLE_KEY ||
  process.env.SUPABASE_SECRET_KEY ||
  process.env.SUPABASE_ANON_KEY ||
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ||
  process.env.SUPABASE_PUBLISHABLE_KEY ||
  '';

let supabaseClient = null;

function isSupabaseConfigured() {
  return Boolean(
    SUPABASE_URL &&
    SUPABASE_KEY &&
    SUPABASE_URL.startsWith('http') &&
    !SUPABASE_URL.includes('your-project-id') &&
    !SUPABASE_KEY.includes('your-supabase') &&
    !SUPABASE_KEY.includes('your_supabase')
  );
}

if (isSupabaseConfigured()) {
  try {
    supabaseClient = createClient(SUPABASE_URL, SUPABASE_KEY, {
      auth: {
        persistSession: false,
        autoRefreshToken: false,
      },
    });
  } catch (error) {
    console.warn('⚠️ Could not initialize Supabase client:', error.message);
  }
}

function getSupabase() {
  return supabaseClient;
}

function getSupabaseConfigInfo() {
  return {
    configured: isSupabaseConfigured(),
    url: SUPABASE_URL,
    hasServiceRole: Boolean(process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SECRET_KEY)
  };
}

module.exports = {
  isSupabaseConfigured,
  getSupabase,
  getSupabaseConfigInfo,
  supabase: supabaseClient
};
