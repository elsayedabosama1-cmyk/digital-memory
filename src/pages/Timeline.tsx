import { useEffect, useState } from 'react';
import { AlertTriangle, CalendarClock, Gavel } from 'lucide-react';
import { api, formatDate } from '../api';
import type { TimelineResponse } from '../types';
import { Empty, Loading, Pill } from '../components/ui';

export function TimelinePage({ navigate }: { navigate: (path: string) => void }) {
  const [data, setData] = useState<TimelineResponse | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    api.get<TimelineResponse>('/api/timeline?limit=150').then(setData).catch((err) => setError(err instanceof Error ? err.message : 'خطأ'));
  }, []);

  if (error) return <div className="panel error-panel">{error}</div>;
  if (!data) return <Loading />;

  const groups = new Map<string, TimelineResponse['events']>();
  for (const event of data.events) {
    const key = (event.occurredAt ?? event.recordedAt).slice(0, 7);
    const list = groups.get(key) ?? [];
    list.push(event);
    groups.set(key, list);
  }

  return (
    <div className="page">
      <header className="page-head">
        <div>
          <h1>الخط الزمني</h1>
          <p>تاريخ الواقعة منفصل عن تاريخ حفظها. كل حدث يذكر الاثنين.</p>
        </div>
      </header>
      {data.possibleConflicts.length > 0 && (
        <div className="panel warn-panel">
          <div className="panel-head"><h2><AlertTriangle size={16} /> تعارضات محتملة</h2></div>
          <p className="muted">قرارات متشابهة وردت في أكثر من ذكرى. راجع المصادر قبل الاعتماد على أي منها.</p>
          <ul className="entity-list">
            {data.possibleConflicts.map((conflict) => (
              <li key={conflict.entityId}>
                <Pill tone="warn">{conflict.value}</Pill>
                <button className="link-btn" onClick={() => navigate(`/memories/${conflict.memoryId}`)}>عرض المصدر</button>
              </li>
            ))}
          </ul>
        </div>
      )}
      <div className="detail-grid">
        <div className="panel">
          <div className="panel-head"><h2><CalendarClock size={16} /> الأحداث</h2></div>
          {data.events.length === 0 && <Empty icon={<CalendarClock size={26} />} title="لا أحداث بعد" />}
          <div className="timeline">
            {[...groups.entries()].map(([month, events]) => (
              <div key={month} className="timeline-group">
                <div className="timeline-month">{new Date(`${month}-01T00:00:00`).toLocaleDateString('ar-EG', { month: 'long', year: 'numeric' })}</div>
                {events.map((event) => (
                  <button key={event.id} className="timeline-item" onClick={() => navigate(`/memories/${event.id}`)}>
                    <span className="timeline-dot" />
                    <div>
                      <b>{event.title}</b>
                      <small>
                        الواقعة: {formatDate(event.occurredAt)} · الحفظ: {formatDate(event.recordedAt)} · {event.category}
                        {event.decisions > 0 ? ` · ${event.decisions} قرار` : ''}
                      </small>
                      {event.summary && <p>{event.summary}</p>}
                    </div>
                  </button>
                ))}
              </div>
            ))}
          </div>
        </div>
        <div className="side-col">
          <div className="panel">
            <div className="panel-head"><h2><Gavel size={16} /> القرارات والوعود</h2></div>
            {data.decisions.length === 0 && <p className="muted">لم تُستخرج قرارات بعد. شغّل المعالجة من صفحة الذكرى.</p>}
            <ul className="recent-list">
              {data.decisions.map((decision) => (
                <li key={decision.id}>
                  <button onClick={() => navigate(`/memories/${decision.memoryId}`)}>
                    <b>{decision.value}</b>
                    <time>{decision.type} · {formatDate(decision.occurredAt ?? decision.recordedAt)}</time>
                  </button>
                </li>
              ))}
            </ul>
          </div>
        </div>
      </div>
    </div>
  );
}
