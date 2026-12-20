import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Archive,
  ArchiveRestore,
  Check,
  ChevronLeft,
  Download,
  FileAudio,
  FileText,
  Image as ImageIcon,
  Link as LinkIcon,
  Pencil,
  Pin,
  Plus,
  Search,
  Star,
  Tag,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { api, ApiError, formatBytes, formatClock, formatDate, formatDateTime } from '../api';
import type { Attachment, Memory, MemoryDetailResponse, MemoryKind, Transcript } from '../types';
import { Empty, Loading, Modal, Pill } from '../components/ui';

const KINDS: { value: MemoryKind; label: string }[] = [
  { value: 'note', label: 'ملاحظة' },
  { value: 'link', label: 'رابط' },
  { value: 'document', label: 'مستند' },
  { value: 'audio', label: 'تسجيل صوتي' },
  { value: 'image', label: 'صورة' },
  { value: 'video', label: 'فيديو' },
];

const DEFAULT_CATEGORIES = ['عام', 'عمل', 'مشروعات', 'قرارات', 'أفكار', 'اجتماعات', 'شخصي'];

function kindIcon(kind: string) {
  if (kind === 'link') return <LinkIcon size={17} />;
  if (kind === 'audio') return <FileAudio size={17} />;
  if (kind === 'image') return <ImageIcon size={17} />;
  return <FileText size={17} />;
}

interface Draft {
  title: string;
  content: string;
  kind: MemoryKind;
  category: string;
  tags: string;
  sourceUrl: string;
  occurredAt: string;
  pinned: boolean;
  favorite: boolean;
}

function emptyDraft(): Draft {
  return { title: '', content: '', kind: 'note', category: 'عام', tags: '', sourceUrl: '', occurredAt: '', pinned: false, favorite: false };
}

function toDraft(memory: Memory): Draft {
  return {
    title: memory.title,
    content: memory.content,
    kind: memory.kind,
    category: memory.category,
    tags: memory.tags.join('، '),
    sourceUrl: memory.sourceUrl ?? '',
    occurredAt: memory.occurredAt ? memory.occurredAt.slice(0, 10) : '',
    pinned: memory.pinned,
    favorite: memory.favorite,
  };
}

export function MemoryEditor({
  memory,
  onClose,
  onSaved,
}: {
  memory: Memory | null;
  onClose: () => void;
  onSaved: (memory: Memory) => void;
}) {
  const [draft, setDraft] = useState<Draft>(memory ? toDraft(memory) : emptyDraft());
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [selectedFiles, setSelectedFiles] = useState<File[]>([]);
  const [createdMemory, setCreatedMemory] = useState<Memory | null>(null);

  async function save() {
    setBusy(true);
    setError('');
    if (selectedFiles.some((file) => file.size > 25 * 1024 * 1024)) {
      setError('حجم كل ملف يجب ألا يتجاوز 25 ميجابايت');
      setBusy(false);
      return;
    }
    const payload = {
      title: draft.title,
      content: draft.content,
      kind: draft.kind,
      category: draft.category.trim() || 'عام',
      tags: draft.tags.split(/[،,]/).map((tag) => tag.trim()).filter(Boolean),
      sourceUrl: draft.sourceUrl.trim() || null,
      occurredAt: draft.occurredAt ? new Date(draft.occurredAt).toISOString() : null,
      occurredPrecision: 'day',
      pinned: draft.pinned,
      favorite: draft.favorite,
    };
    try {
      const result = memory
        ? await api.patch<{ memory: Memory }>(`/api/memories/${memory.id}`, payload)
        : createdMemory
          ? { memory: createdMemory }
          : await api.post<{ memory: Memory }>('/api/memories', payload);
      if (!memory && !createdMemory) setCreatedMemory(result.memory);
      const pending: File[] = [];
      for (const file of selectedFiles) {
        try {
          await api.upload(`/api/memories/${result.memory.id}/attachments`, file);
        } catch (uploadError) {
          pending.push(file);
          if (!error) setError(uploadError instanceof ApiError ? `تعذر رفع ${file.name}: ${uploadError.message}` : `تعذر رفع الملف: ${file.name}`);
        }
      }
      setSelectedFiles(pending);
      if (pending.length > 0) {
        setError(`تم حفظ الذكرى، لكن تعذر رفع ${pending.length} ملف. اضغط «إعادة المحاولة» لإكمال الرفع.`);
        return;
      }
      onSaved(result.memory);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'تعذر الحفظ');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal title={memory ? 'تعديل الذكرى' : 'ذكرى جديدة'} subtitle="كل حقل يُحفظ في الخادم ويفهرس للبحث" onClose={onClose}>
      <label htmlFor="memory-title">العنوان</label>
      <input id="memory-title" className="field" value={draft.title} onChange={(event) => setDraft({ ...draft, title: event.target.value })} placeholder="عنوان واضح" />
      <label htmlFor="memory-content">المحتوى</label>
      <textarea id="memory-content" className="field textarea" value={draft.content} onChange={(event) => setDraft({ ...draft, content: event.target.value })} placeholder="اكتب المعلومة أو القرار أو الفكرة" />
      <div className="two-fields">
        <div>
          <label htmlFor="memory-kind">النوع</label>
          <select id="memory-kind" className="field" value={draft.kind} onChange={(event) => setDraft({ ...draft, kind: event.target.value as MemoryKind })}>
            {KINDS.map((kind) => <option key={kind.value} value={kind.value}>{kind.label}</option>)}
          </select>
        </div>
        <div>
          <label htmlFor="memory-category">التصنيف</label>
          <input id="memory-category" className="field" list="category-list" value={draft.category} onChange={(event) => setDraft({ ...draft, category: event.target.value })} />
          <datalist id="category-list">{DEFAULT_CATEGORIES.map((category) => <option key={category} value={category} />)}</datalist>
        </div>
      </div>
      <div className="two-fields">
        <div>
          <label htmlFor="memory-date">تاريخ الواقعة</label>
          <input id="memory-date" className="field date-field" type="date" dir="ltr" lang="en" value={draft.occurredAt} onChange={(event) => setDraft({ ...draft, occurredAt: event.target.value })} />
        </div>
        <div>
          <label htmlFor="memory-tags">الوسوم (فاصلة)</label>
          <input id="memory-tags" className="field" value={draft.tags} onChange={(event) => setDraft({ ...draft, tags: event.target.value })} placeholder="قرار، مشروع" />
        </div>
      </div>
      {(draft.kind === 'link' || draft.sourceUrl) && (
        <>
          <label htmlFor="memory-url">الرابط</label>
          <input id="memory-url" className="field" dir="ltr" value={draft.sourceUrl} onChange={(event) => setDraft({ ...draft, sourceUrl: event.target.value })} placeholder="https://..." />
        </>
      )}
      <label htmlFor="memory-files">إرفاق صور أو تسجيلات صوتية أو فيديوهات أو مستندات</label>
      <input
        id="memory-files"
        className="field file-picker"
        type="file"
        multiple
        accept="image/*,audio/*,video/*,application/pdf,text/plain,.doc,.docx,.xls,.xlsx,.ppt,.pptx"
        onChange={(event) => setSelectedFiles(Array.from(event.currentTarget.files ?? []))}
      />
      <p className="muted">يمكن اختيار أكثر من ملف. الحد الأقصى 25 ميجابايت لكل ملف.</p>
      {selectedFiles.length > 0 && <ul className="selected-files">{selectedFiles.map((file) => <li key={`${file.name}-${file.size}-${file.lastModified}`}>{file.name} · {formatBytes(file.size)}</li>)}</ul>}
      <div className="checks">
        <label className="check"><input type="checkbox" checked={draft.pinned} onChange={(event) => setDraft({ ...draft, pinned: event.target.checked })} /> تثبيت</label>
        <label className="check"><input type="checkbox" checked={draft.favorite} onChange={(event) => setDraft({ ...draft, favorite: event.target.checked })} /> مفضلة</label>
      </div>
      {error && <div className="form-error" role="alert">{error}</div>}
      <div className="dialog-actions">
        <button className="secondary" onClick={onClose}>إلغاء</button>
        <button className="primary" onClick={save} disabled={busy}><Check size={17} /> {busy ? 'جارٍ الحفظ والرفع...' : createdMemory && selectedFiles.length ? 'إعادة محاولة الرفع' : 'حفظ'}</button>
      </div>
    </Modal>
  );
}

export function MemoriesPage({ navigate, initialCategory }: { navigate: (path: string) => void; initialCategory: string | null }) {
  const [memories, setMemories] = useState<Memory[] | null>(null);
  const [view, setView] = useState<'all' | 'archive' | 'favorites' | 'trash'>('all');
  const [category, setCategory] = useState<string | null>(initialCategory);
  const [categories, setCategories] = useState<{ name: string; n: number }[]>([]);
  const [filter, setFilter] = useState('');
  const [editing, setEditing] = useState<Memory | null>(null);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState('');

  async function load() {
    setError('');
    const params = new URLSearchParams({ view });
    if (category) params.set('category', category);
    try {
      const [list, cats] = await Promise.all([
        api.get<{ memories: Memory[] }>(`/api/memories?${params.toString()}`),
        api.get<{ categories: { name: string; n: number }[] }>('/api/categories'),
      ]);
      setMemories(list.memories);
      setCategories(cats.categories);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'تعذر تحميل الذكريات');
    }
  }

  useEffect(() => { void load(); }, [view, category]);

  const visible = useMemo(() => {
    if (!memories) return [];
    const query = filter.trim().toLowerCase();
    if (!query) return memories;
    return memories.filter((memory) =>
      [memory.title, memory.content, memory.category, memory.summary ?? '', memory.tags.join(' ')].join(' ').toLowerCase().includes(query),
    );
  }, [memories, filter]);

  return (
    <div className="page">
      <header className="page-head">
        <div>
          <h1>الذكريات</h1>
          <p>كل ذكرى مرتبطة بصاحبها، ولا تظهر لأي حساب آخر.</p>
        </div>
        <button className="primary" onClick={() => setCreating(true)}><Plus size={17} /> ذكرى جديدة</button>
      </header>
      <div className="toolbar">
        <div className="search">
          <Search size={18} />
          <input value={filter} onChange={(event) => setFilter(event.target.value)} placeholder="تصفية سريعة داخل القائمة" aria-label="تصفية" />
          {filter && <button onClick={() => setFilter('')} aria-label="مسح"><X size={15} /></button>}
        </div>
        <div className="tabs">
          {([['all', 'النشطة'], ['favorites', 'المفضلة'], ['archive', 'الأرشيف'], ['trash', 'المهملات']] as const).map(([key, label]) => (
            <button key={key} className={view === key ? 'active' : ''} onClick={() => setView(key)}>{label}</button>
          ))}
        </div>
      </div>
      {categories.length > 0 && (
        <div className="category-cloud">
          <button className={`chip ${category === null ? 'active' : ''}`} onClick={() => setCategory(null)}>الكل</button>
          {categories.map((item) => (
            <button key={item.name} className={`chip ${category === item.name ? 'active' : ''}`} onClick={() => setCategory(item.name)}>
              {item.name} <span>{item.n}</span>
            </button>
          ))}
        </div>
      )}
      {error && <div className="panel error-panel">{error}</div>}
      {!memories && !error && <Loading />}
      {memories && visible.length === 0 && (
        <Empty icon={<FileText size={28} />} title="لا توجد ذكريات هنا" hint="ابدأ بإضافة ذكرى أو غيّر التصفية" action={<button className="primary" onClick={() => setCreating(true)}><Plus size={16} /> إضافة</button>} />
      )}
      <div className="memory-list">
        {visible.map((memory) => (
          <button className="memory-card" key={memory.id} onClick={() => navigate(`/memories/${memory.id}`)}>
            <div className={`type-icon ${memory.kind}`}>{kindIcon(memory.kind)}</div>
            <div className="memory-info">
              <div className="memory-meta">
                <span>{memory.category}</span>
                <time>{formatDate(memory.occurredAt ?? memory.createdAt)}</time>
                {memory.pinned && <Pill tone="warn">مثبتة</Pill>}
                {memory.favorite && <Pill tone="ok">مفضلة</Pill>}
                {memory.attachments.length > 0 && <Pill>{memory.attachments.length} مرفق</Pill>}
              </div>
              <b>{memory.title}</b>
              <p>{memory.summary || memory.content || memory.sourceUrl || 'لا يوجد محتوى نصي'}</p>
              {memory.tags.length > 0 && (
                <div className="tags">{memory.tags.map((tag) => <span key={tag}><Tag size={10} /> {tag}</span>)}</div>
              )}
            </div>
            <ChevronLeft className="card-arrow" size={17} />
          </button>
        ))}
      </div>
      {(creating || editing) && (
        <MemoryEditor
          memory={editing}
          onClose={() => { setCreating(false); setEditing(null); }}
          onSaved={(memory) => { setCreating(false); setEditing(null); void load(); navigate(`/memories/${memory.id}`); }}
        />
      )}
    </div>
  );
}

function AudioPlayer({ attachment, transcript }: { attachment: Attachment; transcript?: Transcript }) {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [src, setSrc] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    let cancelled = false;
    api.get<{ url: string }>(`/api/attachments/${attachment.id}/link`)
      .then((result) => { if (!cancelled) setSrc(result.url); })
      .catch(() => { if (!cancelled) setError('تعذر إنشاء رابط مؤقت للتشغيل'); });
    return () => { cancelled = true; };
  }, [attachment.id]);

  function seek(seconds: number | null) {
    if (seconds === null || !audioRef.current) return;
    audioRef.current.currentTime = seconds;
    void audioRef.current.play();
  }

  return (
    <div className="audio-block">
      {src ? <audio ref={audioRef} controls src={src} preload="metadata" /> : <div className="muted">{error || 'جارٍ تحضير رابط التشغيل...'}</div>}
      {transcript && transcript.status === 'done' && transcript.segments.length > 0 && (
        <div className="segments">
          {transcript.segments.map((segment, index) => (
            <button key={index} className="segment" onClick={() => seek(segment.start)}>
              {segment.start !== null && <span className="segment-time">{formatClock(segment.start)}</span>}
              <span>{segment.text}</span>
            </button>
          ))}
        </div>
      )}
      {transcript && transcript.status === 'done' && transcript.segments.length === 0 && transcript.text && (
        <div className="transcript-text">{transcript.text}</div>
      )}
    </div>
  );
}

export function MemoryDetailPage({ id, navigate }: { id: string; navigate: (path: string) => void }) {
  const [data, setData] = useState<MemoryDetailResponse | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [editing, setEditing] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [relationTarget, setRelationTarget] = useState('');
  const [candidates, setCandidates] = useState<Memory[]>([]);
  const fileRef = useRef<HTMLInputElement>(null);

  async function load() {
    try {
      setData(await api.get<MemoryDetailResponse>(`/api/memories/${id}`));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'تعذر تحميل الذكرى');
    }
  }

  useEffect(() => { void load(); }, [id]);

  useEffect(() => {
    api.get<{ memories: Memory[] }>('/api/memories?limit=100').then((result) => setCandidates(result.memories.filter((memory) => memory.id !== id))).catch(() => setCandidates([]));
  }, [id]);

  async function upload(file: File) {
    setUploading(true);
    setNotice('');
    try {
      await api.upload(`/api/memories/${id}/attachments`, file);
      setNotice('تم رفع الملف وبدأت المعالجة في الخلفية');
      await load();
    } catch (err) {
      setNotice(err instanceof ApiError ? err.message : 'تعذر رفع الملف');
    } finally {
      setUploading(false);
    }
  }

  async function processNow() {
    try {
      const result = await api.post<{ processed: number; failed: number; pending: number }>('/api/jobs/drain');
      setNotice(`تمت معالجة ${result.processed} مهمة، فشل ${result.failed}، متبقي ${result.pending}`);
      await load();
    } catch {
      setNotice('تعذر تشغيل المعالجة');
    }
  }

  async function toggle(field: 'pinned' | 'favorite') {
    if (!data) return;
    const updated = await api.patch<{ memory: Memory }>(`/api/memories/${id}`, { [field]: !data.memory[field] });
    setData({ ...data, memory: { ...data.memory, ...updated.memory } });
  }

  async function archive() {
    if (!data) return;
    await api.post(`/api/memories/${id}/archive${data.memory.archivedAt ? '?restore=1' : ''}`);
    await load();
    setNotice(data.memory.archivedAt ? 'تمت استعادة الذكرى' : 'تمت أرشفة الذكرى');
  }

  async function remove(permanent: boolean) {
    const message = permanent ? 'حذف الذكرى وكل مرفقاتها نهائيًا؟ لا يمكن التراجع.' : 'نقل الذكرى إلى المهملات؟';
    if (!window.confirm(message)) return;
    await api.del(`/api/memories/${id}${permanent ? '?permanent=1' : ''}`);
    if (permanent) navigate('/memories');
    else await load();
    setNotice(permanent ? 'تم الحذف نهائيًا' : 'تم النقل إلى المهملات');
  }

  async function addRelation() {
    if (!relationTarget) return;
    try {
      await api.post(`/api/memories/${id}/relations`, { toMemoryId: relationTarget, kind: 'related' });
      setRelationTarget('');
      await load();
      setNotice('تم ربط الذكريتين');
    } catch (err) {
      setNotice(err instanceof ApiError ? err.message : 'تعذر الربط');
    }
  }

  if (error) return <div className="panel error-panel">{error}</div>;
  if (!data) return <Loading />;
  const { memory, entities, relations, transcripts } = data;

  return (
    <div className="page">
      <button className="back-btn" onClick={() => navigate('/memories')}><ChevronLeft size={16} /> رجوع إلى الذكريات</button>
      <header className="detail-head">
        <div>
          <div className="memory-meta">
            <span>{memory.category}</span>
            <time>الواقعة: {formatDate(memory.occurredAt)}</time>
            <time>الحفظ: {formatDateTime(memory.createdAt)}</time>
            {memory.archivedAt && <Pill tone="warn">مؤرشفة</Pill>}
            {memory.aiStatus && <Pill tone="muted">{memory.aiStatus}</Pill>}
          </div>
          <h1>{memory.title}</h1>
          {memory.sourceUrl && <a className="source-link" href={memory.sourceUrl} target="_blank" rel="noreferrer">{memory.sourceUrl}</a>}
        </div>
        <div className="detail-actions">
          <button className="secondary" onClick={() => void toggle('pinned')}><Pin size={15} /> {memory.pinned ? 'إلغاء التثبيت' : 'تثبيت'}</button>
          <button className="secondary" onClick={() => void toggle('favorite')}><Star size={15} /> {memory.favorite ? 'إزالة من المفضلة' : 'مفضلة'}</button>
          <button className="secondary" onClick={() => setEditing(true)}><Pencil size={15} /> تعديل</button>
          <button className="secondary" onClick={() => void archive()}>{memory.archivedAt ? <ArchiveRestore size={15} /> : <Archive size={15} />}{memory.archivedAt ? 'استعادة' : 'أرشفة'}</button>
          <button className="danger" onClick={() => void remove(true)}><Trash2 size={15} /> حذف نهائي</button>
        </div>
      </header>
      {notice && <div className="notice">{notice}</div>}
      <div className="detail-grid">
        <div className="panel">
          <div className="panel-head"><h2>المحتوى</h2></div>
          <div className="detail-content">{memory.content || 'لا يوجد محتوى نصي.'}</div>
          {memory.summary && <><div className="panel-head"><h2>ملخص آلي</h2></div><div className="detail-content">{memory.summary}</div></>}
          {memory.tags.length > 0 && <div className="tags">{memory.tags.map((tag) => <span key={tag}>{tag}</span>)}</div>}
          <div className="panel-head">
            <h2>المرفقات ({memory.attachments.length})</h2>
            <div className="row-actions">
              <button className="secondary" onClick={() => fileRef.current?.click()} disabled={uploading}><Upload size={15} /> {uploading ? 'جارٍ الرفع...' : 'رفع ملف'}</button>
              <button className="secondary" onClick={() => void processNow()}>معالجة الآن</button>
            </div>
            <input ref={fileRef} hidden type="file" accept="image/*,application/pdf,text/plain,.docx,audio/*,video/*" onChange={(event) => { const file = event.target.files?.[0]; if (file) void upload(file); event.currentTarget.value = ''; }} />
          </div>
          {memory.attachments.length === 0 && <p className="muted">لا مرفقات. الحد الأقصى 25 ميجابايت للملف.</p>}
          <div className="attachment-list">
            {memory.attachments.map((attachment) => {
              const transcript = transcripts.find((item) => item.attachmentId === attachment.id);
              return (
                <div className="attachment" key={attachment.id}>
                  <div className="attachment-head">
                    <span className={`type-icon ${attachment.kind}`}>{kindIcon(attachment.kind)}</span>
                    <div>
                      <b>{attachment.filename}</b>
                      <small>{attachment.mime} · {formatBytes(attachment.size)} · {attachment.extractStatus ?? 'قيد المعالجة'}</small>
                    </div>
                    <div className="row-actions">
                      <a className="secondary" href={`/api/attachments/${attachment.id}/download`}><Download size={15} /> تنزيل</a>
                      <button className="secondary" onClick={async () => { await api.del(`/api/attachments/${attachment.id}`); await load(); }} aria-label="حذف المرفق"><Trash2 size={15} /></button>
                    </div>
                  </div>
                  {attachment.kind === 'image' && <ImagePreview attachmentId={attachment.id} />}
                  {attachment.kind === 'audio' && <AudioPlayer attachment={attachment} transcript={transcript} />}
                  {attachment.kind === 'audio' && (!transcript || transcript.status !== 'done') && (
                    <button className="secondary" onClick={async () => { await api.post(`/api/attachments/${attachment.id}/transcribe`); setNotice('تم إرسال التفريغ للمعالجة. اضغط معالجة الآن.'); }}>بدء التفريغ</button>
                  )}
                  {attachment.kind === 'audio' && transcript && (
                    <small className="muted">التفريغ: {transcript.status} · المزود: {transcript.model}</small>
                  )}
                </div>
              );
            })}
          </div>
        </div>
        <div className="side-col">
          <div className="panel">
            <div className="panel-head"><h2>الكيانات المستخرجة</h2></div>
            {entities.length === 0 && <p className="muted">لم تُستخرج كيانات بعد. اضغط «معالجة الآن».</p>}
            <ul className="entity-list">
              {entities.map((entity) => (
                <li key={entity.id}><Pill>{entity.type}</Pill> {entity.value}</li>
              ))}
            </ul>
          </div>
          <div className="panel">
            <div className="panel-head"><h2>ذكريات مرتبطة</h2></div>
            {relations.length === 0 && <p className="muted">لا روابط بعد.</p>}
            <ul className="recent-list">
              {relations.map((relation) => (
                <li key={relation.id}>
                  <button onClick={() => navigate(`/memories/${relation.toMemoryId}`)}><b>{relation.title}</b><time>{relation.kind}</time></button>
                </li>
              ))}
            </ul>
            <div className="relation-form">
              <select className="field" value={relationTarget} onChange={(event) => setRelationTarget(event.target.value)} aria-label="اختر ذكرى للربط">
                <option value="">اختر ذكرى للربط...</option>
                {candidates.map((candidate) => <option key={candidate.id} value={candidate.id}>{candidate.title}</option>)}
              </select>
              <button className="secondary" onClick={() => void addRelation()} disabled={!relationTarget}>ربط</button>
            </div>
          </div>
        </div>
      </div>
      {editing && (
        <MemoryEditor memory={memory} onClose={() => setEditing(false)} onSaved={() => { setEditing(false); void load(); }} />
      )}
    </div>
  );
}

function ImagePreview({ attachmentId }: { attachmentId: string }) {
  const [src, setSrc] = useState('');
  useEffect(() => {
    api.get<{ url: string }>(`/api/attachments/${attachmentId}/link`).then((result) => setSrc(result.url)).catch(() => setSrc(''));
  }, [attachmentId]);
  if (!src) return <div className="muted">جارٍ تحضير المعاينة...</div>;
  return <img className="preview" src={src} alt="معاينة المرفق" loading="lazy" />;
}
