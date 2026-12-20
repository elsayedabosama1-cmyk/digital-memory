import { useEffect, useMemo, useRef, useState } from 'react';
import { Archive, AudioLines, Brain, ChevronLeft, FileUp, Filter, Link as LinkIcon, Plus, Search, Tag, Trash2, Upload, Download, X, Check, FileText, Menu, Pencil, ExternalLink } from 'lucide-react';
import type { Memory, MemoryType } from './types';
import { allMemories, saveMemory, removeMemory, exportData, importData } from './storage';

const cats = ['عام', 'عمل', 'مشروعات', 'قرارات', 'أفكار', 'روابط', 'اجتماعات', 'شخصي'];
const empty = (type: MemoryType = 'note'): Memory => ({ id: crypto.randomUUID(), title: '', content: '', type, category: 'عام', tags: [], createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), archived: false });
const validHttpUrl = (value: string) => { try { const url = new URL(value); return url.protocol === 'https:' || url.protocol === 'http:'; } catch { return false; } };

export default function App() {
  const [items, setItems] = useState<Memory[]>([]), [query, setQuery] = useState(''), [filter, setFilter] = useState('الكل');
  const [active, setActive] = useState<Memory | null>(null), [modal, setModal] = useState(false), [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<Memory>(empty()), [view, setView] = useState('all'), [mobile, setMobile] = useState(false), [notice, setNotice] = useState('');
  const fileRef = useRef<HTMLInputElement>(null), attachmentRef = useRef<HTMLInputElement>(null);
  async function refresh() { setItems((await allMemories()).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))); }
  useEffect(() => { void refresh(); }, []);
  const visible = useMemo(() => items.filter(m => {
    if (view === 'archive' ? !m.archived : m.archived) return false;
    if (filter !== 'الكل' && m.category !== filter) return false;
    const q = query.trim().toLocaleLowerCase('ar');
    return !q || [m.title, m.content, m.transcript, m.category, m.source, ...m.tags].join(' ').toLocaleLowerCase('ar').includes(q);
  }), [items, query, filter, view]);
  const counts = { all: items.filter(x => !x.archived).length, archive: items.filter(x => x.archived).length };
  function openNew() { setDraft(empty()); setEditing(false); setActive(null); setModal(true); }
  function openEdit(memory: Memory) { setDraft({ ...memory, tags: [...memory.tags] }); setEditing(true); setActive(null); setModal(true); }
  async function commit() {
    if (!draft.title.trim() && !draft.content.trim() && !draft.source?.trim()) { setNotice('اكتب عنوانًا أو محتوى قبل الحفظ'); return; }
    if (draft.type === 'link' && draft.source && !validHttpUrl(draft.source)) { setNotice('الرابط غير صالح. استخدم http أو https'); return; }
    const memory = { ...draft, title: draft.title.trim() || 'بدون عنوان', content: draft.content.trim(), tags: [...new Set(draft.tags.map(t => t.trim()).filter(Boolean))], updatedAt: new Date().toISOString() };
    await saveMemory(memory); setModal(false); setActive(null); setNotice(editing ? 'تم تحديث الذاكرة' : 'تم حفظ الذاكرة'); await refresh();
  }
  async function archive(memory: Memory) { await saveMemory({ ...memory, archived: !memory.archived, updatedAt: new Date().toISOString() }); setActive(null); setNotice(memory.archived ? 'تمت استعادة الذاكرة' : 'تمت أرشفة الذاكرة'); await refresh(); }
  async function del(memory: Memory) { if (!confirm('حذف هذه الذاكرة نهائيًا؟ لا يمكن التراجع عن هذا الإجراء.')) return; await removeMemory(memory.id); setActive(null); setNotice('تم حذف الذاكرة نهائيًا'); await refresh(); }
  async function attach(file: File) {
    const isAudio = file.type.startsWith('audio/');
    const allowed = isAudio || ['application/pdf', 'text/plain', 'application/msword', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'].includes(file.type);
    if (!allowed) { setNotice('نوع الملف غير مدعوم. المسموح صوت أو PDF أو DOC أو DOCX أو TXT'); return; }
    if (file.size > 25 * 1024 * 1024) { setNotice('الحد الأقصى لحجم الملف 25 ميجابايت'); return; }
    const memory = empty(isAudio ? 'audio' : 'document');
    memory.title = file.name; memory.content = `سجل ملف محلي: ${file.name}\nالحجم: ${(file.size / 1024).toFixed(1)} KB\nالنوع: ${file.type || 'غير معروف'}\n\nتنبيه: محتوى الملف نفسه لم يُرفع أو يُخزّن في هذه النسخة.`;
    memory.source = file.name; await saveMemory(memory); await refresh(); setNotice('تم إنشاء سجل للملف فقط؛ لم يتم حفظ الملف نفسه أو تفريغ الصوت.');
  }
  async function doImport(file?: File) { if (!file) return; try { const count = await importData(file); await refresh(); setNotice(`تم استيراد ${count} عنصرًا`); } catch (error) { setNotice(error instanceof Error ? error.message : 'تعذر استيراد الملف'); } finally { if (fileRef.current) fileRef.current.value = ''; } }
  return <div className="app" dir="rtl">
    <aside className={`sidebar ${mobile ? 'show' : ''}`}>
      <div className="brand"><div className="brand-icon"><Brain /></div><div><b>الذاكرة الرقمية</b><small>ذاكرتك.. منظمة وقابلة للاسترجاع</small></div><button className="mobile-close" onClick={() => setMobile(false)} aria-label="إغلاق القائمة"><X /></button></div>
      <button className={`nav ${view === 'all' ? 'selected' : ''}`} onClick={() => { setView('all'); setFilter('الكل'); setMobile(false); }}><FileText /> كل الذكريات <span>{counts.all}</span></button>
      <button className={`nav ${view === 'archive' ? 'selected' : ''}`} onClick={() => { setView('archive'); setFilter('الكل'); setMobile(false); }}><Archive /> الأرشيف <span>{counts.archive}</span></button>
      <div className="side-label">التصنيفات</div>{cats.map(c => <button key={c} className={`nav category ${filter === c && view === 'all' ? 'selected' : ''}`} onClick={() => { setFilter(c); setView('all'); setMobile(false); }}><Tag />{c}</button>)}
      <div className="side-bottom"><div className="local-note"><span className="dot" /> تخزين محلي على هذا الجهاز</div>
        <button className="nav" onClick={() => void exportData()}><Download /> تصدير نسخة احتياطية</button>
        <button className="nav" onClick={() => fileRef.current?.click()}><Upload /> استيراد نسخة احتياطية</button>
        <input ref={fileRef} hidden type="file" accept="application/json,.json" onChange={e => void doImport(e.target.files?.[0])} />
      </div>
    </aside>
    <main className="main">
      <header className="topbar"><button className="menu-btn" onClick={() => setMobile(true)} aria-label="فتح القائمة"><Menu /></button><div className="crumb">مساحة العمل <ChevronLeft size={15} /> <b>{view === 'archive' ? 'الأرشيف' : filter === 'الكل' ? 'كل الذكريات' : filter}</b></div>
        <div className="top-actions"><button className="icon-btn" title="إضافة ملف" onClick={() => attachmentRef.current?.click()}><FileUp /></button><input ref={attachmentRef} hidden type="file" accept="audio/*,.pdf,.doc,.docx,.txt" onChange={e => { const f = e.target.files?.[0]; if (f) void attach(f); e.currentTarget.value = ''; }} /><button className="primary" onClick={openNew}><Plus size={18} /> إضافة ذاكرة</button></div>
      </header>
      <section className="welcome"><div><div className="eyebrow">مساحتك المعرفية</div><h1>كل ما يهمك، في مكان واحد.</h1><p>احفظ أفكارك وملاحظاتك وقراراتك، واسترجعها عندما تحتاج إليها.</p></div><div className="welcome-art"><Brain size={72} /><span /></div></section>
      <section className="stats"><div className="stat"><span>إجمالي الذكريات</span><b>{counts.all}</b><small>عنصر محفوظ</small></div><div className="stat"><span>التصنيفات</span><b>{new Set(items.filter(x => !x.archived).map(x => x.category)).size}</b><small>تصنيف مستخدم</small></div><div className="stat"><span>آخر تحديث</span><b>{items[0] ? new Date(items[0].updatedAt).toLocaleDateString('ar-EG') : '—'}</b><small>آخر نشاط</small></div></section>
      <section className="content-head"><div><h2>{view === 'archive' ? 'الأرشيف' : 'ذكرياتك'}</h2><p>ابحث في النصوص والعناوين والتصنيفات والوسوم والمصادر.</p></div></section>
      <div className="toolbar"><div className="search"><Search size={19} /><input value={query} onChange={e => setQuery(e.target.value)} placeholder="ابحث عن معلومة أو قرار أو فكرة..." aria-label="البحث في الذكريات" />{query && <button onClick={() => setQuery('')} aria-label="مسح البحث"><X size={16} /></button>}</div><div className="filter"><Filter size={17} /><select value={filter} onChange={e => setFilter(e.target.value)} aria-label="تصفية حسب التصنيف"><option>الكل</option>{cats.map(c => <option key={c}>{c}</option>)}</select></div></div>
      <div className="memory-list">{visible.map(m => <button className="memory-card" key={m.id} onClick={() => setActive(m)}><div className={`type-icon ${m.type}`}>{m.type === 'link' ? <LinkIcon /> : m.type === 'audio' ? <AudioLines /> : m.type === 'document' ? <FileUp /> : <FileText />}</div><div className="memory-info"><div className="memory-meta"><span>{m.category}</span><time>{new Date(m.updatedAt).toLocaleDateString('ar-EG')}</time></div><b>{m.title}</b><p>{m.transcript || m.content || m.source || 'لا يوجد محتوى نصي'}</p><div className="tags">{m.tags.map(t => <span key={t}>#{t}</span>)}</div></div><ChevronLeft className="card-arrow" /></button>)}
        {visible.length === 0 && <div className="empty"><div><Search size={30} /></div><b>{query ? 'لا توجد نتائج مطابقة' : 'لا توجد ذكريات هنا بعد'}</b><p>{query ? 'جرّب كلمات بحث مختلفة أو غيّر التصنيف.' : 'ابدأ بحفظ أول فكرة أو معلومة تريد الرجوع إليها.'}</p>{!query && view !== 'archive' && <button className="primary" onClick={openNew}><Plus size={17} /> أضف أول ذاكرة</button>}</div>}
      </div>
      <footer>الذاكرة الرقمية <span>نسخة تأسيسية — التخزين المحلي مفعّل</span></footer>
    </main>
    {notice && <div className="toast" role="status"><Check size={17} />{notice}<button onClick={() => setNotice('')} aria-label="إغلاق التنبيه"><X size={15} /></button></div>}
    {modal && <div className="overlay" onMouseDown={e => e.target === e.currentTarget && setModal(false)}><div className="dialog" role="dialog" aria-modal="true" aria-labelledby="memory-dialog-title"><div className="dialog-head"><div><h2 id="memory-dialog-title">{editing ? 'تعديل الذاكرة' : 'إضافة ذاكرة جديدة'}</h2><p>سجّل المعلومة لتتمكن من الرجوع إليها لاحقًا.</p></div><button className="icon-btn" onClick={() => setModal(false)} aria-label="إغلاق"><X /></button></div>
      <label>عنوان الذاكرة</label><input className="field" value={draft.title} onChange={e => setDraft({ ...draft, title: e.target.value })} placeholder="عنوان واضح يسهل تذكره" />
      <label>المحتوى</label><textarea className="field textarea" value={draft.content} onChange={e => setDraft({ ...draft, content: e.target.value })} placeholder="اكتب المعلومة أو الفكرة أو القرار هنا..." />
      <div className="two-fields"><div><label>النوع</label><select className="field" value={draft.type} onChange={e => setDraft({ ...draft, type: e.target.value as MemoryType })}><option value="note">ملاحظة</option><option value="link">رابط</option><option value="audio">تسجيل صوتي</option><option value="document">مستند</option></select></div><div><label>التصنيف</label><select className="field" value={draft.category} onChange={e => setDraft({ ...draft, category: e.target.value })}>{cats.map(c => <option key={c}>{c}</option>)}</select></div></div>
      {draft.type === 'link' && <><label>الرابط (URL)</label><input className="field" dir="ltr" value={draft.source || ''} onChange={e => setDraft({ ...draft, source: e.target.value })} placeholder="https://..." /></>}
      <label>الوسوم (افصل بينها بفاصلة)</label><input className="field" value={draft.tags.join(', ')} onChange={e => setDraft({ ...draft, tags: e.target.value.split(',').map(x => x.trim()).filter(Boolean) })} placeholder="قرار، اجتماع، مهم" />
      <div className="dialog-actions"><button className="secondary" onClick={() => setModal(false)}>إلغاء</button><button className="primary" onClick={() => void commit()}><Check size={17} /> {editing ? 'حفظ التعديلات' : 'حفظ الذاكرة'}</button></div></div></div>}
    {active && <div className="overlay" onMouseDown={e => e.target === e.currentTarget && setActive(null)}><div className="dialog detail" role="dialog" aria-modal="true" aria-labelledby="detail-title"><div className="dialog-head"><div><div className="eyebrow">{active.category} · أُنشئت {new Date(active.createdAt).toLocaleString('ar-EG')}</div><h2 id="detail-title">{active.title}</h2></div><button className="icon-btn" onClick={() => setActive(null)} aria-label="إغلاق"><X /></button></div>
      <div className="detail-content">{active.content || 'لا يوجد محتوى نصي.'}</div>{active.source && <><label>المصدر</label><div className="detail-content source-line">{active.type === 'link' && validHttpUrl(active.source) ? <a href={active.source} target="_blank" rel="noreferrer">{active.source} <ExternalLink size={14} /></a> : active.source}</div></>}{active.transcript && <><label>التفريغ الصوتي</label><div className="detail-content">{active.transcript}</div></>}
      <div className="detail-actions"><button className="secondary" onClick={() => openEdit(active)}><Pencil size={16} /> تعديل</button><button className="secondary" onClick={() => void archive(active)}><Archive size={16} />{active.archived ? 'استعادة' : 'أرشفة'}</button><button className="danger" onClick={() => void del(active)}><Trash2 size={16} /> حذف نهائي</button></div></div></div>}
  </div>;
}
