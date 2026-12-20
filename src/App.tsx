import { useCallback, useEffect, useState } from 'react';
import {
  Brain,
  CalendarClock,
  FileAudio,
  HardDrive,
  LayoutDashboard,
  Menu,
  Moon,
  Plus,
  Search,
  Settings as SettingsIcon,
  Sun,
  X,
} from 'lucide-react';
import { api, ApiError } from './api';
import type { Memory, SessionInfo } from './types';
import { Locked } from './pages/Locked';
import { Dashboard } from './pages/Dashboard';
import { MemoriesPage, MemoryDetailPage, MemoryEditor } from './pages/Memories';
import { SmartSearchPage } from './pages/SmartSearch';
import { TimelinePage } from './pages/Timeline';
import { FilesPage } from './pages/Files';
import { SettingsPage } from './pages/Settings';

const NAV = [
  { path: '/', label: 'الرئيسية', icon: <LayoutDashboard size={18} /> },
  { path: '/memories', label: 'الذكريات', icon: <Brain size={18} /> },
  { path: '/search', label: 'البحث الذكي', icon: <Search size={18} /> },
  { path: '/timeline', label: 'الخط الزمني', icon: <CalendarClock size={18} /> },
  { path: '/files', label: 'الملفات', icon: <HardDrive size={18} /> },
  { path: '/recordings', label: 'التسجيلات', icon: <FileAudio size={18} /> },
  { path: '/settings', label: 'الإعدادات', icon: <SettingsIcon size={18} /> },
];

function currentRoute(): { path: string; id: string | null; category: string | null } {
  const hash = window.location.hash.replace(/^#/, '') || '/';
  const [pathPart, queryPart] = hash.split('?');
  const segments = pathPart.split('/').filter(Boolean);
  const params = new URLSearchParams(queryPart ?? '');
  if (segments[0] === 'memories' && segments[1]) return { path: '/memories/detail', id: segments[1], category: null };
  if (segments.length === 0) return { path: '/', id: null, category: null };
  return { path: `/${segments[0]}`, id: null, category: params.get('category') };
}

export default function App() {
  const [session, setSession] = useState<SessionInfo | null>(null);
  const [sessionError, setSessionError] = useState('');
  const [route, setRoute] = useState(currentRoute());
  const [theme, setTheme] = useState<'dark' | 'light'>(() => (localStorage.getItem('dm-theme') === 'light' ? 'light' : 'dark'));
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [quickAdd, setQuickAdd] = useState(false);
  const [notice, setNotice] = useState('');

  const navigate = useCallback((path: string) => {
    window.location.hash = path;
    setSidebarOpen(false);
  }, []);

  useEffect(() => {
    const onHash = () => setRoute(currentRoute());
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    localStorage.setItem('dm-theme', theme);
  }, [theme]);

  const loadSession = useCallback(async () => {
    try {
      const info = await api.get<SessionInfo>('/api/session');
      setSession(info);
      setSessionError('');
    } catch (err) {
      setSessionError(err instanceof ApiError ? err.message : 'تعذر الاتصال بالخادم');
      setSession(null);
    }
  }, []);

  useEffect(() => { void loadSession(); }, [loadSession]);

  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(''), 4000);
    return () => clearTimeout(timer);
  }, [notice]);

  if (!session) {
    if (sessionError) {
      return (
        <div className="locked">
          <div className="locked-card">
            <h1>تعذر الاتصال</h1>
            <p>{sessionError}</p>
            <button className="primary full" onClick={() => void loadSession()}>إعادة المحاولة</button>
          </div>
        </div>
      );
    }
    return <div className="locked"><div className="locked-card"><h1>جارٍ التحقق...</h1></div></div>;
  }

  if (!session.authenticated) {
    return <Locked enrolled={Boolean(session.enrolled)} onEnrolled={() => { void loadSession(); navigate('/'); }} />;
  }

  async function logout() {
    if (!window.confirm('إخراج هذا الجهاز؟ سيتحول إلى الشاشة المقفولة.')) return;
    await api.post('/api/logout-device');
    await loadSession();
  }

  const activePath = route.path === '/memories/detail' ? '/memories' : route.path;

  return (
    <div className="app">
      <aside className={`sidebar ${sidebarOpen ? 'show' : ''}`}>
        <div className="brand">
          <div className="brand-icon"><Brain size={22} /></div>
          <div>
            <b>الذاكرة الرقمية</b>
            <small>{session.user?.name ?? 'المالك'} · {session.device?.label ?? ''}</small>
          </div>
          <button className="mobile-close" onClick={() => setSidebarOpen(false)} aria-label="إغلاق القائمة"><X size={18} /></button>
        </div>
        <nav>
          {NAV.map((item) => (
            <button key={item.path} className={`nav ${activePath === item.path ? 'selected' : ''}`} onClick={() => navigate(item.path)}>
              {item.icon}
              <span>{item.label}</span>
            </button>
          ))}
        </nav>
        <div className="side-bottom">
          <button className="nav" onClick={() => setQuickAdd(true)}><Plus size={18} /><span>إضافة سريعة</span></button>
          <button className="nav" onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}>
            {theme === 'dark' ? <Sun size={18} /> : <Moon size={18} />}
            <span>{theme === 'dark' ? 'الوضع الفاتح' : 'الوضع الداكن'}</span>
          </button>
          <div className="local-note"><span className="dot" /> الخادم متصل · {session.devices ?? 1} جهاز</div>
        </div>
      </aside>

      <main className="main">
        <header className="topbar">
          <button className="menu-btn" onClick={() => setSidebarOpen(true)} aria-label="فتح القائمة"><Menu size={20} /></button>
          <div className="crumb">الذاكرة الرقمية <span>/</span> <b>{NAV.find((item) => item.path === activePath)?.label ?? 'الرئيسية'}</b></div>
          <button className="primary" onClick={() => setQuickAdd(true)}><Plus size={17} /> ذكرى جديدة</button>
        </header>

        {route.path === '/' && <Dashboard navigate={navigate} onQuickAdd={() => setQuickAdd(true)} />}
        {route.path === '/memories' && <MemoriesPage navigate={navigate} initialCategory={route.category} />}
        {route.path === '/memories/detail' && route.id && <MemoryDetailPage id={route.id} navigate={navigate} />}
        {route.path === '/search' && <SmartSearchPage navigate={navigate} />}
        {route.path === '/timeline' && <TimelinePage navigate={navigate} />}
        {route.path === '/files' && <FilesPage navigate={navigate} />}
        {route.path === '/recordings' && <FilesPage navigate={navigate} recordingsOnly />}
        {route.path === '/settings' && <SettingsPage onLogout={() => void logout()} theme={theme} onTheme={setTheme} />}

        <footer className="app-footer">
          <span>الذاكرة الرقمية · نسخة 1.0</span>
          <span>Cloudflare Workers + D1 · تخزين خاص</span>
        </footer>
      </main>

      {notice && (
        <div className="toast" role="status">
          {notice}
          <button onClick={() => setNotice('')} aria-label="إغلاق"><X size={14} /></button>
        </div>
      )}

      {quickAdd && (
        <MemoryEditor
          memory={null}
          onClose={() => setQuickAdd(false)}
          onSaved={(memory: Memory) => { setQuickAdd(false); navigate(`/memories/${memory.id}`); }}
        />
      )}
    </div>
  );
}
