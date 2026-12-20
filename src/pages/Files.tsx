import { useEffect, useState } from 'react';
import { Download, FileAudio, FileText, HardDrive, Image as ImageIcon, Mic, RefreshCw, Trash2 } from 'lucide-react';
import { api, formatBytes, formatDateTime } from '../api';
import type { FileRow } from '../types';
import { Empty, Loading, Modal, Pill } from '../components/ui';
import { Recorder } from '../components/Recorder';

const TABS = [
  { key: '', label: 'الكل' },
  { key: 'image', label: 'صور' },
  { key: 'document', label: 'مستندات' },
  { key: 'audio', label: 'تسجيلات' },
  { key: 'video', label: 'فيديو' },
];

export function FilesPage({ navigate, recordingsOnly = false }: { navigate: (path: string) => void; recordingsOnly?: boolean }) {
  const [files, setFiles] = useState<FileRow[] | null>(null);
  const [totals, setTotals] = useState<{ count: number; bytes: number }>({ count: 0, bytes: 0 });
  const [driver, setDriver] = useState('');
  const [kind, setKind] = useState(recordingsOnly ? 'audio' : '');
  const [recording, setRecording] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  async function load() {
    try {
      const result = await api.get<{ files: FileRow[]; totals: { count: number; bytes: number }; storageDriver: string }>(`/api/files${kind ? `?kind=${kind}` : ''}`);
      setFiles(result.files);
      setTotals(result.totals);
      setDriver(result.storageDriver);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'خطأ');
    }
  }

  useEffect(() => { void load(); }, [kind]);

  async function process() {
    const result = await api.post<{ processed: number; failed: number; pending: number }>('/api/jobs/drain');
    setNotice(`معالجة: ${result.processed} ناجحة، ${result.failed} فاشلة، ${result.pending} متبقية`);
    await load();
  }

  async function remove(id: string) {
    if (!window.confirm('حذف الملف نهائيًا؟')) return;
    await api.del(`/api/attachments/${id}`);
    await load();
  }

  return (
    <div className="page">
      <header className="page-head">
        <div>
          <h1>{recordingsOnly ? 'التسجيلات والتفريغات' : 'الملفات والمرفقات'}</h1>
          <p>
            {totals.count} ملف · {formatBytes(totals.bytes)} · التخزين: {driver === 'r2' ? 'R2 خاص' : 'D1 داخل الحساب'}
          </p>
        </div>
        <div className="row-actions">
          <button className="primary" onClick={() => setRecording(true)}><Mic size={15} /> تسجيل جديد</button>
          <button className="secondary" onClick={() => void process()}><RefreshCw size={15} /> معالجة المهام</button>
        </div>
      </header>
      {!recordingsOnly && (
        <div className="tabs">
          {TABS.map((tab) => (
            <button key={tab.key} className={kind === tab.key ? 'active' : ''} onClick={() => setKind(tab.key)}>{tab.label}</button>
          ))}
        </div>
      )}
      {notice && <div className="notice">{notice}</div>}
      {error && <div className="panel error-panel">{error}</div>}
      {!files && !error && <Loading />}
      {files && files.length === 0 && (
        <Empty icon={<HardDrive size={26} />} title="لا ملفات هنا" hint="ارفع ملفًا من داخل أي ذكرى." />
      )}
      {recording && (
        <Modal title="تسجيل صوتي جديد" subtitle="يُرفع ويُفرَّغ تلقائيًا" onClose={() => setRecording(false)}>
          <Recorder
            onSaved={(memory) => { setRecording(false); navigate(`/memories/${memory.id}`); }}
            onClose={() => setRecording(false)}
          />
        </Modal>
      )}
      <div className="file-list">
        {(files ?? []).map((file) => (
          <div className="file-card" key={file.id}>
            <span className={`type-icon ${file.kind}`}>
              {file.kind === 'audio' ? <FileAudio size={17} /> : file.kind === 'image' ? <ImageIcon size={17} /> : <FileText size={17} />}
            </span>
            <div className="file-info">
              <b>{file.filename}</b>
              <small>{file.mime} · {formatBytes(file.size)} · {formatDateTime(file.createdAt)}</small>
              <button className="link-btn" onClick={() => navigate(`/memories/${file.memoryId}`)}>{file.memoryTitle}</button>
            </div>
            <div className="file-state">
              <Pill tone={file.transcriptStatus === 'done' ? 'ok' : file.extractStatus === 'failed' ? 'bad' : 'muted'}>
                {file.kind === 'audio' ? `تفريغ: ${file.transcriptStatus ?? 'لم يبدأ'}` : file.extractStatus ?? 'مخزن'}
              </Pill>
            </div>
            <div className="row-actions">
              <a className="secondary" href={`/api/attachments/${file.id}/download`}><Download size={15} /> تنزيل</a>
              <button className="secondary" onClick={() => void remove(file.id)} aria-label="حذف"><Trash2 size={15} /></button>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
