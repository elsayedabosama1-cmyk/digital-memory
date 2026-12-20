import { useState } from 'react';
import { Brain, Quote, Search, Sparkles } from 'lucide-react';
import { api, ApiError, formatDate } from '../api';
import type { AskResponse, SearchResponse } from '../types';
import { Empty, Loading, Pill } from '../components/ui';

export function SmartSearchPage({ navigate }: { navigate: (path: string) => void }) {
  const [query, setQuery] = useState('');
  const [mode, setMode] = useState<'hybrid' | 'lexical' | 'semantic'>('hybrid');
  const [result, setResult] = useState<SearchResponse | null>(null);
  const [answer, setAnswer] = useState<AskResponse | null>(null);
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState('');

  async function run(nextMode = mode) {
    if (!query.trim()) return;
    setBusy(true);
    setError('');
    setAnswer(null);
    try {
      setResult(await api.get<SearchResponse>(`/api/search?q=${encodeURIComponent(query)}&mode=${nextMode}`));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'تعذر تنفيذ البحث');
    } finally {
      setBusy(false);
    }
  }

  async function ask() {
    if (!query.trim()) return;
    setAsking(true);
    setError('');
    try {
      setAnswer(await api.post<AskResponse>('/api/ask', { question: query }));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'تعذر توليد إجابة');
    } finally {
      setAsking(false);
    }
  }

  return (
    <div className="page">
      <header className="page-head">
        <div>
          <h1>البحث الذكي</h1>
          <p>بحث نصي ودلالي معًا، وكل نتيجة تعود إلى مصدرها. لا إجابات من خارج أرشيفك.</p>
        </div>
      </header>
      <div className="search-big">
        <Search size={20} />
        <input
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => event.key === 'Enter' && void run()}
          placeholder="اسأل: ماذا قلت عن المشروع الشهر الماضي؟"
          aria-label="سؤال البحث"
        />
        <button className="primary" onClick={() => void run()} disabled={busy}>{busy ? '...' : 'بحث'}</button>
      </div>
      <div className="tabs">
        {([['hybrid', 'هجين'], ['lexical', 'نصي'], ['semantic', 'دلالي']] as const).map(([key, label]) => (
          <button key={key} className={mode === key ? 'active' : ''} onClick={() => { setMode(key); if (result) void run(key); }}>{label}</button>
        ))}
        <button className="ask-btn" onClick={() => void ask()} disabled={asking}><Sparkles size={15} /> {asking ? 'جارٍ التفكير...' : 'إجابة من الأرشيف'}</button>
      </div>
      {error && <div className="panel error-panel">{error}</div>}
      {answer && (
        <div className="panel answer-panel">
          <div className="panel-head"><h2><Brain size={16} /> إجابة</h2><Pill tone={answer.grounded ? 'ok' : 'warn'}>{answer.grounded ? 'مستندة إلى مصادر' : 'غير مؤكدة'}</Pill></div>
          <div className="detail-content">{answer.answer}</div>
          {answer.citations.length > 0 && (
            <div className="citations">
              <span>المصادر:</span>
              {answer.citations.map((citation) => (
                <button key={citation.memoryId} className="chip" onClick={() => navigate(`/memories/${citation.memoryId}`)}>{citation.title}</button>
              ))}
            </div>
          )}
        </div>
      )}
      {busy && <Loading label="جارٍ البحث..." />}
      {result && !busy && (
        <>
          <div className="result-meta">
            <span>{result.results.length} نتيجة</span>
            <span>نصي: {result.counts.lexical} · دلالي: {result.counts.semantic}</span>
            <Pill tone={result.semantic.available ? 'ok' : 'warn'}>
              {result.semantic.available ? `تضمين: ${result.semantic.model}` : 'البحث الدلالي غير متاح الآن'}
            </Pill>
          </div>
          {result.results.length === 0 && (
            <Empty icon={<Search size={26} />} title="لا نتائج مطابقة" hint="جرّب صياغة أخرى أو أضف الذكرى التي تبحث عنها." />
          )}
          <div className="result-list">
            {result.results.map((item) => (
              <button key={item.memoryId} className="result-card" onClick={() => navigate(`/memories/${item.memoryId}`)}>
                <div className="result-head">
                  <b>{item.title}</b>
                  <div className="memory-meta">
                    <span>{item.category}</span>
                    <time>{formatDate(item.occurredAt ?? item.recordedAt)}</time>
                    <Pill tone={item.matchedIn === 'both' ? 'ok' : 'muted'}>
                      {item.matchedIn === 'both' ? 'نصي + دلالي' : item.matchedIn === 'text' ? 'نصي' : 'دلالي'}
                    </Pill>
                  </div>
                </div>
                <p className="snippet"><Quote size={13} /> {item.snippet}</p>
              </button>
            ))}
          </div>
        </>
      )}
    </div>
  );
}
