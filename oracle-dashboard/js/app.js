/* DBOps — live dashboard for the 4 databases on minipc-server.
   Data comes from the db-dashboard API on port 5022 (read-only).
   Oracle and PostgreSQL are queried through read-only accounts
   (SYSTEM@FREEPDB1 / dashboard_ro with pg_monitor); Qdrant and
   Meilisearch are read over their local REST APIs. Nothing here writes. */
const API = `http://${location.hostname}:5022`;
const DBS = {
  oracle:      { label: 'Oracle',     sub: '26ai Free · FREEPDB1',   api: '/api/oracle',      eyebrow: 'ORACLE DATABASE MONITORING' },
  postgres:    { label: 'PostgreSQL', sub: '18 · main DB',           api: '/api/postgres',    eyebrow: 'POSTGRESQL MONITORING' },
  qdrant:      { label: 'Qdrant',     sub: 'Vector DB · 6333',       api: '/api/qdrant',      eyebrow: 'QDRANT VECTOR DATABASE' },
  meilisearch: { label: 'Meilisearch',sub: 'Keyword search · 7700',  api: '/api/meilisearch', eyebrow: 'MEILISEARCH KEYWORD SEARCH' },
};
const DB_ORDER = ['oracle', 'postgres', 'qdrant', 'meilisearch'];
let currentDb = localStorage.getItem('dbops-db') || 'oracle';
let currentPage = 'overview';
const live = {};      // db -> data
const liveErr = {};   // db -> error message

const content = document.querySelector('#appContent');
const pageTitle = document.querySelector('#pageTitle');
const pageEyebrow = document.querySelector('#pageEyebrow');
const toast = document.querySelector('#toast');
const showToast = (msg) => { toast.textContent = msg; toast.classList.add('show'); setTimeout(() => toast.classList.remove('show'), 2500); };
const fmtMB = (mb) => mb == null ? '—' : mb >= 1024 ? (mb / 1024).toFixed(2) + ' GB' : mb.toFixed(1) + ' MB';
const fmtB = (b) => b == null ? '—' : b >= 1048576 ? (b / 1048576).toFixed(1) + ' MB' : b >= 1024 ? (b / 1024).toFixed(1) + ' KB' : b + ' B';
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

// ---- shared render helpers (same look as the original dashboard) ----
const statusTag = (s) => `<span class="tag ${/Critical|Missing|Dormant|Expired|Locked/.test(s) ? 'red' : /Watch|Review|OPEN|Inactive/.test(s) ? 'warn' : ''}">${esc(s)}</span>`;
const table = (headers, rows, opts = {}) => `<div class="table-scroll"><table class="data-table"><thead><tr>${headers.map(x => `<th>${x}</th>`).join('')}</tr></thead><tbody>${rows.map(r => `<tr>${r.map((x, i) => `<td>${opts.tags?.includes(i) ? statusTag(x) : x}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
const intro = (h, p, action = '') => `<div class="page-intro"><div><h2>${h}</h2><p>${p}</p></div>${action}</div>`;
const card = (t, b, sub = '', action = '') => `<article class="card"><div class="card-header"><div><h3>${t}</h3>${sub ? `<p>${sub}</p>` : ''}</div>${action}</div>${b}</article>`;
const kpi = (label, value, note, noteCls = '') => `<article class="kpi card"><div class="kpi-label"><span>${label}</span></div><div class="metric">${value}</div><div class="metric-note ${noteCls}">${note}</div></article>`;
const noteCard = (title, lines) => card(title, `<div class="alert-list">${lines.map(l => `<div class="alert"><div class="alert-icon">i</div><div><b>${l[0]}</b><p>${l[1]}</p></div></div>`).join('')}</div>`, 'Notes from the live data');

// ---- live page builders, one per DB ----
function overviewLive(db, d) {
  if (db === 'oracle') return `${intro('Oracle overview', esc(d.version) + ' · PDB ' + esc(d.pdb.NAME) + ' (' + esc(d.pdb.OPEN_MODE) + ')')}
  <section class="kpis">
    <article class="kpi health-score card"><div class="kpi-label"><span>DATABASE SIZE</span><span class="healthy-pill">● HEALTHY</span></div><div class="score-main"><strong>${fmtMB(d.size_mb)}</strong><span>datafiles in FREEPDB1</span></div></article>
    ${kpi('USER SESSIONS', d.sessions.TOTAL ?? '—', (d.sessions.ACTIVE ?? 0) + ' active right now')}
    ${kpi('TABLESPACES', d.tablespaces.length, 'SYSTEM / SYSAUX are pre-allocated — high % there is normal')}
    ${kpi('USERS', d.users.length, d.users.filter(u => u.ACCOUNT_STATUS === 'OPEN').length + ' open accounts')}
    ${kpi('OBJECT TYPES', d.objects_by_type.length, 'tables, indexes, views, packages…')}
  </section>
  <section class="grid-two">${card('Tablespaces', table(['TABLESPACE', 'ALLOCATED', 'USED', 'UTILIZATION'], d.tablespaces.map(t => [esc(t.TABLESPACE_NAME), fmtMB(t.ALLOC_MB), fmtMB(t.USED_MB), `<div class="progress"><i class="${t.PCT_USED > 98 ? 'orange' : ''}" style="width:${Math.min(t.PCT_USED, 100)}%"></i></div><small>${t.PCT_USED}%</small>`])), 'Live from dba_data_files + dba_free_space', '<button class="link-button" data-goto="storage">VIEW STORAGE →</button>')}${noteCard('What to know', [['USERS tablespace is only ' + fmtMB(d.tablespaces.find(t => t.TABLESPACE_NAME === 'USERS')?.ALLOC_MB) + ' allocated', 'Your own tables go here — plenty of headroom inside the 12 GB Free-edition limit.'], ['SYSTEM and SYSAUX near 100%', 'That is normal: Oracle pre-allocates these and grows them only when needed.'], ['Sessions are user sessions only', 'Background processes are not counted.']])}</section>`;
  if (db === 'postgres') return `${intro('PostgreSQL overview', esc(d.version.split(' (')[0]) + ' · the main DB for new apps')}
  <section class="kpis">
    <article class="kpi health-score card"><div class="kpi-label"><span>MAIN DATABASE</span><span class="healthy-pill">● HEALTHY</span></div><div class="score-main"><strong>${fmtB(d.size_bytes)}</strong><span>postgres database size</span></div></article>
    ${kpi('SESSIONS', d.sessions_total ?? '—', d.sessions.map(s => (s.state || 'active') + ': ' + s.cnt).join(' · ') || 'no sessions')}
    ${kpi('DATABASES', d.databases.length, d.databases.map(x => esc(x.datname)).join(', '))}
    ${kpi('USERS', d.users.length, d.users.map(u => esc(u.usename)).join(', '))}
    ${kpi('USER TABLES', d.tables_by_schema.reduce((a, s) => a + Number(s.cnt), 0), 'No app tables yet — the DB is ready and waiting')}
  </section>
  <section class="grid-two">${card('Databases', table(['DATABASE', 'SIZE'], d.databases.map(x => [esc(x.datname), fmtB(x.size_bytes)])), 'Live from pg_database', '<button class="link-button" data-goto="storage">VIEW STORAGE →</button>')}${noteCard('What to know', [['No user tables yet', 'PostgreSQL is installed and healthy, but no app has stored data in it yet — it is the main DB going forward.'], ['Read-only dashboard user', 'This page reads through dashboard_ro (pg_monitor). Your own login is appuser.'], ['Next step', 'Point the next app at postgres on 5432 and its tables will show up here.']])}</section>`;
  if (db === 'qdrant') return `${intro('Qdrant overview', 'Vector database v' + esc(d.version) + ' · semantic search for the heritage content')}
  <section class="kpis">
    <article class="kpi health-score card"><div class="kpi-label"><span>POINTS INDEXED</span><span class="healthy-pill">● HEALTHY</span></div><div class="score-main"><strong>${d.points_total}</strong><span>vectors across all collections</span></div></article>
    ${kpi('COLLECTIONS', d.collections.length, d.collections.map(c => esc(c.name)).join(', '))}
    ${kpi('VECTOR SIZE', d.collections[0]?.vector_size ?? '—', '384-dim · all-MiniLM-L6-v2 embeddings')}
    ${kpi('DISTANCE', d.collections[0]?.distance ?? '—', 'Cosine similarity')}
    ${kpi('STATUS', d.collections[0]?.status ?? '—', 'green = all points indexed and searchable')}
  </section>
  <section class="grid-two">${card('Collections', table(['COLLECTION', 'POINTS', 'VECTOR SIZE', 'DISTANCE', 'STATUS'], d.collections.map(c => [esc(c.name), c.points_count, c.vector_size, esc(c.distance), c.status]), { tags: [4] }), 'Live from the Qdrant REST API', '<button class="link-button" data-goto="database">VIEW OBJECTS →</button>')}${noteCard('What to know', [['thirukkural holds all 1,330 kurals', 'Embeddings were made locally from the English meanings — no external API key.'], ['Used by', 'The Facts Finder Smart / Semantic search (thirukkural-search API on 5020).'], ['Adding a dataset', 'Create a collection, embed the text, upsert the points — the same script pattern as /apps/search-indexing.']])}</section>`;
  // meilisearch
  return `${intro('Meilisearch overview', 'Keyword search engine v' + esc(d.version) + ' · health: ' + esc(d.health))}
  <section class="kpis">
    <article class="kpi health-score card"><div class="kpi-label"><span>DOCUMENTS INDEXED</span><span class="healthy-pill">● HEALTHY</span></div><div class="score-main"><strong>${d.documents_total}</strong><span>documents across all indexes</span></div></article>
    ${kpi('INDEXES', d.indexes.length, d.indexes.map(i => esc(i.uid)).join(', '))}
    ${kpi('HEALTH', esc(d.health), 'available = ready to serve queries')}
    ${kpi('INDEX SIZE', fmtB(d.indexes[0]?.index_size), 'on-disk size of the thirukkural index')}
    ${kpi('INDEXING NOW', d.indexes[0]?.is_indexing ? 'Yes' : 'No', 'false = index is settled')}
  </section>
  <section class="grid-two">${card('Indexes', table(['INDEX', 'PRIMARY KEY', 'DOCUMENTS', 'SIZE', 'INDEXING'], d.indexes.map(i => [esc(i.uid), esc(i.primary_key), i.documents, fmtB(i.index_size), i.is_indexing ? 'Yes' : 'No'])), 'Live from the Meilisearch REST API', '<button class="link-button" data-goto="database">VIEW OBJECTS →</button>')}${noteCard('What to know', [['thirukkural holds all 1,330 kurals', 'Tamil text, chapter, section, English meaning and 3 commentaries per kural.'], ['Try it', '"eternal God" returns Kural 1; "friendship" returns 56 hits.'], ['Used by', 'The Facts Finder Keyword search, via the thirukkural-search API on 5020.']])}</section>`;
}

function storageLive(db, d) {
  if (db === 'oracle') return `${intro('Storage monitor', 'Tablespace capacity in FREEPDB1 — live from dba_data_files / dba_free_space')}
  <section class="kpis">${kpi('TOTAL SIZE', fmtMB(d.size_mb), 'all datafiles')}${kpi('TABLESPACES', d.tablespaces.length, '')}${kpi('MOST USED', esc(d.tablespaces[0]?.TABLESPACE_NAME), d.tablespaces[0]?.PCT_USED + '% used')}${kpi('USERS TBS', fmtMB(d.tablespaces.find(t => t.TABLESPACE_NAME === 'USERS')?.USED_MB), 'your data lives here')}${kpi('FREE-EDITION LIMIT', '12 GB', 'user-data ceiling for this edition')}</section>
  <section class="table-card card">${card('Tablespace utilization', table(['TABLESPACE', 'ALLOCATED', 'USED', 'UTILIZATION'], d.tablespaces.map(t => [esc(t.TABLESPACE_NAME), fmtMB(t.ALLOC_MB), fmtMB(t.USED_MB), `<div class="progress"><i class="${t.PCT_USED > 98 ? 'orange' : ''}" style="width:${Math.min(t.PCT_USED, 100)}%"></i></div><small>${t.PCT_USED}%</small>`])), 'SYSTEM / SYSAUX near 100% is normal — they are pre-allocated by Oracle')}</section>`;
  if (db === 'postgres') return `${intro('Storage monitor', 'Database sizes on disk — live from pg_database_size')}
  <section class="kpis">${kpi('TOTAL', fmtB(d.databases.reduce((a, x) => a + x.size_bytes, 0)), 'all databases')}${kpi('DATABASES', d.databases.length, '')}${kpi('LARGEST', esc(d.databases.slice().sort((a, b) => b.size_bytes - a.size_bytes)[0]?.datname), fmtB(d.databases.slice().sort((a, b) => b.size_bytes - a.size_bytes)[0]?.size_bytes))}${kpi('USER TABLES', '0', 'no app data yet')}${kpi('DATA DIRECTORY', '/var/lib/postgresql', 'native install, not Docker')}</section>
  <section class="table-card card">${card('Databases', table(['DATABASE', 'SIZE'], d.databases.map(x => [esc(x.datname), fmtB(x.size_bytes)])), 'Sizes include system catalogues — that is why template DBs are ~8 MB')}</section>`;
  if (db === 'qdrant') return `${intro('Storage monitor', 'Collections and their vector load — live from Qdrant')}
  <section class="kpis">${kpi('COLLECTIONS', d.collections.length, '')}${kpi('TOTAL POINTS', d.points_total, '')}${kpi('VECTOR SIZE', d.collections[0]?.vector_size ?? '—', '384 dimensions')}${kpi('DATA DIRECTORY', '/data/qdrant/storage', 'Docker volume')}${kpi('STATUS', d.collections[0]?.status ?? '—', '')}</section>
  <section class="table-card card">${card('Collections', table(['COLLECTION', 'POINTS', 'VECTOR SIZE', 'DISTANCE', 'STATUS'], d.collections.map(c => [esc(c.name), c.points_count, c.vector_size, esc(c.distance), c.status]), { tags: [4] }), 'One collection today: thirukkural (1,330 points)')}</section>`;
  return `${intro('Storage monitor', 'Indexes and their on-disk size — live from Meilisearch')}
  <section class="kpis">${kpi('INDEXES', d.indexes.length, '')}${kpi('DOCUMENTS', d.documents_total, '')}${kpi('TOTAL SIZE', fmtB(d.indexes.reduce((a, i) => a + (i.index_size || 0), 0)), '')}${kpi('DATA DIRECTORY', '/data/meilisearch/data', 'Docker volume')}${kpi('HEALTH', esc(d.health), '')}</section>
  <section class="table-card card">${card('Indexes', table(['INDEX', 'DOCUMENTS', 'SIZE', 'INDEXING'], d.indexes.map(i => [esc(i.uid), i.documents, fmtB(i.index_size), i.is_indexing ? 'Yes' : 'No'])), 'One index today: thirukkural (1,330 documents)')}</section>`;
}

function objectsLive(db, d) {
  if (db === 'oracle') return `${intro('Database objects', 'Object inventory in FREEPDB1 — live from dba_objects')}
  <section class="kpis">${kpi('OBJECT TYPES', d.objects_by_type.length, '')}${kpi('TABLES', d.objects_by_type.find(o => o.OBJECT_TYPE === 'TABLE')?.CNT ?? 0, 'includes system tables')}${kpi('INDEXES', d.objects_by_type.find(o => o.OBJECT_TYPE === 'INDEX')?.CNT ?? 0, '')}${kpi('VIEWS', d.objects_by_type.find(o => o.OBJECT_TYPE === 'VIEW')?.CNT ?? 0, '')}${kpi('LARGEST TABLE', esc(d.top_tables[0]?.SEGMENT_NAME), d.top_tables[0] ? fmtMB(d.top_tables[0].MB) + ' · ' + esc(d.top_tables[0].OWNER) : '')}</section>
  <section class="grid-two">${card('Objects by type', table(['OBJECT TYPE', 'COUNT'], d.objects_by_type.map(o => [esc(o.OBJECT_TYPE), o.CNT])), 'Most rows are Oracle system objects (JAVA CLASS, SYNONYM, VIEW) — your tables will appear here as you create them')}${card('Largest tables (segments)', table(['OWNER', 'SEGMENT', 'SIZE'], d.top_tables.map(t => [esc(t.OWNER), esc(t.SEGMENT_NAME), fmtMB(t.MB)])), 'Live from dba_segments — system segments dominate a fresh database')}</section>`;
  if (db === 'postgres') return `${intro('Database objects', 'Schemas and tables — live from pg_tables')}
  <section class="kpis">${kpi('SCHEMAS WITH TABLES', d.tables_by_schema.length, '')}${kpi('USER TABLES', d.tables_by_schema.reduce((a, s) => a + Number(s.cnt), 0), 'none yet')}${kpi('DATABASES', d.databases.length, '')}${kpi('USERS', d.users.length, '')}${kpi('VERSION', '18.6', 'native Ubuntu package')}</section>
  ${d.tables_by_schema.length ? `<section class="table-card card">${card('Tables by schema', table(['SCHEMA', 'TABLES'], d.tables_by_schema.map(s => [esc(s.schemaname), s.cnt])))}</section>` : noteCard('No user tables yet', [['PostgreSQL is the main DB going forward', 'No app has stored data in it yet. Create a table as appuser and it will appear here on the next refresh.'], ['Where to create them', 'Connect with DBeaver or psql as appuser on 5432, database postgres.']])}`;
  if (db === 'qdrant') return `${intro('Database objects', 'Collections — the Qdrant equivalent of tables')}
  <section class="kpis">${kpi('COLLECTIONS', d.collections.length, '')}${kpi('TOTAL POINTS', d.points_total, '')}${kpi('VECTOR SIZE', d.collections[0]?.vector_size ?? '—', '384-dim')}${kpi('DISTANCE', d.collections[0]?.distance ?? '—', 'Cosine')}${kpi('STATUS', d.collections[0]?.status ?? '—', '')}</section>
  <section class="table-card card">${card('Collections', table(['COLLECTION', 'POINTS', 'VECTOR SIZE', 'DISTANCE', 'STATUS'], d.collections.map(c => [esc(c.name), c.points_count, c.vector_size, esc(c.distance), c.status]), { tags: [4] }), 'Each point is one kural, embedded from its English meaning')}</section>`;
  return `${intro('Database objects', 'Indexes — the Meilisearch equivalent of tables')}
  <section class="kpis">${kpi('INDEXES', d.indexes.length, '')}${kpi('DOCUMENTS', d.documents_total, '')}${kpi('PRIMARY KEY', esc(d.indexes[0]?.primary_key), '')}${kpi('INDEX SIZE', fmtB(d.indexes[0]?.index_size), '')}${kpi('HEALTH', esc(d.health), '')}</section>
  <section class="table-card card">${card('Indexes', table(['INDEX', 'PRIMARY KEY', 'DOCUMENTS', 'SIZE', 'INDEXING'], d.indexes.map(i => [esc(i.uid), esc(i.primary_key), i.documents, fmtB(i.index_size), i.is_indexing ? 'Yes' : 'No'])), 'Each document is one kural with Tamil text, meaning and commentaries')}</section>`;
}

function usersLive(db, d) {
  if (db === 'oracle') return `${intro('Users & security', 'Database users in FREEPDB1 — live from dba_users')}
  <section class="kpis">${kpi('TOTAL USERS', d.users.length, '')}${kpi('OPEN', d.users.filter(u => u.ACCOUNT_STATUS === 'OPEN').length, 'accounts that can log in')}${kpi('LOCKED / EXPIRED', d.users.filter(u => u.ACCOUNT_STATUS !== 'OPEN').length, '')}${kpi('PROFILES', new Set(d.users.map(u => u.PROFILE)).size, '')}${kpi('YOUR LOGIN', 'SYSTEM', 'also SYS and PDBADMIN share the install password')}</section>
  <section class="table-card card">${card('Database users', table(['USERNAME', 'ACCOUNT STATUS', 'CREATED', 'PROFILE'], d.users.map(u => [esc(u.USERNAME), esc(u.ACCOUNT_STATUS), esc(u.CREATED), esc(u.PROFILE)]), { tags: [1] }), 'System accounts (SYS, SYSTEM, PDBADMIN…) plus Oracle-managed ones')}</section>`;
  if (db === 'postgres') return `${intro('Users & security', 'Database users — live from pg_user')}
  <section class="kpis">${kpi('TOTAL USERS', d.users.length, '')}${kpi('SUPERUSERS', d.users.filter(u => u.usesuper).length, 'postgres only')}${kpi('YOUR LOGIN', 'appuser', 'full access for apps')}${kpi('DASHBOARD LOGIN', 'dashboard_ro', 'read-only (pg_monitor) — this page uses it')}${kpi('SESSIONS NOW', d.sessions_total ?? '—', '')}</section>
  <section class="table-card card">${card('Database users', table(['USERNAME', 'SUPERUSER', 'USER ID'], d.users.map(u => [esc(u.usename), u.usesuper ? 'Yes' : 'No', u.usesysid])), 'dashboard_ro can read stats but cannot change data')}</section>`;
  return `${intro('Users & security', esc(DBS[db].label) + ' has no user accounts')}
  ${noteCard('How access works here', [['No login at all', 'Qdrant and Meilisearch run with no API key on this server.'], ['Protected by the network, not a password', 'Both listen on LAN / Tailscale only — nobody outside your home network can reach them.'], ['If they ever go public', 'That is the day to set Qdrant API keys and a Meilisearch master key.']])}`;
}

function performanceLive(db, d) {
  if (db === 'oracle') return `${intro('Performance monitor', 'Sessions right now — live from v$session')}
  <section class="kpis">${kpi('USER SESSIONS', d.sessions.TOTAL ?? '—', '')}${kpi('ACTIVE', d.sessions.ACTIVE ?? '—', 'running SQL right now')}${kpi('DATABASE SIZE', fmtMB(d.size_mb), '')}${kpi('TABLESPACES', d.tablespaces.length, '')}${kpi('VERSION', '26ai Free', '23.26.4.0.0')}</section>
  ${noteCard('Reading this page', [['1 session is normal at rest', 'That is this dashboard’s own query. A busy app would show its connections here.'], ['No top-SQL yet', 'The database is fresh — expensive queries will appear in v$sql once apps run real workloads.'], ['Free-edition ceiling', '2 CPUs and 2 GB memory — that is the real performance limit to watch.']])}`;
  if (db === 'postgres') return `${intro('Performance monitor', 'Sessions by state — live from pg_stat_activity')}
  <section class="kpis">${kpi('SESSIONS', d.sessions_total ?? '—', '')}${kpi('DATABASES', d.databases.length, '')}${kpi('SIZE', fmtB(d.size_bytes), 'postgres database')}${kpi('USERS', d.users.length, '')}${kpi('VERSION', '18.6', 'native install')}</section>
  <section class="table-card card">${card('Sessions by state', table(['STATE', 'COUNT'], d.sessions.map(s => [esc(s.state || 'active'), s.cnt])), 'Idle sessions are usually pooled connections waiting for work')}</section>`;
  if (db === 'qdrant') return `${intro('Performance monitor', 'Collection health — live from Qdrant')}
  <section class="kpis">${kpi('STATUS', d.collections[0]?.status ?? '—', 'green = searchable')}${kpi('POINTS', d.points_total, '')}${kpi('COLLECTIONS', d.collections.length, '')}${kpi('VECTOR SIZE', d.collections[0]?.vector_size ?? '—', '')}${kpi('VERSION', esc(d.version), '')}</section>
  ${noteCard('Reading this page', [['Semantic search latency', '1,330 points is tiny — queries return in milliseconds. Watch this as collections grow.'], ['Dashboard', 'The full Qdrant web UI is at http://' + location.hostname + ':6333/dashboard.']])}`;
  return `${intro('Performance monitor', 'Index health — live from Meilisearch')}
  <section class="kpis">${kpi('HEALTH', esc(d.health), '')}${kpi('DOCUMENTS', d.documents_total, '')}${kpi('INDEXING', d.indexes[0]?.is_indexing ? 'Yes' : 'No', '')}${kpi('INDEX SIZE', fmtB(d.indexes[0]?.index_size), '')}${kpi('VERSION', esc(d.version), '')}</section>
  ${noteCard('Reading this page', [['Keyword search latency', '1,330 documents is tiny — queries return in milliseconds.'], ['Dashboard', 'The Meilisearch mini dashboard is at http://' + location.hostname + ':7700.']])}`;
}

const LIVE_PAGES = { overview: overviewLive, performance: performanceLive, storage: storageLive, database: objectsLive, security: usersLive };
const PAGE_TITLES = { overview: 'Overview', performance: 'Performance monitor', storage: 'Storage monitor', database: 'Database objects', security: 'Users & security' };

// ---- fallback when the API is unreachable ----
function offlinePage(db) {
  return `${intro(DBS[db].label + ' — live data unavailable', 'The db-dashboard API on port 5022 did not answer. Check that the db-dashboard container is running, then press Refresh data.')}
  ${noteCard('What you can check', [['API status', 'http://' + location.hostname + ':5022/status should list all four databases as ok.'], ['Containers', 'In Portainer: db-dashboard, oracle-free, qdrant, meilisearch, and native PostgreSQL on 5432.'], ['Meanwhile', 'The dashboard keeps its last loaded data for the other tabs — switch tabs to see them.']])}`;
}

// ---- render / tabs / fetch ----
function render() {
  const db = DBS[currentDb];
  pageEyebrow.textContent = db.eyebrow;
  pageTitle.textContent = PAGE_TITLES[currentPage] + ' · ' + db.label;
  document.querySelector('#instanceName').textContent = db.label;
  document.querySelector('#instanceSub').textContent = db.sub;
  document.querySelectorAll('.nav-link').forEach(b => b.classList.toggle('active', b.dataset.page === currentPage));
  document.querySelectorAll('.db-tab').forEach(b => b.classList.toggle('active', b.dataset.db === currentDb));
  if (live[currentDb]) {
    content.innerHTML = LIVE_PAGES[currentPage](currentDb, live[currentDb]);
  } else if (liveErr[currentDb]) {
    content.innerHTML = offlinePage(currentDb);
  } else {
    content.innerHTML = intro('Loading live data…', 'Contacting the db-dashboard API on port 5022 for ' + db.label + '.');
  }
  document.querySelectorAll('[data-goto]').forEach(b => b.addEventListener('click', () => { currentPage = b.dataset.goto; render(); }));
}

async function loadDb(db, silent = false) {
  try {
    const r = await fetch(API + DBS[db].api);
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const data = await r.json();
    if (data.error) throw new Error(data.error);
    live[db] = data; delete liveErr[db];
  } catch (e) {
    liveErr[db] = String(e);
  }
  if (!silent) {
    document.querySelector('#sidebarRefresh').textContent = 'just now';
    if (live[db]) showToast(DBS[db].label + ' data refreshed at ' + new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }));
    else showToast(DBS[db].label + ' API unreachable');
  }
  render();
}

function setDb(db) {
  currentDb = db;
  localStorage.setItem('dbops-db', db);
  currentPage = 'overview';
  render();
  loadDb(db);
}

// build the 4 tabs at the top
const tabsNav = document.querySelector('#dbTabs');
DB_ORDER.forEach(id => {
  const b = document.createElement('button');
  b.className = 'db-tab'; b.dataset.db = id; b.textContent = DBS[id].label;
  b.addEventListener('click', () => setDb(id));
  tabsNav.appendChild(b);
});
document.querySelectorAll('.nav-link').forEach(b => b.addEventListener('click', () => { currentPage = b.dataset.page; render(); }));
document.querySelector('#refreshButton').addEventListener('click', () => loadDb(currentDb));
document.querySelector('#instanceSwitcher').addEventListener('click', () => {
  const next = DB_ORDER[(DB_ORDER.indexOf(currentDb) + 1) % DB_ORDER.length];
  setDb(next);
});

render();
loadDb(currentDb);
// warm the other tabs in the background so switching is instant
DB_ORDER.filter(id => id !== currentDb).forEach((id, i) => setTimeout(() => loadDb(id, true), 800 + i * 800));
