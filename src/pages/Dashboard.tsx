import { useEffect, useState } from 'react';
import { Brain, FileAudio, HardDrive, Layers, Plus, Search, Sparkles } from 'lucide-react';
import { api, formatBytes, formatDate } from '../api';
import type { Stats } from '../types';
import { Loading } from '../components/ui';

export function Dashboard({ navigate, onQuickAdd }: { navigate: (path: string) => void; onQuickAdd: () => void }) {
  const [stats, setStats] = useState<Stats | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    api.get<Stats>('/api/stats').then(setStats).catch((err) => setError(err instanceof Error ? err.message : 'خطأ'));
  }, []);

  if (error) return <div className="panel error-panel">{error}</div>;
  if (!stats) return <Loading />;

  const cards = [
    { label: 'الذكريات', value: stats.counts.memories, hint: 'نشطة', icon: <Brain size={18} />, path: '/memories' },
    { label: 'المرفقات', value: stats.counts.attachments, hint: formatBytes(stats.counts.bytes), icon: <HardDrive size={18} />, path: '/files' },
    { label: 'التفريغات', value: stats.counts.transcripts, hint: 'مكتملة', icon: <FileAudio size={18} />, path: '/recordings' },
    { label: 'الكيانات', value: stats.counts.entities, hint: 'مستخرجة', icon: <Layers size={18} />, path: '/timeline' },
  ];

  return (
    <div className="page">
      <section className="welcome">
        <div>
          <div className="eyebrow">مساحتك المعرفية</div>
          <h1>كل ما تحتفظ به، قابل للاسترجاع.</h1>
          <p>اكتب، ارفع، سجّل. البحث يفهم المعنى لا الكلمات فقط، وكل نتيجة تعود إلى مصدرها.</p>
          <div className="welcome-actions">
            <button className="primary" onClick={onQuickAdd}><Plus size={17} /> إضافة ذكرى</button>
            <button className="secondary" onClick={() => navigate('/search')}><Search size={17} /> بحث ذكي</button>
          </div>
        </div>
        <div className="welcome-art"><Sparkles size={64} /></div>
      </section>

      <section className="stats">
        {cards.map((card) => (
          <button className="stat" key={card.label} onClick={() => navigate(card.path)}>
            <span className="stat-icon">{card.icon}</span>
            <span>{card.label}</span>
            <b>{card.value}</b>
            <small>{card.hint}</small>
          </button>
        ))}
      </section>

      <section className="two-col">
        <div className="panel">
          <div className="panel-head">
            <h2>أحدث الذكريات</h2>
            <button className="link-btn" onClick={() => navigate('/memories')}>عرض الكل</button>
          </div>
          {stats.recent.length === 0 && <p className="muted">لا توجد ذكريات بعد.</p>}
          <ul className="recent-list">
            {stats.recent.map((item) => (
              <li key={item.id}>
                <button onClick={() => navigate(`/memories/${item.id}`)}>
                  <b>{item.title}</b>
                  <time>{formatDate(item.updated_at)}</time>
                </button>
              </li>
            ))}
          </ul>
        </div>
        <div className="panel">
          <div className="panel-head"><h2>التصنيفات</h2></div>
          {stats.categories.length === 0 && <p className="muted">أضف تصنيفًا عند إنشاء أول ذكرى.</p>}
          <div className="category-cloud">
            {stats.categories.map((category) => (
              <button key={category.category} className="chip" onClick={() => navigate(`/memories?category=${encodeURIComponent(category.category)}`)}>
                {category.category} <span>{category.n}</span>
              </button>
            ))}
          </div>
          <div className="panel-foot">
            <span>التخزين: {stats.storageDriver === 'r2' ? 'R2 خاص' : 'D1 مشفّر داخل الحساب'}</span>
            <span>مهام معلقة: {stats.counts.pendingJobs}</span>
          </div>
        </div>
      </section>
    </div>
  );
}
