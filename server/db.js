const fs = require('fs');
const path = require('path');
const { Pool } = require('pg');
const { getSupabase, isSupabaseConfigured, getSupabaseConfigInfo } = require('./supabase');

const isVercel = Boolean(process.env.VERCEL);
const DATA_DIR = isVercel ? '/tmp' : path.join(__dirname, 'data');
const DB_FILE = path.join(DATA_DIR, 'db.json');

try {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
} catch {
  // Directory might be read-only or already exist
}

if (isVercel) {
  try {
    const packagedDb = path.join(__dirname, 'data', 'db.json');
    if (!fs.existsSync(DB_FILE) && fs.existsSync(packagedDb)) {
      fs.copyFileSync(packagedDb, DB_FILE);
    }
  } catch (e) {
    console.warn('Could not copy packaged db to /tmp:', e.message);
  }
}

function getInitialData() {
  return {
    users: [],
    projects: [],
    meetings: [],
    payments: [],
    installments: [],
    contacts: []
  };
}

function readLocalDb() {
  try {
    if (!fs.existsSync(DB_FILE)) {
      const initial = getInitialData();
      fs.writeFileSync(DB_FILE, JSON.stringify(initial, null, 2), 'utf-8');
      return initial;
    }
    const content = fs.readFileSync(DB_FILE, 'utf-8');
    if (!content.trim()) {
      const initial = getInitialData();
      fs.writeFileSync(DB_FILE, JSON.stringify(initial, null, 2), 'utf-8');
      return initial;
    }
    const parsed = JSON.parse(content);
    return {
      users: Array.isArray(parsed.users) ? parsed.users : [],
      projects: Array.isArray(parsed.projects) ? parsed.projects : [],
      meetings: Array.isArray(parsed.meetings) ? parsed.meetings : [],
      payments: Array.isArray(parsed.payments) ? parsed.payments : [],
      installments: Array.isArray(parsed.installments) ? parsed.installments : [],
      contacts: Array.isArray(parsed.contacts) ? parsed.contacts : [],
    };
  } catch (err) {
    console.error('Error reading local database file, recovering:', err);
    const initial = getInitialData();
    try {
      fs.writeFileSync(DB_FILE, JSON.stringify(initial, null, 2), 'utf-8');
    } catch {
      // Ignore write failure on read-only paths
    }
    return initial;
  }
}

function writeLocalDb(data) {
  try {
    const tempFile = `${DB_FILE}.tmp`;
    fs.writeFileSync(tempFile, JSON.stringify(data, null, 2), 'utf-8');
    fs.renameSync(tempFile, DB_FILE);
  } catch (err) {
    console.error('Error writing local database file:', err);
    throw err;
  }
}

if (!fs.existsSync(DB_FILE)) {
  try {
    writeLocalDb(getInitialData());
  } catch {
    // Ignore on read-only filesystem
  }
}

// --- PostgreSQL Pool Setup ---
function getPostgresConnectionStrings() {
  const candidates = [
    process.env.POSTGRES_URL_NON_POOLING,
    process.env.POSTGRES_URL,
    process.env.POSTGRES_PRISMA_URL,
    process.env.DATABASE_URL
  ].filter(Boolean);

  const unique = [];
  for (const url of candidates) {
    if (
      !url.includes('your-project') &&
      (url.startsWith('postgres://') || url.startsWith('postgresql://')) &&
      !unique.includes(url)
    ) {
      unique.push(url);
    }
  }
  return unique;
}

let pgPool = null;
let pgActiveUrl = '';
let pgSchemaInitialized = false;

function isPostgresConfigured() {
  return getPostgresConnectionStrings().length > 0;
}

function buildPgConfig(rawUrl) {
  try {
    const parsed = new URL(rawUrl);
    parsed.searchParams.delete('sslmode');
    return {
      connectionString: parsed.toString(),
      ssl: { rejectUnauthorized: false },
      max: 5,
      connectionTimeoutMillis: 6000,
      idleTimeoutMillis: 15000,
    };
  } catch {
    return {
      connectionString: rawUrl,
      ssl: { rejectUnauthorized: false },
      max: 5,
      connectionTimeoutMillis: 6000,
      idleTimeoutMillis: 15000,
    };
  }
}

function getPgPool() {
  return pgPool;
}

const SCHEMA_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS public.users (
    id TEXT PRIMARY KEY,
    name VARCHAR(255) NOT NULL,
    email VARCHAR(255) UNIQUE NOT NULL,
    phone VARCHAR(50),
    company VARCHAR(255),
    password_hash TEXT NOT NULL,
    role VARCHAR(50) DEFAULT 'client',
    approved BOOLEAN DEFAULT FALSE,
    approved_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ DEFAULT NOW(),
    updated_at TIMESTAMPTZ DEFAULT NOW()
  )`,
  `CREATE TABLE IF NOT EXISTS public.projects (
    id TEXT PRIMARY KEY,
    client_id TEXT NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
    name VARCHAR(255) NOT NULL,
    description TEXT,
    status VARCHAR(50) DEFAULT 'In Progress',
    progress INTEGER DEFAULT 0,
    milestones JSONB DEFAULT '[]'::jsonb,
    last_updated TIMESTAMPTZ DEFAULT NOW(),
    created_at TIMESTAMPTZ DEFAULT NOW()
  )`,
  `CREATE TABLE IF NOT EXISTS public.meetings (
    id TEXT PRIMARY KEY,
    client_id TEXT NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
    title VARCHAR(255) NOT NULL,
    date TEXT NOT NULL,
    time VARCHAR(50) NOT NULL,
    meeting_link TEXT NOT NULL,
    notes TEXT,
    status VARCHAR(50) DEFAULT 'Scheduled',
    created_at TIMESTAMPTZ DEFAULT NOW()
  )`,
  `CREATE TABLE IF NOT EXISTS public.payments (
    id TEXT PRIMARY KEY,
    client_id TEXT NOT NULL UNIQUE REFERENCES public.users(id) ON DELETE CASCADE,
    project_id TEXT,
    total_amount NUMERIC(12, 2) NOT NULL DEFAULT 0.00,
    amount_paid NUMERIC(12, 2) NOT NULL DEFAULT 0.00,
    balance NUMERIC(12, 2) NOT NULL DEFAULT 0.00,
    emi_enabled BOOLEAN DEFAULT FALSE,
    show_to_client BOOLEAN DEFAULT FALSE,
    history JSONB DEFAULT '[]'::jsonb,
    created_at TIMESTAMPTZ DEFAULT NOW(),
    updated_at TIMESTAMPTZ DEFAULT NOW()
  )`,
  `CREATE TABLE IF NOT EXISTS public.installments (
    id TEXT PRIMARY KEY,
    payment_id TEXT,
    client_id TEXT NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
    installment_number INTEGER NOT NULL,
    amount NUMERIC(12, 2) NOT NULL,
    due_date TEXT NOT NULL,
    paid_date TEXT,
    status VARCHAR(50) DEFAULT 'Pending',
    created_at TIMESTAMPTZ DEFAULT NOW()
  )`,
  `CREATE TABLE IF NOT EXISTS public.contacts (
    id TEXT PRIMARY KEY,
    name VARCHAR(255) NOT NULL,
    email VARCHAR(255) NOT NULL,
    phone VARCHAR(50),
    message TEXT NOT NULL,
    status VARCHAR(50) DEFAULT 'New',
    created_at TIMESTAMPTZ DEFAULT NOW()
  )`,
  `ALTER TABLE public.users ADD COLUMN IF NOT EXISTS approved BOOLEAN DEFAULT FALSE`,
  `ALTER TABLE public.users ADD COLUMN IF NOT EXISTS approved_at TIMESTAMPTZ`,
  `ALTER TABLE public.payments ADD COLUMN IF NOT EXISTS project_id TEXT`,
  `ALTER TABLE public.payments ADD COLUMN IF NOT EXISTS show_to_client BOOLEAN DEFAULT FALSE`,
  `ALTER TABLE public.payments ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ DEFAULT NOW()`,
  `ALTER TABLE public.installments ADD COLUMN IF NOT EXISTS payment_id TEXT`,
  `ALTER TABLE public.contacts ADD COLUMN IF NOT EXISTS status VARCHAR(50) DEFAULT 'New'`,
];

async function ensurePostgresSchema(pool) {
  if (pgSchemaInitialized) return;
  for (const sql of SCHEMA_STATEMENTS) {
    await pool.query(sql);
  }
  pgSchemaInitialized = true;
}

// --- Active Engine Detection (cached briefly to avoid latency on every call) ---
let cachedEngine = null;
let cachedAt = 0;
const ENGINE_CACHE_TTL_MS = 20000;

async function resolveEngine(forceRefresh = false) {
  const now = Date.now();
  if (!forceRefresh && cachedEngine && now - cachedAt < ENGINE_CACHE_TTL_MS) {
    return cachedEngine;
  }

  let supabaseError = null;
  let postgresError = null;

  // 1. Try Supabase REST API
  if (isSupabaseConfigured()) {
    const supabase = getSupabase();
    if (supabase) {
      const t0 = Date.now();
      try {
        const { error } = await supabase.from('users').select('id', { count: 'exact', head: true });
        const latency = Date.now() - t0;
        if (!error) {
          let schemaWarning = null;
          const { error: colErr } = await supabase.from('users').select('id, approved').limit(1);
          if (colErr && colErr.message && colErr.message.includes('approved')) {
            let migrated = false;
            const pgUrls = getPostgresConnectionStrings();
            for (const candidateUrl of pgUrls) {
              let tempPool = new Pool(buildPgConfig(candidateUrl));
              tempPool.on('error', () => {});
              try {
                await ensurePostgresSchema(tempPool);
                migrated = true;
                await tempPool.end().catch(() => {});
                break;
              } catch {
                await tempPool.end().catch(() => {});
              }
            }
            if (!migrated) {
              schemaWarning = 'Schema update needed: run supabase-schema.sql in Supabase SQL Editor to add approval & payment visibility columns.';
            }
          }
          cachedEngine = {
            mode: 'supabase',
            provider: 'Supabase Cloud Postgres (REST)',
            host: getSupabaseConfigInfo().url,
            latency: `${latency}ms`,
            error: null,
            schemaWarning
          };
          cachedAt = now;
          return cachedEngine;
        }
        supabaseError = error.message || 'Supabase query error';
      } catch (err) {
        const causeCode = err?.cause?.code ? ` (${err.cause.code})` : '';
        supabaseError = `${err.message || 'Supabase fetch failed'}${causeCode}`;
      }
    }
  }

  // 2. Try Direct PostgreSQL Connection across all candidate URLs
  const pgUrls = getPostgresConnectionStrings();
  if (pgUrls.length > 0) {
    const pgErrors = [];
    for (const candidateUrl of pgUrls) {
      const t0 = Date.now();
      let tempPool = pgPool && pgActiveUrl === candidateUrl ? pgPool : new Pool(buildPgConfig(candidateUrl));
      tempPool.on('error', () => {});
      try {
        await tempPool.query('SELECT 1');
        await ensurePostgresSchema(tempPool);
        const latency = Date.now() - t0;
        pgPool = tempPool;
        pgActiveUrl = candidateUrl;
        let maskedHost = 'PostgreSQL Cloud';
        try {
          const parsedUrl = new URL(candidateUrl);
          maskedHost = parsedUrl.hostname;
        } catch {
          // keep default
        }
        cachedEngine = {
          mode: 'postgres',
          provider: 'PostgreSQL Cloud Database',
          host: maskedHost,
          latency: `${latency}ms`,
          error: null,
          supabaseError
        };
        cachedAt = now;
        return cachedEngine;
      } catch (err) {
        pgErrors.push(err.message || 'PostgreSQL connection failed');
        if (tempPool !== pgPool) {
          tempPool.end().catch(() => {});
        }
      }
    }
    postgresError = pgErrors[0] || 'PostgreSQL connection failed';
  }

  // 3. Fallback to Local JSON Store
  cachedEngine = {
    mode: 'local',
    provider: isVercel ? 'Vercel Temporary Storage (/tmp/db.json)' : 'Local JSON File Store (db.json)',
    host: isVercel ? 'Ephemeral Serverless FS' : DB_FILE,
    latency: '0ms',
    supabaseError,
    postgresError
  };
  cachedAt = now;
  return cachedEngine;
}

// --- Row Mappers ---
function mapUserFromSql(row) {
  if (!row) return null;
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    phone: row.phone || '',
    company: row.company || '',
    password: row.password_hash,
    role: row.role || 'client',
    approved: row.approved === true,
    approvedAt: row.approved_at || null,
    createdAt: row.created_at || new Date().toISOString()
  };
}

function mapProjectFromSql(row) {
  if (!row) return null;
  return {
    id: row.id,
    clientId: row.client_id,
    name: row.name,
    description: row.description || '',
    status: row.status || 'Planning',
    progress: Number(row.progress || 0),
    milestones: Array.isArray(row.milestones) ? row.milestones : [],
    lastUpdated: row.last_updated || row.created_at || new Date().toISOString()
  };
}

function mapMeetingFromSql(row) {
  if (!row) return null;
  return {
    id: row.id,
    clientId: row.client_id,
    title: row.title,
    date: typeof row.date === 'string' ? row.date.split('T')[0] : String(row.date || ''),
    time: row.time,
    meetingLink: row.meeting_link,
    notes: row.notes || '',
    status: row.status || 'Scheduled',
    createdAt: row.created_at || new Date().toISOString()
  };
}

function mapPaymentFromSql(row) {
  if (!row) return null;
  return {
    id: row.id,
    clientId: row.client_id,
    projectId: row.project_id || null,
    totalAmount: Number(row.total_amount || 0),
    amountPaid: Number(row.amount_paid || 0),
    balance: Number(row.balance || 0),
    emiEnabled: Boolean(row.emi_enabled),
    showToClient: Boolean(row.show_to_client),
    history: Array.isArray(row.history) ? row.history : [],
    createdAt: row.created_at || row.updated_at || new Date().toISOString()
  };
}

function mapInstallmentFromSql(row) {
  if (!row) return null;
  return {
    id: row.id,
    paymentId: row.payment_id || null,
    clientId: row.client_id,
    installmentNumber: Number(row.installment_number),
    amount: Number(row.amount),
    dueDate: typeof row.due_date === 'string' ? row.due_date.split('T')[0] : String(row.due_date || ''),
    paidDate: row.paid_date ? (typeof row.paid_date === 'string' ? row.paid_date.split('T')[0] : String(row.paid_date)) : null,
    status: row.status || 'Pending'
  };
}

function mapContactFromSql(row) {
  if (!row) return null;
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    phone: row.phone || '',
    message: row.message,
    status: row.status || 'New',
    createdAt: row.created_at || new Date().toISOString()
  };
}

// --- Diagnostics Endpoint Helper ---
async function getDbDiagnostics() {
  const engine = await resolveEngine(true);
  const supaInfo = getSupabaseConfigInfo();

  const [users, projects, meetings, payments, installments, contacts] = await Promise.all([
    listUsers().catch(() => []),
    listProjects().catch(() => []),
    listMeetings().catch(() => []),
    listPayments().catch(() => []),
    listInstallments().catch(() => []),
    listContacts().catch(() => [])
  ]);

  const tableCounts = {
    users: users.filter(u => u.role === 'client').length,
    projects: projects.length,
    meetings: meetings.length,
    payments: payments.length,
    installments: installments.length,
    contacts: contacts.length
  };

  if (engine.mode === 'supabase') {
    return {
      success: true,
      connected: true,
      mode: 'supabase',
      provider: engine.provider,
      status: engine.schemaWarning ? 'Connected (Schema Update Needed)' : 'Connected & Healthy',
      host: engine.host,
      latency: engine.latency,
      tableCounts,
      message: engine.schemaWarning || 'Live cloud connection active with Supabase PostgreSQL database.',
      diagnostics: engine.schemaWarning || null
    };
  }

  if (engine.mode === 'postgres') {
    return {
      success: true,
      connected: true,
      mode: 'postgres',
      provider: engine.provider,
      status: 'Connected & Healthy',
      host: engine.host,
      latency: engine.latency,
      tableCounts,
      message: 'Live cloud connection active with PostgreSQL database (auto-migrated schema).',
      diagnostics: engine.supabaseError ? `Supabase REST notice: ${engine.supabaseError}` : null
    };
  }

  const reasons = [];
  if (supaInfo.configured && engine.supabaseError) {
    reasons.push(`Supabase (${supaInfo.url}): ${engine.supabaseError}`);
  } else if (!supaInfo.configured) {
    reasons.push('SUPABASE_URL is not configured.');
  }
  if (isPostgresConfigured() && engine.postgresError) {
    reasons.push(`PostgreSQL: ${engine.postgresError}`);
  }

  return {
    success: true,
    connected: false,
    mode: 'local',
    provider: engine.provider,
    status: supaInfo.configured || isPostgresConfigured() ? 'Cloud DB Unreachable (Fallback Active)' : 'Local Fallback Active',
    host: engine.host,
    latency: engine.latency,
    tableCounts,
    message: reasons.length > 0
      ? `${reasons.join(' | ')}. Currently using local storage fallback.`
      : 'No cloud database configured. Running on local storage fallback.',
    diagnostics: reasons.join(' | ') || null
  };
}

// --- USERS CRUD ---
async function listUsers() {
  const engine = await resolveEngine();
  if (engine.mode === 'supabase') {
    const { data, error } = await getSupabase().from('users').select('*').order('created_at', { ascending: false });
    if (error) throw error;
    return (data || []).map(mapUserFromSql);
  }
  if (engine.mode === 'postgres') {
    const { rows } = await getPgPool().query('SELECT * FROM public.users ORDER BY created_at DESC');
    return rows.map(mapUserFromSql);
  }
  return readLocalDb().users.map(u => ({ ...u, approved: u.approved === true }));
}

async function getUserById(id) {
  const engine = await resolveEngine();
  if (engine.mode === 'supabase') {
    const { data, error } = await getSupabase().from('users').select('*').eq('id', id).maybeSingle();
    if (error) throw error;
    return mapUserFromSql(data);
  }
  if (engine.mode === 'postgres') {
    const { rows } = await getPgPool().query('SELECT * FROM public.users WHERE id = $1 LIMIT 1', [id]);
    return mapUserFromSql(rows[0]);
  }
  const user = readLocalDb().users.find(u => u.id === id);
  return user ? { ...user, approved: user.approved === true } : null;
}

async function getUserByEmail(email) {
  const normalized = email.trim().toLowerCase();
  const engine = await resolveEngine();
  if (engine.mode === 'supabase') {
    const { data, error } = await getSupabase().from('users').select('*').ilike('email', normalized).maybeSingle();
    if (error) throw error;
    return mapUserFromSql(data);
  }
  if (engine.mode === 'postgres') {
    const { rows } = await getPgPool().query('SELECT * FROM public.users WHERE LOWER(email) = LOWER($1) LIMIT 1', [normalized]);
    return mapUserFromSql(rows[0]);
  }
  const user = readLocalDb().users.find(u => u.email.toLowerCase() === normalized);
  return user ? { ...user, approved: user.approved === true } : null;
}

async function insertUser(user) {
  const record = {
    ...user,
    approved: Boolean(user.approved),
    approvedAt: user.approvedAt || null,
    createdAt: user.createdAt || new Date().toISOString()
  };

  const engine = await resolveEngine();
  if (engine.mode === 'supabase') {
    const payload = {
      id: record.id,
      name: record.name,
      email: record.email,
      phone: record.phone,
      company: record.company,
      password_hash: record.password,
      role: record.role || 'client',
      approved: record.approved,
      approved_at: record.approvedAt,
      created_at: record.createdAt
    };
    let { data, error } = await getSupabase().from('users').insert(payload).select().single();
    if (error && error.message && error.message.includes('approved')) {
      delete payload.approved;
      delete payload.approved_at;
      const retry = await getSupabase().from('users').insert(payload).select().single();
      data = retry.data;
      error = retry.error;
    }
    if (error) throw error;
    return mapUserFromSql(data);
  }
  if (engine.mode === 'postgres') {
    const { rows } = await getPgPool().query(
      `INSERT INTO public.users (id, name, email, phone, company, password_hash, role, approved, approved_at, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
       RETURNING *`,
      [record.id, record.name, record.email, record.phone, record.company, record.password, record.role || 'client', record.approved, record.approvedAt, record.createdAt]
    );
    return mapUserFromSql(rows[0]);
  }
  const db = readLocalDb();
  db.users.push(record);
  writeLocalDb(db);
  return record;
}

async function updateUserById(id, patch) {
  const engine = await resolveEngine();
  if (engine.mode === 'supabase') {
    const sqlPatch = { updated_at: new Date().toISOString() };
    if (patch.name !== undefined) sqlPatch.name = patch.name;
    if (patch.email !== undefined) sqlPatch.email = patch.email;
    if (patch.phone !== undefined) sqlPatch.phone = patch.phone;
    if (patch.company !== undefined) sqlPatch.company = patch.company;
    if (patch.password !== undefined) sqlPatch.password_hash = patch.password;
    if (patch.approved !== undefined) sqlPatch.approved = Boolean(patch.approved);
    if (patch.approvedAt !== undefined) sqlPatch.approved_at = patch.approvedAt;

    let { data, error } = await getSupabase().from('users').update(sqlPatch).eq('id', id).select().maybeSingle();
    if (error && error.message && error.message.includes('approved')) {
      delete sqlPatch.approved;
      delete sqlPatch.approved_at;
      const retry = await getSupabase().from('users').update(sqlPatch).eq('id', id).select().maybeSingle();
      data = retry.data;
      error = retry.error;
    }
    if (error) throw error;
    return mapUserFromSql(data);
  }
  if (engine.mode === 'postgres') {
    const existing = await getUserById(id);
    if (!existing) return null;
    const merged = { ...existing, ...patch };
    const { rows } = await getPgPool().query(
      `UPDATE public.users
       SET name = $2, email = $3, phone = $4, company = $5, password_hash = $6, approved = $7, approved_at = $8, updated_at = NOW()
       WHERE id = $1
       RETURNING *`,
      [id, merged.name, merged.email, merged.phone, merged.company, merged.password, Boolean(merged.approved), merged.approvedAt]
    );
    return mapUserFromSql(rows[0]);
  }
  const db = readLocalDb();
  const idx = db.users.findIndex(u => u.id === id);
  if (idx === -1) return null;
  db.users[idx] = { ...db.users[idx], ...patch };
  writeLocalDb(db);
  return { ...db.users[idx], approved: db.users[idx].approved === true };
}

async function deleteUserById(id) {
  const engine = await resolveEngine();
  if (engine.mode === 'supabase') {
    const { error } = await getSupabase().from('users').delete().eq('id', id);
    if (error) throw error;
    return true;
  }
  if (engine.mode === 'postgres') {
    await getPgPool().query('DELETE FROM public.users WHERE id = $1', [id]);
    return true;
  }
  const db = readLocalDb();
  db.users = db.users.filter(u => u.id !== id);
  db.projects = db.projects.filter(p => p.clientId !== id);
  db.meetings = db.meetings.filter(m => m.clientId !== id);
  db.payments = db.payments.filter(p => p.clientId !== id);
  db.installments = db.installments.filter(i => i.clientId !== id);
  writeLocalDb(db);
  return true;
}

// --- PROJECTS CRUD ---
async function listProjects() {
  const engine = await resolveEngine();
  if (engine.mode === 'supabase') {
    const { data, error } = await getSupabase().from('projects').select('*');
    if (error) throw error;
    return (data || []).map(mapProjectFromSql);
  }
  if (engine.mode === 'postgres') {
    const { rows } = await getPgPool().query('SELECT * FROM public.projects');
    return rows.map(mapProjectFromSql);
  }
  return readLocalDb().projects;
}

async function getProjectByClientId(clientId) {
  const engine = await resolveEngine();
  if (engine.mode === 'supabase') {
    const { data, error } = await getSupabase().from('projects').select('*').eq('client_id', clientId).maybeSingle();
    if (error) throw error;
    return mapProjectFromSql(data);
  }
  if (engine.mode === 'postgres') {
    const { rows } = await getPgPool().query('SELECT * FROM public.projects WHERE client_id = $1 LIMIT 1', [clientId]);
    return mapProjectFromSql(rows[0]);
  }
  return readLocalDb().projects.find(p => p.clientId === clientId) || null;
}

async function getProjectById(id) {
  const engine = await resolveEngine();
  if (engine.mode === 'supabase') {
    const { data, error } = await getSupabase().from('projects').select('*').eq('id', id).maybeSingle();
    if (error) throw error;
    return mapProjectFromSql(data);
  }
  if (engine.mode === 'postgres') {
    const { rows } = await getPgPool().query('SELECT * FROM public.projects WHERE id = $1 LIMIT 1', [id]);
    return mapProjectFromSql(rows[0]);
  }
  return readLocalDb().projects.find(p => p.id === id) || null;
}

async function upsertProject(project) {
  const record = {
    ...project,
    milestones: Array.isArray(project.milestones) ? project.milestones : [],
    lastUpdated: project.lastUpdated || new Date().toISOString()
  };

  const engine = await resolveEngine();
  if (engine.mode === 'supabase') {
    const { data, error } = await getSupabase()
      .from('projects')
      .upsert({
        id: record.id,
        client_id: record.clientId,
        name: record.name,
        description: record.description || '',
        status: record.status || 'In Progress',
        progress: Number(record.progress || 0),
        milestones: record.milestones,
        last_updated: record.lastUpdated
      })
      .select()
      .single();
    if (error) throw error;
    return mapProjectFromSql(data);
  }
  if (engine.mode === 'postgres') {
    const { rows } = await getPgPool().query(
      `INSERT INTO public.projects (id, client_id, name, description, status, progress, milestones, last_updated)
       VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8)
       ON CONFLICT (id) DO UPDATE SET
         name = EXCLUDED.name,
         description = EXCLUDED.description,
         status = EXCLUDED.status,
         progress = EXCLUDED.progress,
         milestones = EXCLUDED.milestones,
         last_updated = EXCLUDED.last_updated
       RETURNING *`,
      [record.id, record.clientId, record.name, record.description || '', record.status || 'In Progress', Number(record.progress || 0), JSON.stringify(record.milestones), record.lastUpdated]
    );
    return mapProjectFromSql(rows[0]);
  }
  const db = readLocalDb();
  const idx = db.projects.findIndex(p => p.id === record.id || p.clientId === record.clientId);
  if (idx !== -1) {
    db.projects[idx] = record;
  } else {
    db.projects.push(record);
  }
  writeLocalDb(db);
  return record;
}

async function updateProjectById(id, patch) {
  const existing = await getProjectById(id);
  if (!existing) return null;
  return upsertProject({
    ...existing,
    ...patch,
    id: existing.id,
    clientId: existing.clientId,
    lastUpdated: new Date().toISOString()
  });
}

// --- MEETINGS CRUD ---
async function listMeetings(clientId = null) {
  const engine = await resolveEngine();
  if (engine.mode === 'supabase') {
    let query = getSupabase().from('meetings').select('*');
    if (clientId) query = query.eq('client_id', clientId);
    const { data, error } = await query;
    if (error) throw error;
    return (data || []).map(mapMeetingFromSql);
  }
  if (engine.mode === 'postgres') {
    const sql = clientId
      ? 'SELECT * FROM public.meetings WHERE client_id = $1'
      : 'SELECT * FROM public.meetings';
    const params = clientId ? [clientId] : [];
    const { rows } = await getPgPool().query(sql, params);
    return rows.map(mapMeetingFromSql);
  }
  const all = readLocalDb().meetings;
  return clientId ? all.filter(m => m.clientId === clientId) : all;
}

async function getMeetingById(id) {
  const engine = await resolveEngine();
  if (engine.mode === 'supabase') {
    const { data, error } = await getSupabase().from('meetings').select('*').eq('id', id).maybeSingle();
    if (error) throw error;
    return mapMeetingFromSql(data);
  }
  if (engine.mode === 'postgres') {
    const { rows } = await getPgPool().query('SELECT * FROM public.meetings WHERE id = $1 LIMIT 1', [id]);
    return mapMeetingFromSql(rows[0]);
  }
  return readLocalDb().meetings.find(m => m.id === id) || null;
}

async function insertMeeting(meeting) {
  const record = { ...meeting, createdAt: meeting.createdAt || new Date().toISOString() };
  const engine = await resolveEngine();
  if (engine.mode === 'supabase') {
    const { data, error } = await getSupabase()
      .from('meetings')
      .insert({
        id: record.id,
        client_id: record.clientId,
        title: record.title,
        date: record.date,
        time: record.time,
        meeting_link: record.meetingLink,
        notes: record.notes || '',
        status: record.status || 'Scheduled',
        created_at: record.createdAt
      })
      .select()
      .single();
    if (error) throw error;
    return mapMeetingFromSql(data);
  }
  if (engine.mode === 'postgres') {
    const { rows } = await getPgPool().query(
      `INSERT INTO public.meetings (id, client_id, title, date, time, meeting_link, notes, status, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       RETURNING *`,
      [record.id, record.clientId, record.title, record.date, record.time, record.meetingLink, record.notes || '', record.status || 'Scheduled', record.createdAt]
    );
    return mapMeetingFromSql(rows[0]);
  }
  const db = readLocalDb();
  db.meetings.push(record);
  writeLocalDb(db);
  return record;
}

async function updateMeetingById(id, patch) {
  const existing = await getMeetingById(id);
  if (!existing) return null;
  const merged = { ...existing, ...patch, id };

  const engine = await resolveEngine();
  if (engine.mode === 'supabase') {
    const { data, error } = await getSupabase()
      .from('meetings')
      .update({
        client_id: merged.clientId,
        title: merged.title,
        date: merged.date,
        time: merged.time,
        meeting_link: merged.meetingLink,
        notes: merged.notes || '',
        status: merged.status || 'Scheduled'
      })
      .eq('id', id)
      .select()
      .maybeSingle();
    if (error) throw error;
    return mapMeetingFromSql(data);
  }
  if (engine.mode === 'postgres') {
    const { rows } = await getPgPool().query(
      `UPDATE public.meetings
       SET client_id = $2, title = $3, date = $4, time = $5, meeting_link = $6, notes = $7, status = $8
       WHERE id = $1
       RETURNING *`,
      [id, merged.clientId, merged.title, merged.date, merged.time, merged.meetingLink, merged.notes || '', merged.status || 'Scheduled']
    );
    return mapMeetingFromSql(rows[0]);
  }
  const db = readLocalDb();
  const idx = db.meetings.findIndex(m => m.id === id);
  if (idx === -1) return null;
  db.meetings[idx] = merged;
  writeLocalDb(db);
  return merged;
}

async function deleteMeetingById(id) {
  const engine = await resolveEngine();
  if (engine.mode === 'supabase') {
    const { error } = await getSupabase().from('meetings').delete().eq('id', id);
    if (error) throw error;
    return true;
  }
  if (engine.mode === 'postgres') {
    const res = await getPgPool().query('DELETE FROM public.meetings WHERE id = $1', [id]);
    return res.rowCount > 0;
  }
  const db = readLocalDb();
  const initialCount = db.meetings.length;
  db.meetings = db.meetings.filter(m => m.id !== id);
  if (db.meetings.length === initialCount) return false;
  writeLocalDb(db);
  return true;
}

// --- PAYMENTS CRUD ---
async function listPayments() {
  const engine = await resolveEngine();
  if (engine.mode === 'supabase') {
    const { data, error } = await getSupabase().from('payments').select('*');
    if (error) throw error;
    return (data || []).map(mapPaymentFromSql);
  }
  if (engine.mode === 'postgres') {
    const { rows } = await getPgPool().query('SELECT * FROM public.payments');
    return rows.map(mapPaymentFromSql);
  }
  return readLocalDb().payments;
}

async function getPaymentByClientId(clientId) {
  const engine = await resolveEngine();
  if (engine.mode === 'supabase') {
    const { data, error } = await getSupabase().from('payments').select('*').eq('client_id', clientId).maybeSingle();
    if (error) throw error;
    return mapPaymentFromSql(data);
  }
  if (engine.mode === 'postgres') {
    const { rows } = await getPgPool().query('SELECT * FROM public.payments WHERE client_id = $1 LIMIT 1', [clientId]);
    return mapPaymentFromSql(rows[0]);
  }
  return readLocalDb().payments.find(p => p.clientId === clientId) || null;
}

async function upsertPayment(payment) {
  const record = {
    ...payment,
    showToClient: Boolean(payment.showToClient),
    history: Array.isArray(payment.history) ? payment.history : []
  };

  const engine = await resolveEngine();
  if (engine.mode === 'supabase') {
    const payload = {
      id: record.id,
      client_id: record.clientId,
      project_id: record.projectId || null,
      total_amount: Number(record.totalAmount || 0),
      amount_paid: Number(record.amountPaid || 0),
      balance: Number(record.balance || 0),
      emi_enabled: Boolean(record.emiEnabled),
      show_to_client: Boolean(record.showToClient),
      history: record.history,
      updated_at: new Date().toISOString()
    };
    let { data, error } = await getSupabase().from('payments').upsert(payload, { onConflict: 'client_id' }).select().single();
    if (error && error.message && (error.message.includes('show_to_client') || error.message.includes('project_id'))) {
      delete payload.show_to_client;
      delete payload.project_id;
      const retry = await getSupabase().from('payments').upsert(payload, { onConflict: 'client_id' }).select().single();
      data = retry.data;
      error = retry.error;
    }
    if (error) throw error;
    return mapPaymentFromSql(data);
  }
  if (engine.mode === 'postgres') {
    const { rows } = await getPgPool().query(
      `INSERT INTO public.payments (id, client_id, project_id, total_amount, amount_paid, balance, emi_enabled, show_to_client, history, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, NOW())
       ON CONFLICT (client_id) DO UPDATE SET
         project_id = EXCLUDED.project_id,
         total_amount = EXCLUDED.total_amount,
         amount_paid = EXCLUDED.amount_paid,
         balance = EXCLUDED.balance,
         emi_enabled = EXCLUDED.emi_enabled,
         show_to_client = EXCLUDED.show_to_client,
         history = EXCLUDED.history,
         updated_at = NOW()
       RETURNING *`,
      [record.id, record.clientId, record.projectId || null, Number(record.totalAmount || 0), Number(record.amountPaid || 0), Number(record.balance || 0), Boolean(record.emiEnabled), Boolean(record.showToClient), JSON.stringify(record.history)]
    );
    return mapPaymentFromSql(rows[0]);
  }
  const db = readLocalDb();
  const idx = db.payments.findIndex(p => p.clientId === record.clientId);
  if (idx !== -1) {
    db.payments[idx] = record;
  } else {
    db.payments.push(record);
  }
  writeLocalDb(db);
  return record;
}

// --- INSTALLMENTS CRUD ---
async function listInstallments(clientId = null) {
  const engine = await resolveEngine();
  if (engine.mode === 'supabase') {
    let query = getSupabase().from('installments').select('*').order('installment_number', { ascending: true });
    if (clientId) query = query.eq('client_id', clientId);
    const { data, error } = await query;
    if (error) throw error;
    return (data || []).map(mapInstallmentFromSql);
  }
  if (engine.mode === 'postgres') {
    const sql = clientId
      ? 'SELECT * FROM public.installments WHERE client_id = $1 ORDER BY installment_number ASC'
      : 'SELECT * FROM public.installments ORDER BY installment_number ASC';
    const params = clientId ? [clientId] : [];
    const { rows } = await getPgPool().query(sql, params);
    return rows.map(mapInstallmentFromSql);
  }
  const all = readLocalDb().installments;
  const filtered = clientId ? all.filter(i => i.clientId === clientId) : all;
  return filtered.sort((a, b) => a.installmentNumber - b.installmentNumber);
}

async function getInstallmentById(id) {
  const engine = await resolveEngine();
  if (engine.mode === 'supabase') {
    const { data, error } = await getSupabase().from('installments').select('*').eq('id', id).maybeSingle();
    if (error) throw error;
    return mapInstallmentFromSql(data);
  }
  if (engine.mode === 'postgres') {
    const { rows } = await getPgPool().query('SELECT * FROM public.installments WHERE id = $1 LIMIT 1', [id]);
    return mapInstallmentFromSql(rows[0]);
  }
  return readLocalDb().installments.find(i => i.id === id) || null;
}

async function replaceClientInstallments(clientId, installments) {
  const engine = await resolveEngine();
  if (engine.mode === 'supabase') {
    await getSupabase().from('installments').delete().eq('client_id', clientId);
    if (installments.length === 0) return [];
    const payload = installments.map(i => ({
      id: i.id,
      payment_id: i.paymentId || null,
      client_id: i.clientId,
      installment_number: i.installmentNumber,
      amount: Number(i.amount),
      due_date: i.dueDate,
      paid_date: i.paidDate || null,
      status: i.status || 'Pending'
    }));
    let { data, error } = await getSupabase().from('installments').insert(payload).select();
    if (error && error.message && error.message.includes('payment_id')) {
      const fallbackPayload = payload.map(({ payment_id, ...rest }) => rest);
      const retry = await getSupabase().from('installments').insert(fallbackPayload).select();
      data = retry.data;
      error = retry.error;
    }
    if (error) throw error;
    return (data || []).map(mapInstallmentFromSql);
  }
  if (engine.mode === 'postgres') {
    const pool = getPgPool();
    await pool.query('DELETE FROM public.installments WHERE client_id = $1', [clientId]);
    const inserted = [];
    for (const i of installments) {
      const { rows } = await pool.query(
        `INSERT INTO public.installments (id, payment_id, client_id, installment_number, amount, due_date, paid_date, status)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         RETURNING *`,
        [i.id, i.paymentId || null, i.clientId, i.installmentNumber, Number(i.amount), i.dueDate, i.paidDate || null, i.status || 'Pending']
      );
      inserted.push(mapInstallmentFromSql(rows[0]));
    }
    return inserted;
  }
  const db = readLocalDb();
  db.installments = db.installments.filter(i => i.clientId !== clientId);
  db.installments.push(...installments);
  writeLocalDb(db);
  return installments;
}

async function updateInstallmentById(id, patch) {
  const existing = await getInstallmentById(id);
  if (!existing) return null;
  const merged = { ...existing, ...patch, id };

  const engine = await resolveEngine();
  if (engine.mode === 'supabase') {
    const { data, error } = await getSupabase()
      .from('installments')
      .update({
        status: merged.status,
        paid_date: merged.paidDate || null
      })
      .eq('id', id)
      .select()
      .maybeSingle();
    if (error) throw error;
    return mapInstallmentFromSql(data);
  }
  if (engine.mode === 'postgres') {
    const { rows } = await getPgPool().query(
      `UPDATE public.installments SET status = $2, paid_date = $3 WHERE id = $1 RETURNING *`,
      [id, merged.status, merged.paidDate || null]
    );
    return mapInstallmentFromSql(rows[0]);
  }
  const db = readLocalDb();
  const idx = db.installments.findIndex(i => i.id === id);
  if (idx === -1) return null;
  db.installments[idx] = merged;
  writeLocalDb(db);
  return merged;
}

// --- CONTACTS CRUD ---
async function listContacts() {
  const engine = await resolveEngine();
  if (engine.mode === 'supabase') {
    const { data, error } = await getSupabase().from('contacts').select('*').order('created_at', { ascending: false });
    if (error) throw error;
    return (data || []).map(mapContactFromSql);
  }
  if (engine.mode === 'postgres') {
    const { rows } = await getPgPool().query('SELECT * FROM public.contacts ORDER BY created_at DESC');
    return rows.map(mapContactFromSql);
  }
  return readLocalDb().contacts;
}

async function insertContact(contact) {
  const record = { ...contact, createdAt: contact.createdAt || new Date().toISOString() };
  const engine = await resolveEngine();
  if (engine.mode === 'supabase') {
    const payload = {
      id: record.id,
      name: record.name,
      email: record.email,
      phone: record.phone || '',
      message: record.message,
      status: record.status || 'New',
      created_at: record.createdAt
    };
    let { data, error } = await getSupabase().from('contacts').insert(payload).select().single();
    if (error && error.message && error.message.includes('status')) {
      delete payload.status;
      const retry = await getSupabase().from('contacts').insert(payload).select().single();
      data = retry.data;
      error = retry.error;
    }
    if (error) throw error;
    return mapContactFromSql(data);
  }
  if (engine.mode === 'postgres') {
    const { rows } = await getPgPool().query(
      `INSERT INTO public.contacts (id, name, email, phone, message, status, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING *`,
      [record.id, record.name, record.email, record.phone || '', record.message, record.status || 'New', record.createdAt]
    );
    return mapContactFromSql(rows[0]);
  }
  const db = readLocalDb();
  db.contacts.push(record);
  writeLocalDb(db);
  return record;
}

module.exports = {
  readDb: readLocalDb,
  writeDb: writeLocalDb,
  getInitialData,
  resolveEngine,
  getDbDiagnostics,
  listUsers,
  getUserById,
  getUserByEmail,
  insertUser,
  updateUserById,
  deleteUserById,
  listProjects,
  getProjectByClientId,
  getProjectById,
  upsertProject,
  updateProjectById,
  listMeetings,
  getMeetingById,
  insertMeeting,
  updateMeetingById,
  deleteMeetingById,
  listPayments,
  getPaymentByClientId,
  upsertPayment,
  listInstallments,
  getInstallmentById,
  replaceClientInstallments,
  updateInstallmentById,
  listContacts,
  insertContact
};
